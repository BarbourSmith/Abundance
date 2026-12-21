/**
 * Run mode's panel: its tabs, "See it", and where it goes.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/run-panel.test.jsx
 */
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const github = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../src/js/githubClient.js", async (original) => ({
  ...(await original()),
  getSignedInOctokit: () => github,
}));

import { partsSummary } from "../src/js/BOM.js";
import { runModePanes, TOP_BAR_HEIGHT } from "../src/js/editorLayout.js";
import ProjectDetails, {
  projectDates,
} from "../src/components/secondary/ProjectDetails.jsx";
import RunPanel from "../src/components/secondary/RunPanel.jsx";

const part = (madeBy, material, values = {}) => ({
  BOMitemName: "Part",
  numberNeeded: 1,
  costUSD: 0,
  madeBy,
  material,
  ...values,
});
const NO_TAGS = { tags: [], activeTags: new Set(), showTag: () => {} };
const details = (node, props) =>
  render(
    <ProjectDetails
      owner="maker"
      repoName="Table_Lamp"
      node={node && { owner: "maker", repoName: "Table_Lamp", ...node }}
      projectTags={NO_TAGS}
      {...props}
    />,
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
afterEach(cleanup);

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
    "Likes: 13",
    "Copies made: 3",
    "People who worked on it: 2",
    "How much other projects use it, from 1 to 5: 4/5",
  ]);
});

it("leaves out zeros, a rating of 1, and people GitHub won't count", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  github.request.mockRejectedValue(new Error("rate limit"));
  details({ likes: 0, forks: 0, ranking: 1 }, { likesSince: -1 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(stats()).toEqual([]);
  // Nor is anything missing before the project has loaded
  cleanup();
  details(undefined);
  expect(document.body.textContent.trim()).toBe("Table Lampby maker");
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

it("sums up the parts list and opens it at one kind of part", () => {
  const items = [
    part("Buy", undefined, { costUSD: 4.5 }),
    part("Buy"),
    part("Cut", "18 mm plywood"),
    part("Cut", "18 mm plywood"),
    part("Cut", "12 mm MDF"),
    part("Cut", "3 mm acrylic"),
    part("Print", ""),
  ];
  expect(partsSummary(items)).toEqual([
    {
      madeBy: "Buy",
      title: "2 things to buy",
      detail: "$4.50, without 1 item that has no price yet",
    },
    {
      madeBy: "Cut",
      title: "3 materials to cut",
      detail: "18 mm plywood, 12 mm MDF and 3 mm acrylic",
    },
    { madeBy: "Print", title: "1 part to print", detail: "" },
  ]);
  const onOpenParts = vi.fn();
  details({}, { molecule: { partsList: () => items }, onOpenParts });
  fireEvent.click(screen.getByRole("button", { name: /3 materials to cut/ }));
  expect(onOpenParts).toHaveBeenCalledWith("Cut");
});

it("lets parts with a tag be hidden", () => {
  const showTag = vi.fn();
  const projectTags = { tags: ["Jig"], activeTags: new Set(["Jig"]), showTag };
  details({}, { projectTags });
  fireEvent.click(screen.getByRole("checkbox", { name: "Jig" }));
  expect(showTag).toHaveBeenCalledWith("Jig", false);
});
