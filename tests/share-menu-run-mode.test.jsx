/**
 * Run mode opens from the Share menu, and the tutorials that send people there
 * light up that entry, which they couldn't click otherwise.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/share-menu-run-mode.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";

const { setIsReturningFromMode } = vi.hoisted(() => ({
  setIsReturningFromMode: vi.fn(),
}));
vi.mock("../src/contexts/index.js", () => ({
  useAuth: () => ({ setIsReturningFromMode }),
  useAppState: () => ({}),
  useRendering: () => ({}),
  useProject: () => ({}),
}));
vi.mock("../src/components/secondary/ProgressBarManager.jsx", () => ({
  useProgressBar: () => {},
}));

import "../src/styles/global.css";
import TopMenu from "../src/components/secondary/TopMenu.jsx";
import * as tutorials from "../src/tutorial/TutorialSteps.ts";

const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
const openMenu = () => {
  render(
    <MemoryRouter>
      <TopMenu />
      <Where />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  return screen.getByRole("menuitem", { name: "Run mode" });
};

beforeEach(() => {
  GlobalVariables.currentRepo = { name: "Box", owner: { login: "tester" } };
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Box" };
});
afterEach(() => {
  cleanup();
  GlobalVariables.currentRepo = null;
  GlobalVariables.currentAWSnode = null;
});

it("opens the project in run mode, ready to come back to", () => {
  fireEvent.click(openMenu());
  expect(screen.getByTestId("where").textContent).toBe("/run/tester/Box");
  expect(setIsReturningFromMode).toHaveBeenCalledWith(true);
});

it("waits for a project", () => {
  GlobalVariables.currentRepo = null;
  expect(openMenu().disabled).toBe(true);
});

it("is inside what the tutorials light up", () => {
  const entry = openMenu().getBoundingClientRect();
  const steps = JSON.parse(JSON.stringify(Object.values(tutorials)))
    .flatMap((set) => Object.values(set).flat())
    .flatMap((step) => step?.steps ?? step)
    .filter((step) => step?.target === "#share-menu-button");
  expect(steps).toHaveLength(2);
  for (const { target, offset } of steps) {
    const button = document.querySelector(target).getBoundingClientRect();
    expect(button.left + offset.left).toBeLessThanOrEqual(entry.left);
    expect(
      button.left + offset.left + button.width + offset.width,
    ).toBeGreaterThanOrEqual(entry.right);
    expect(button.bottom + offset.height).toBeGreaterThanOrEqual(entry.bottom);
  }
});
