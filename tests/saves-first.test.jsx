/**
 * Renaming the open project reloads the page, and duplicating it copies what's
 * on GitHub, so its changes are saved first. So they are for Collaborate.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/saves-first.test.jsx
 */
import React, { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";

const mocks = vi.hoisted(() => ({
  unsaved: false,
  calls: [],
  octokit: { request: async () => ({ data: {} }) },
  notify: vi.fn(),
}));

vi.mock("../src/hooks/useUnsavedChanges.js", () => ({
  default: () => false,
  hasUnsavedChanges: () => mocks.unsaved,
}));
vi.mock("../src/contexts/index.js", () => ({
  useAuth: () => ({
    authorizedUserOcto: mocks.octokit,
    setIsReturningFromMode: () => {},
  }),
  useAppState: () => ({ setNotification: mocks.notify }),
  useRendering: () => ({}),
  useProject: () => ({
    waitForSave: async () => mocks.calls.push("wait"),
    // null: GitHub refused, so the page isn't reloaded under the test
    renameProject: async (_octokit, name) => {
      mocks.calls.push(`rename ${name}`);
      return null;
    },
    duplicateProject: async (_octokit, _progress, name) => {
      mocks.calls.push(`duplicate ${name}`);
      return null;
    },
  }),
}));
vi.mock("../src/components/secondary/ProgressBarManager.jsx", () => ({
  useProgressBar: () => {},
}));

import DuplicateCompleteDialog from "../src/components/secondary/DuplicateCompleteDialog.jsx";
import TopMenu from "../src/components/secondary/TopMenu.jsx";

const Where = () => <p data-testid="where">{useLocation().pathname}</p>;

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

/** Renames or duplicates the project, with a save that works or doesn't. */
function choose(entry, { unsaved, saveWorks = true }) {
  mocks.unsaved = unsaved;
  const saveProject = async () => {
    mocks.calls.push("save");
    await Promise.resolve();
    if (saveWorks) mocks.unsaved = false;
  };
  function Editor() {
    const [duplicateDialog, setDuplicateDialog] = useState(false);
    return (
      <TopMenu {...{ saveProject, duplicateDialog, setDuplicateDialog }} />
    );
  }
  render(
    <MemoryRouter>
      <Editor />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Project" }));
  fireEvent.click(screen.getByRole("menuitem", { name: entry }));
  fireEvent.change(screen.getByLabelText("New project name"), {
    target: { value: "Crate" },
  });
  fireEvent.submit(document.querySelector("form"));
}

describe.each([
  ["Rename", "rename Crate", "wasn't renamed"],
  ["Duplicate", "duplicate Crate", "wasn't duplicated"],
])("%s", (entry, done, refusal) => {
  it("saves changes first", async () => {
    choose(entry, { unsaved: true });
    await waitFor(() => expect(mocks.calls).toEqual(["wait", "save", done]));
  });

  it("goes straight ahead with nothing to save", async () => {
    choose(entry, { unsaved: false });
    await waitFor(() => expect(mocks.calls).toEqual(["wait", done]));
  });

  it("stops when the save fails", async () => {
    choose(entry, { unsaved: true, saveWorks: false });
    await waitFor(() => expect(mocks.notify).toHaveBeenCalled());
    expect(mocks.notify.mock.lastCall[0]).toContain(refusal);
    expect(mocks.calls).toEqual(["wait", "save"]);
  });
});

it("duplicates someone else's project without trying to save to it", async () => {
  GlobalVariables.currentRepo = { name: "Box", owner: { login: "other" } };
  choose("Duplicate", { unsaved: true });
  await waitFor(() => expect(mocks.calls).toEqual(["duplicate Crate"]));
});

it.each([true, false])(
  "shows on the Collaborate menu that it saves first (works: %s)",
  async (saveWorks) => {
    mocks.unsaved = true;
    GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Box" };
    let finish;
    const saveProject = vi.fn(async () => {
      await new Promise((resolve) => (finish = resolve));
      if (saveWorks) mocks.unsaved = false;
    });
    render(
      <MemoryRouter initialEntries={["/tester/Box"]}>
        <TopMenu saveProject={saveProject} />
        <Where />
      </MemoryRouter>,
    );
    const openMenu = () =>
      fireEvent.click(screen.getByRole("button", { name: /Collaborate/ }));
    const entry = () =>
      screen.getByRole("menuitem", { name: "Changes from others" });
    const spinner = () => screen.queryByLabelText("Saving first");
    expect(spinner()).toBeNull();
    openMenu();
    fireEvent.click(entry());
    await waitFor(() => expect(finish).toBeTruthy());
    expect(spinner()).toBeTruthy();
    openMenu(); // impatient
    expect(entry().disabled).toBe(true);
    finish();
    await waitFor(() => expect(spinner()).toBeNull());
    expect(saveProject).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("where").textContent).toBe(
      saveWorks ? "/collaborate/tester/Box" : "/tester/Box",
    );
    GlobalVariables.currentAWSnode = null;
  },
);

it("opens the copy only once changes are saved", async () => {
  const beforeOpening = vi.fn().mockResolvedValue(false);
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <DuplicateCompleteDialog
        {...{ onClose, beforeOpening }}
        newProjectName="Crate"
        newProjectOwner="tester"
        newProjectRepoName="Crate"
      />
      <Where />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open new project" }));
  await waitFor(() => expect(beforeOpening).toHaveBeenCalled());
  await Promise.resolve();
  expect(screen.getByTestId("where").textContent).toBe("/");
});
