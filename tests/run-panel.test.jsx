/**
 * Run mode's panel: its tabs, "See it", and where it goes.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/run-panel.test.jsx
 */
import React, { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const github = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../src/js/githubClient.js", async (original) => ({
  ...(await original()),
  getSignedInOctokit: () => github,
}));

import "../src/styles/global.css";
import "../src/styles/RunPanel.css";
import GlobalVariables from "../src/js/globalvariables.js";
import { runModePanes, TOP_BAR_HEIGHT } from "../src/js/editorLayout.js";
import { SHOW_ALL } from "../src/js/viewFilter.js";
import ProjectDetails, {
  projectDates,
} from "../src/components/secondary/ProjectDetails.jsx";
import RunPanel from "../src/components/secondary/RunPanel.jsx";
import ShownParts from "../src/components/secondary/ShownParts.jsx";

const NO_TAGS = {
  list: { parts: [], tags: [], shapes: [] },
  filter: SHOW_ALL,
  setFilter: () => {},
};
const details = (node, props) =>
  render(
    <ProjectDetails
      owner="maker"
      repoName="Table_Lamp"
      node={node && { owner: "maker", repoName: "Table_Lamp", ...node }}
      viewFilter={NO_TAGS}
      {...props}
    />,
    { wrapper: MemoryRouter },
  );
const stats = () =>
  [...document.querySelectorAll(".run-stat")].map((stat) =>
    stat.getAttribute("aria-label"),
  );

beforeEach(() => {
  github.request.mockReset().mockResolvedValue({
    data: [{ type: "User" }, { type: "User" }, { type: "Bot" }],
  });
});
afterEach(() => {
  cleanup();
  GlobalVariables.currentRepo = undefined;
});

it("gives the panel a third, or the space under the view on a phone", () => {
  const wide = runModePanes({ width: 1500, height: 900 });
  expect(wide.stacked).toBe(false);
  expect(wide.view.width).toBe(1000);
  expect(wide.panel.width).toBe(500);
  expect(runModePanes({ width: 700, height: 900 }).panel.width).toBe(300);

  const phone = runModePanes({ width: 390, height: 844 });
  expect(phone.stacked).toBe(true);
  expect(phone.view.width).toBe(390);
  expect(phone.view.height + phone.panel.height).toBe(844 - TOP_BAR_HEIGHT);
  // A phone on its side has them beside each other
  expect(runModePanes({ width: 568, height: 320 }).stacked).toBe(false);
  // Hidden, it leaves the view everything
  expect(runModePanes({ width: 1500, height: 900 }, false).view).toEqual({
    width: 1500,
    height: 900 - TOP_BAR_HEIGHT,
  });
});

it("moves between the tabs with a click or the arrow keys", () => {
  const panes = runModePanes({ width: 1200, height: 800 });
  function Panel() {
    const [view, setView] = useState("see");
    return (
      <RunPanel view={view} setView={setView} panes={panes}>
        {view}
      </RunPanel>
    );
  }
  render(<Panel />);
  const open = () => screen.getByRole("tab", { selected: true }).textContent;
  expect(open()).toBe("See it");
  fireEvent.click(screen.getByRole("tab", { name: "Make it" }));
  expect(open()).toBe("Make it");
  expect(screen.getByRole("tabpanel").textContent).toBe("make");
  fireEvent.keyDown(document.activeElement, { key: "ArrowRight" });
  fireEvent.keyDown(screen.getByRole("tab", { name: "Make it" }), {
    key: "ArrowRight",
  });
  expect(open()).toBe("See it");
  expect(document.activeElement.textContent).toBe("See it");
});

it("shows what is known about the project", async () => {
  details(
    { description: "A lamp.", likes: 12, forks: 3, ranking: 4 },
    { likesSince: 1 },
  );
  expect(screen.getByRole("heading").textContent).toBe("Table Lamp");
  expect(screen.getByText("A lamp.")).toBeTruthy();
  await screen.findByRole("button", { name: "People who worked on it: 2" });
  expect(stats()).toEqual([
    "Likes: 16",
    "How much other projects use it: Popular",
    "People who worked on it: 2",
  ]);
});

it("shows a zero and a rating of 1, but not people GitHub won't count", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  github.request.mockRejectedValue(new Error("rate limit"));
  details({ likes: 0, forks: 0, ranking: 1 }, { likesSince: -1 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(stats()).toEqual([
    "Likes: 0",
    "How much other projects use it: Unranked",
  ]);
  // Nor is anything missing before the project has loaded
  cleanup();
  details(undefined);
  expect(document.body.textContent.trim()).toBe("Table Lampby maker");
});

it("links a copy to the project it was copied from", () => {
  const load = (owner, parent) =>
    act(() => {
      GlobalVariables.currentRepo = {
        name: "Table_Lamp",
        owner: { login: owner },
        parent,
      };
      window.dispatchEvent(new CustomEvent("project-repo-loaded"));
    });
  const parent = { name: "Desk_Lamp", owner: { login: "first" } };
  details({});
  const copied = () => screen.queryByText(/Copied from/);
  expect(copied()).toBe(null);
  // The answer about another project says nothing about this one
  load("someone", parent);
  expect(copied()).toBe(null);
  load("Maker", parent);
  expect(copied().textContent).toBe("Copied from Desk Lamp by first");
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "/run/first/Desk_Lamp",
  );
  load("Maker", undefined);
  expect(copied()).toBe(null);
});

it("keeps what the last number says inside the panel", async () => {
  render(
    <div className="run-panel-body" style={{ width: 300, height: 400 }}>
      <ProjectDetails
        owner="maker"
        repoName="Lamp"
        node={{ owner: "maker", repoName: "Lamp", forks: 2 }}
        viewFilter={NO_TAGS}
      />
    </div>,
    { wrapper: MemoryRouter },
  );
  await screen.findByRole("button", { name: "People who worked on it: 2" });
  const body = document.querySelector(".run-panel-body");
  expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth);
});

it("says when it was edited and created", () => {
  const now = new Date(2026, 11, 21, 9);
  const dates = (dateModified, dateCreated) =>
    projectDates({ dateModified, dateCreated }, now);
  const at = (...args) => new Date(...args).toISOString();
  expect(dates(at(2026, 11, 21, 1), at(2026, 11, 6, 12))).toBe(
    "Edited today, created December 6, 2026",
  );
  expect(dates(at(2026, 11, 20, 23))).toBe("Edited yesterday");
  expect(dates(at(2026, 9, 9, 12))).toBe("Edited October 9, 2026");
  expect(dates("")).toBe("");
});

it("lists parts and tags, each of which can be hidden", () => {
  const setFilter = vi.fn();
  const list = {
    parts: ["part:Bulb", "part:Oak"],
    tags: ["Jig"],
    shapes: [["part:Bulb"], ["part:Oak", "Jig"]],
  };
  const filter = { hidden: new Set(["part:Bulb"]), only: null };
  details({}, { viewFilter: { list, filter, setFilter } });
  const names = (group) =>
    [
      ...screen.getByRole("group", { name: group }).querySelectorAll("li span"),
    ].map((name) => name.textContent);
  expect(names("Parts")).toEqual(["Bulb", "Oak"]);
  expect(names("Tags")).toEqual(["Jig"]);

  const eye = (name) => screen.getByRole("button", { name: `Show ${name}` });
  expect(eye("Bulb").getAttribute("aria-pressed")).toBe("false");
  expect(eye("Oak").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(eye("Bulb"));
  expect(setFilter.mock.lastCall[0].hidden.size).toBe(0);
  fireEvent.click(eye("Jig"));
  expect([...setFilter.mock.lastCall[0].hidden]).toEqual(["part:Bulb", "Jig"]);
  fireEvent.click(screen.getByRole("button", { name: "Show only Oak" }));
  expect([...setFilter.mock.lastCall[0].only]).toEqual(["part:Oak"]);
  fireEvent.click(screen.getByRole("button", { name: "Show all" }));
  expect(setFilter).toHaveBeenLastCalledWith(SHOW_ALL);
});

it("shows everything again when Only is clicked a second time", () => {
  const list = {
    parts: ["part:Bulb", "part:Oak"],
    tags: ["Jig"],
    shapes: [["part:Bulb"], ["part:Oak"], ["Jig"], []],
  };
  let filter;
  function Parts() {
    const [current, setFilter] = useState(SHOW_ALL);
    filter = current;
    return <ShownParts viewFilter={{ list, filter, setFilter }} />;
  }
  render(<Parts />);
  const button = (name) => screen.getByRole("button", { name });
  const isOn = (name) => button(name).getAttribute("aria-pressed") === "true";
  const shown = () =>
    ["Bulb", "Oak", "Jig"].filter((name) => isOn(`Show ${name}`));
  const click = (name) => fireEvent.click(button(name));

  click("Show only Bulb");
  expect(shown()).toEqual(["Bulb"]);
  expect(isOn("Show only Bulb")).toBe(true);
  // It stays in sight without the mouse over it, unlike the others
  const opacity = (name) => getComputedStyle(button(name)).opacity;
  expect(opacity("Show only Bulb")).toBe("1");
  expect(opacity("Show only Oak")).toBe("0");
  // And as large, so that a second click in the same place can't miss it
  const size = (name) => {
    const { width, height } = button(name).getBoundingClientRect();
    return [width, height];
  };
  expect(size("Show only Bulb")).toEqual(size("Show only Oak"));
  click("Show only Bulb");
  expect(filter).toBe(SHOW_ALL);
  expect(isOn("Show only Bulb")).toBe(false);

  // Another part's button moves on to that part
  click("Show only Bulb");
  click("Show only Oak");
  expect(shown()).toEqual(["Oak"]);
  expect(isOn("Show only Bulb")).toBe(false);
  // Also after a look at another part
  click("Show Jig");
  expect(shown()).toEqual(["Oak", "Jig"]);
  expect(isOn("Show only Oak")).toBe(false);
  click("Show Jig");
  expect(isOn("Show only Oak")).toBe(true);
  click("Show only Oak");
  expect(filter).toBe(SHOW_ALL);

  click("Show only all parts");
  expect(shown()).toEqual(["Bulb", "Oak"]);
  click("Show only all parts");
  expect(filter).toBe(SHOW_ALL);
});
