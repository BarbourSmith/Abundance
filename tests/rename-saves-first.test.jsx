/**
 * Renaming the open project reloads the page, so its changes are saved first.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/rename-saves-first.test.jsx
 */
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";

const mocks = vi.hoisted(() => ({
  unsaved: false,
  calls: [],
  notify: vi.fn(),
}));

vi.mock("../src/hooks/useUnsavedChanges.js", () => ({
  default: () => false,
  hasUnsavedChanges: () => mocks.unsaved,
}));
vi.mock("../src/contexts/index.js", () => ({
  useAuth: () => ({ authorizedUserOcto: {} }),
  useAppState: () => ({ setNotification: mocks.notify }),
  useRendering: () => ({}),
  useProject: () => ({
    waitForSave: async () => mocks.calls.push("wait"),
    // null: GitHub refused, so the page isn't reloaded under the test
    renameProject: async (_octokit, name) => {
      mocks.calls.push(`rename ${name}`);
      return null;
    },
  }),
}));
vi.mock("../src/components/secondary/ProgressBarManager.jsx", () => ({
  useProgressBar: () => {},
}));

import TopMenu from "../src/components/secondary/TopMenu.jsx";

beforeEach(() => {
  mocks.calls = [];
  GlobalVariables.currentUser = "tester";
  GlobalVariables.currentRepo = { name: "Box", owner: { login: "tester" } };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  GlobalVariables.currentRepo = null;
});

/** Renames the project, with a save that works or doesn't. */
function rename({ unsaved, saveWorks = true }) {
  mocks.unsaved = unsaved;
  const saveProject = async () => {
    mocks.calls.push("save");
    await Promise.resolve();
    if (saveWorks) mocks.unsaved = false;
  };
  render(
    <MemoryRouter>
      <TopMenu saveProject={saveProject} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Project" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
  fireEvent.change(screen.getByLabelText("New project name"), {
    target: { value: "Crate" },
  });
  fireEvent.submit(document.querySelector("form"));
}

it("saves changes, then renames", async () => {
  rename({ unsaved: true });
  await waitFor(() =>
    expect(mocks.calls).toEqual(["wait", "save", "rename Crate"]),
  );
});

it("renames straight away with nothing to save", async () => {
  rename({ unsaved: false });
  await waitFor(() => expect(mocks.calls).toEqual(["wait", "rename Crate"]));
});

it("doesn't rename when the save fails", async () => {
  rename({ unsaved: true, saveWorks: false });
  await waitFor(() => expect(mocks.notify).toHaveBeenCalled());
  expect(mocks.notify.mock.lastCall[0]).toContain("wasn't renamed");
  expect(mocks.calls).toEqual(["wait", "save"]);
});
