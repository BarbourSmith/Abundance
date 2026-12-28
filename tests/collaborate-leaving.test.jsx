/**
 * Leaving Collaborate while it changes the project on GitHub: the editor must
 * not go on with the project as it was, or its next save would undo the change.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/collaborate-leaving.test.jsx
 */
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { rememberBranch } from "../src/js/projectBranches.js";
import { loadsHeld, takeNextLoad } from "../src/js/projectVersions.js";
import CollaborateMode from "../src/components/main-routes/CollaborateMode.jsx";

const mocks = vi.hoisted(() => ({
  octokit: {},
  notify: vi.fn(),
  setActiveAtom: vi.fn(),
  setReturning: vi.fn(),
  get: vi.fn(),
  takeBack: vi.fn(),
  panel: null,
}));

vi.mock("../src/contexts/index.js", () => ({
  useAuth: () => ({
    authorizedUserOcto: mocks.octokit,
    isRestoringSession: false,
    setIsReturningFromMode: mocks.setReturning,
  }),
  useAppState: () => ({
    activeAtom: null,
    setActiveAtom: mocks.setActiveAtom,
    setNotification: mocks.notify,
  }),
  useRendering: () => ({ renderBarVisible: false }),
  useFileImport: () => ({}),
}));
vi.mock("../src/js/collaboration.js", async (importOriginal) => ({
  ...(await importOriginal()),
  loadCollaboration: async () => ({
    owner: "tester",
    repo: "Box",
    requests: [],
    copies: 0,
    branch: "main",
    openBranch: null,
    fork: {
      branch: "main",
      parentOwner: "maker",
      parentRepo: "Box",
      sent: { number: 1 },
    },
  }),
  getOriginalChanges: mocks.get,
}));
vi.mock("../src/js/pullRequests.js", async (importOriginal) => ({
  ...(await importOriginal()),
  closePullRequest: mocks.takeBack,
}));
const nothing = vi.hoisted(() => () => ({ default: () => null }));
vi.mock("../src/components/main-routes/flowCanvas.jsx", nothing);
vi.mock("../src/components/secondary/codeWindow.jsx", nothing);
vi.mock("../src/components/secondary/TopBar.jsx", nothing);
vi.mock("../src/components/main-routes/lowerHalf.jsx", () => ({
  default: React.forwardRef(() => null),
}));
vi.mock("../src/components/secondary/CollaboratePanel.jsx", () => ({
  ComparisonKey: () => null,
  default: (props) => {
    mocks.panel = props;
    return null;
  },
}));

let realCad;
let live;
let goTo;

beforeEach(async () => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = vi.fn();
  GlobalVariables.resetView = vi.fn();
  GlobalVariables.cad = { _pendingCalls: [], cancelAll: vi.fn() };
  GlobalVariables.currentUser = "tester";
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Box" };
  live = new Molecule({ owner: "tester", repoName: "Box" });
  live.loadedProjectKey = "tester/Box";
  GlobalVariables.topLevelMolecule = live;
  GlobalVariables.currentMolecule = live;
  await live.deserialize({ uniqueID: "id-1", topLevel: true, allAtoms: [] });
  const { serializeProjectForChangeDetection } =
    await import("../src/js/projectSaveBaseline.js");
  GlobalVariables.lastSavedProject = {
    projectKey: "tester/Box",
    json: serializeProjectForChangeDetection(live),
  };

  const Navigation = () => {
    goTo = useNavigate();
    return null;
  };
  render(
    <MemoryRouter initialEntries={["/collaborate/tester/Box"]}>
      <Navigation />
      <Routes>
        <Route
          path="/collaborate/:owner/:repoName"
          element={<CollaborateMode />}
        />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(mocks.panel.project).toBeTruthy());
});

afterEach(() => {
  cleanup();
  GlobalVariables.cad = realCad;
  GlobalVariables.topLevelMolecule = null;
  GlobalVariables.currentMolecule = null;
  takeNextLoad("");
  vi.clearAllMocks();
});

const leave = () => act(async () => goTo("/tester/Box"));

it("has the editor wait, then load the project as it became", async () => {
  let finish;
  mocks.get.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await act(async () => mocks.panel.actions.getTheirs());
  await leave();
  expect(GlobalVariables.topLevelMolecule).toBeNull(); // not the old one
  const held = loadsHeld("Tester/box");
  expect(held).toBeTruthy();

  finish("merged-sha");
  await held;
  expect(loadsHeld("tester/Box")).toBeUndefined();
  expect(takeNextLoad("tester/Box")).toBe("merged-sha");
  expect(mocks.notify).toHaveBeenCalledWith(
    "You have their latest changes.",
    "success",
  );
});

it("doesn't load the default branch's commit on another branch", async () => {
  rememberBranch("tester", "Box", "taller");
  try {
    mocks.get.mockResolvedValue("merged-sha");
    await act(async () => mocks.panel.actions.getTheirs());
    await waitFor(() => expect(loadsHeld("tester/Box")).toBeUndefined());
    expect(takeNextLoad("tester/Box")).toBeUndefined();
  } finally {
    rememberBranch("tester", "Box", null);
  }
});

it("lets the project load, and says why, if the change failed", async () => {
  let fail;
  mocks.get.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await act(async () => mocks.panel.actions.getTheirs());
  await leave();
  const held = loadsHeld("tester/Box");
  fail(new Error("GitHub is down"));
  await held;
  expect(takeNextLoad("tester/Box")).toBeUndefined();
  expect(mocks.notify).toHaveBeenCalledWith("GitHub is down");
});

it.each(["before", "after"])(
  "stops if it needs an answer: asked %s leaving",
  async (when) => {
    let ask;
    const asked = new Promise((resolve) => (ask = resolve));
    let choices = "none";
    mocks.get.mockImplementation(async (_octo, _fork, askWhichToKeep) => {
      await asked;
      choices = await askWhichToKeep([{ id: "x" }]);
      return null;
    });
    await act(async () => mocks.panel.actions.getTheirs());
    if (when === "before") await act(async () => ask());
    await leave();
    ask();
    await loadsHeld("tester/Box");
    expect(choices).toBeNull();
  },
);

it("puts the project back if nothing on GitHub changes it", async () => {
  await leave();
  expect(GlobalVariables.topLevelMolecule).toBe(live);
  expect(loadsHeld("tester/Box")).toBeUndefined();
});

it("puts it back when leaving while taking changes back", async () => {
  mocks.takeBack.mockReturnValue(new Promise(() => {}));
  await act(async () => mocks.panel.actions.takeBack());
  await leave();
  expect(GlobalVariables.topLevelMolecule).toBe(live);
  expect(loadsHeld("tester/Box")).toBeUndefined();
});
