/**
 * The projects page's top bar and its tabs.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/projects-top-bar.test.jsx
 */
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { page } from "@vitest/browser/context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../src/contexts/index.js", () => ({
  useAuth: () => ({}),
  useAppState: () => ({}),
  useRendering: () => ({ computingLabel: "Building 3/9" }),
}));

import "../src/styles/global.css";
import "../src/styles/LoginMode.css";
import ProjectTabs from "../src/components/secondary/ProjectTabs.jsx";
import ProjectsTopBar from "../src/components/secondary/ProjectsTopBar.jsx";

const actions = {
  onShowTab: vi.fn(),
  onNewProject: vi.fn(),
  onLogIn: vi.fn(),
  onLogOut: vi.fn(),
  onBackToProject: vi.fn(),
};
const showBar = (props) =>
  render(
    <MemoryRouter>
      <ProjectsTopBar {...actions} {...props} />
    </MemoryRouter>,
  );
const button = (name) => screen.queryByRole("button", { name });
const box = (element) => element.getBoundingClientRect();

beforeEach(() => page.viewport(1200, 760));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("offers logging in, and nothing that needs an account", () => {
  showBar({ user: null });
  fireEvent.click(button("Log in"));
  expect(actions.onLogIn).toHaveBeenCalledOnce();
  expect(button("New project")).toBeNull();
  expect(button("Account")).toBeNull();
  fireEvent.click(button("Back to projects"));
  expect(actions.onShowTab).toHaveBeenCalledWith("featured");
});

it("has New project, help and the account when signed in", () => {
  showBar({ user: "tester" });
  expect(button("Log in")).toBeNull();
  fireEvent.click(button("New project"));
  expect(actions.onNewProject).toHaveBeenCalledOnce();

  fireEvent.click(button("Account"));
  expect(screen.getByText("Signed in as tester")).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "Log out" }));
  expect(actions.onLogOut).toHaveBeenCalledOnce();

  fireEvent.click(button("Help"));
  fireEvent.click(
    screen.getByRole("menuitem", { name: "Frequently asked questions" }),
  );
  expect(actions.onShowTab).toHaveBeenCalledWith("faq");
  // A project left open may still be computing, which isn't about this page
  expect(screen.queryByText("Building 3/9")).toBeNull();
});

it.each([393, 360, 320])(
  "fits the buttons at %i pixels wide",
  async (width) => {
    await page.viewport(width, 650);
    showBar({ user: "tester" });
    const account = box(button("Account"));
    expect(account.right).toBeLessThanOrEqual(width);
    expect(account.right).toBeGreaterThan(width - 20);
  },
);

it.each([1200, 393, 320])(
  "fits everything at %i pixels wide",
  async (width) => {
    await page.viewport(width, 650);
    showBar({
      user: "tester",
      openProject: { name: "Intro Seat", path: "/tester/Intro_Seat" },
    });
    const back = screen.getByRole("link", { name: "Back to Intro Seat" });
    expect(back.getAttribute("href")).toBe("/tester/Intro_Seat");
    fireEvent.click(back);
    expect(actions.onBackToProject).toHaveBeenCalledOnce();
    expect(box(back).right).toBeLessThanOrEqual(
      box(button("New project")).left,
    );
    const account = box(button("Account"));
    expect(account.right).toBeLessThanOrEqual(width);
    expect(account.right).toBeGreaterThan(width - 20);
  },
);

function Tabs({ start = "owned", ...props }) {
  const [current, setCurrent] = useState(start);
  return (
    <div style={{ height: 300, display: "flex" }} className="login-content-div">
      <ProjectTabs {...props} current={current} onSelect={setCurrent} />
    </div>
  );
}
const open = () => document.querySelector(".project-tab[aria-current]");

it("marks the open tab, and only shows your lists when signed in", () => {
  const { rerender } = render(<Tabs signedIn hasPullRequests isNewUser />);
  expect(open().textContent).toBe("My projects");
  expect(screen.getByLabelText("You have pull requests")).toBeTruthy();
  expect(button("Getting started").className).toContain("highlight");
  fireEvent.click(button("Getting started"));
  expect(open().textContent).toBe("Getting started");
  expect(open().className).not.toContain("highlight");

  rerender(<Tabs signedIn={false} />);
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Featured",
    "Molecule library",
  ]);
});

it("keeps Getting started marked on the questions page", () => {
  render(<Tabs signedIn start="faq" />);
  expect(open().textContent).toBe("Getting started");
});

it("is a row on a phone that scrolls to the open tab", async () => {
  await page.viewport(393, 650);
  render(<Tabs signedIn start="all" />);
  const row = box(screen.getByRole("navigation"));
  expect(row.height).toBeLessThan(80);
  expect(box(open()).right).toBeLessThanOrEqual(row.right);
  expect(box(button("Getting started")).right).toBeLessThan(0);
});
