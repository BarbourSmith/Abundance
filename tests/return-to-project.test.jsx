/**
 * Coming back to the editor from run mode or the version history picks up the
 * project still in memory, but only if it really is the one being opened.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/return-to-project.test.jsx
 */
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import GlobalVariables from "../src/js/globalvariables.js";
import {
  ProjectProvider,
  useProject,
} from "../src/contexts/ProjectContext.jsx";

vi.mock("../src/contexts/AuthContext.jsx", () => ({
  useAuth: () => ({
    authorizedUserOcto: {},
    isReturningFromMode: true,
    setIsReturningFromMode: () => {},
    setIsReauthentication: () => {},
  }),
}));
vi.mock("../src/contexts/AppStateContext.jsx", () => ({
  useAppState: () => ({ setNotification: () => {} }),
}));

let project;
const loadProject = vi.fn();

beforeEach(() => {
  const Harness = () => {
    project = useProject();
    return null;
  };
  render(
    <MemoryRouter>
      <ProjectProvider loadProject={loadProject}>
        <Harness />
      </ProjectProvider>
    </MemoryRouter>,
  );
  GlobalVariables.resetView = () => {};
  GlobalVariables.currentAWSnode = { owner: "me", repoName: "Box" };
  const item = { owner: "me", repoName: "Box" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ item }))),
  );
});

afterEach(() => {
  cleanup();
  GlobalVariables.topLevelMolecule = null;
  GlobalVariables.currentBranch = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function returnWith(molecule, options) {
  GlobalVariables.topLevelMolecule = molecule;
  await act(() => project.loadProjectManager("me", "Box", options));
}
const molecule = (values) => ({ disable: vi.fn(), ...values });

it("keeps the project as it was left", async () => {
  const left = molecule({ loadedProjectKey: "me/Box" });
  await returnWith(left);
  expect(loadProject).not.toHaveBeenCalled();
  expect(GlobalVariables.topLevelMolecule).toBe(left);
  expect(left.disable).not.toHaveBeenCalled();
});

it("loads it when another project is in memory", async () => {
  const other = molecule({ loadedProjectKey: "me/Chair", topLevel: true });
  await returnWith(other);
  expect(loadProject).toHaveBeenCalledTimes(1);
  expect(GlobalVariables.topLevelMolecule).not.toBe(other);
});

it("loads it when nothing is in memory", async () => {
  await returnWith(null);
  expect(loadProject).toHaveBeenCalledTimes(1);
});

it("keeps a project left on a branch, for the editor that wants that branch", async () => {
  const left = molecule({ loadedProjectKey: "me/Box" });
  GlobalVariables.currentBranch = "idea";
  await returnWith(left, { branch: "idea" });
  expect(loadProject).not.toHaveBeenCalled();
  expect(GlobalVariables.currentBranch).toBe("idea");

  // Run mode shows it as it is, whatever branch that's on
  await returnWith(left);
  expect(loadProject).not.toHaveBeenCalled();
  expect(GlobalVariables.currentBranch).toBe("idea");
});

it("loads the branch the editor wants when another one is in memory", async () => {
  // Run mode, opened by its link, loaded the default branch
  const left = molecule({ loadedProjectKey: "me/Box" });
  await returnWith(left, { branch: "idea" });
  expect(loadProject).toHaveBeenCalledTimes(1);
  expect(GlobalVariables.topLevelMolecule).not.toBe(left);
  expect(GlobalVariables.currentBranch).toBe("idea");
});

it("opens the default branch unless one is asked for", async () => {
  GlobalVariables.currentBranch = "left-over";
  await returnWith(null);
  expect(GlobalVariables.currentBranch).toBeNull();
});
