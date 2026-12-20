/**
 * Run mode's top bar, and its copy window.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/run-top-bar.test.jsx
 */
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { page } from "@vitest/browser/context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: {},
  app: {},
  forkProject: vi.fn(),
  tutorial: { isActive: false },
}));
vi.mock("../src/contexts/index.js", () => ({
  useAuth: () => mocks.auth,
  useAppState: () => mocks.app,
  useRendering: () => ({}),
}));
vi.mock("../src/contexts/ProjectContext.jsx", () => ({
  useProject: () => ({ forkProject: mocks.forkProject }),
}));
vi.mock("../src/js/indexApi.js", () => ({
  githubAuthHeaders: async () => ({}),
  withGitHubToken: async (body) => body,
}));
vi.mock("../src/tutorial/TutorialManager", () => ({
  useTutorial: () => mocks.tutorial,
}));

import "../src/styles/global.css";
import GlobalVariables from "../src/js/globalvariables.js";
import RunTopBar from "../src/components/secondary/RunTopBar.jsx";
import { TutorialOverlay } from "../src/tutorial/TutorialOverlay";
import { tutorials } from "../src/tutorial/TutorialSteps";

let location;
function Place() {
  location = useLocation();
  return null;
}
const show = (props) =>
  render(
    <MemoryRouter initialEntries={["/run/maker/Stool"]}>
      <Place />
      <Routes>
        <Route
          path="/run/*"
          element={<RunTopBar owner="maker" repoName="Stool" {...props} />}
        />
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>,
  );
const button = (name) => screen.queryByRole("button", { name });
const copyWindow = () => screen.queryByRole("dialog", { name: "Make a copy" });

beforeEach(async () => {
  await page.viewport(1200, 760);
  mocks.auth = {
    authorizedUserOcto: null,
    authRedirectHandler: vi.fn(),
    setIsReturningFromMode: vi.fn(),
  };
  mocks.app = {
    redirectType: null,
    setRedirectType: vi.fn(),
    setNotification: vi.fn(),
  };
  mocks.tutorial = { isActive: false };
  GlobalVariables.currentRepo = { owner: { login: "maker" }, name: "Stool" };
  GlobalVariables.currentAWSnode = { owner: "maker", repoName: "Stool" };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mocks.forkProject.mockReset();
  GlobalVariables.currentRepo = null;
  GlobalVariables.currentAWSnode = null;
});

it("names the project and opens how it's built", () => {
  show();
  expect(screen.getByRole("heading", { name: "Stool" })).toBeTruthy();
  expect(screen.getByText("by maker")).toBeTruthy();
  expect(button("Edit")).toBeNull();
  fireEvent.click(button("See how it's built"));
  expect(location.pathname).toBe("/preview/maker/Stool");
  expect(mocks.auth.setIsReturningFromMode).toHaveBeenCalledWith(true);
});

it("offers an owner Edit, and no copy", () => {
  show({ isOwner: true });
  expect(button("Make a copy")).toBeNull();
  expect(button("See how it's built")).toBeNull();
  fireEvent.click(button("Edit"));
  expect(location.pathname).toBe("/maker/Stool");
});

it("takes the logo to the projects, past the sign-in page", () => {
  show();
  fireEvent.click(button("Back to projects"));
  expect(location.pathname).toBe("/");
  expect(location.state).toEqual({ fromRunMode: true });
});

it("waits for the project before sharing, liking or copying", () => {
  GlobalVariables.currentRepo = null;
  show();
  for (const name of [/^Share/, /^Like/, "Make a copy"]) {
    expect(button(name).disabled).toBe(true);
  }
  expect(button("See how it's built").disabled).toBe(false);
});

it("asks before copying, and signs a guest in first", () => {
  show();
  fireEvent.click(button("Make a copy"));
  expect(copyWindow().textContent).toContain("Copy Stool by maker");
  expect(document.activeElement.textContent).toBe("Make a copy");
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(copyWindow()).toBeNull();

  fireEvent.click(button("Make a copy"));
  fireEvent.click(copyWindow().querySelector("[data-autofocus]"));
  expect(mocks.auth.authRedirectHandler).toHaveBeenCalledWith({
    authType: "fork",
  });
  expect(mocks.forkProject).not.toHaveBeenCalled();
});

it("shows a like that was saved, and takes back one that wasn't", async () => {
  mocks.auth.authorizedUserOcto = {};
  let saves = true;
  vi.spyOn(window, "fetch").mockImplementation(async (url, options) =>
    options?.method === "POST"
      ? new Response("{}", { status: saves ? 200 : 500 })
      : new Response(JSON.stringify({ repos: [] })),
  );
  show();
  const like = button("Like this project");
  const liked = () => like.getAttribute("aria-pressed");
  // What's already liked has loaded
  await new Promise((resolve) => setTimeout(resolve, 50));
  fireEvent.click(like);
  await waitFor(() => expect(like.disabled).toBe(false));
  expect(liked()).toBe("true");
  saves = false;
  fireEvent.click(like);
  await waitFor(() => expect(like.disabled).toBe(false));
  expect(liked()).toBe("true");
});

it("keeps copying and browsing in a menu on a phone", async () => {
  await page.viewport(393, 750);
  show();
  expect(button("Make a copy")).toBeNull();
  const bar = document.querySelector(".top-bar");
  expect(bar.scrollWidth).toBeLessThanOrEqual(393);
  fireEvent.click(button("More"));
  expect(screen.getByText("By maker")).toBeTruthy();
  expect(
    screen.getAllByRole("menuitem").map((item) => item.textContent),
  ).toEqual(["See how it's built", "Make a copy", "Browse projects"]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Make a copy" }));
  expect(copyWindow()).toBeTruthy();
});

it("has room for the tutorial's message about going back", () => {
  const root = document.createElement("div");
  root.id = "overlay-root";
  document.body.append(root);
  show({ isOwner: true });
  mocks.tutorial = {
    isActive: true,
    currentStep: tutorials.gettingStarted.find(
      ({ id }) => id === "back-to-create",
    ),
  };
  render(<TutorialOverlay />);
  const card = document.querySelector(".tutorial-card").getBoundingClientRect();
  const edit = button("Edit").getBoundingClientRect();
  expect(card.top).toBeGreaterThan(edit.bottom);
  expect(card.left).toBeGreaterThan(0);
  expect(card.right).toBeLessThanOrEqual(1200);
  root.remove();
});
