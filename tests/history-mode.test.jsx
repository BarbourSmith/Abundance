/**
 * The version history page (HistoryMode.jsx): what it shows when, and what
 * reverting does. The canvas, 3D view and code editor are left out; the atoms
 * are real, with a stand-in for the CAD worker.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/history-mode.test.jsx
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { serializeProjectForChangeDetection } from "../src/js/projectSaveBaseline.js";
import { VERSIONS_PER_PAGE, takeNextLoad } from "../src/js/projectVersions.js";
import { whenComputed } from "../src/js/versionSession.js";
import HistoryMode from "../src/components/main-routes/HistoryMode.jsx";

const mocks = vi.hoisted(() => ({
  octokit: null,
  restoring: false, // whether the saved sign-in is still being checked
  notify: vi.fn(),
  setActiveAtom: vi.fn(),
  setReturning: vi.fn(),
  revert: vi.fn(),
  updateIndex: vi.fn(),
}));

vi.mock("../src/contexts/index.js", () => ({
  useAuth: () => ({
    authorizedUserOcto: mocks.octokit,
    userScopes: [],
    isRestoringSession: mocks.restoring,
    setIsReturningFromMode: mocks.setReturning,
  }),
  useAppState: () => ({
    activeAtom: null,
    setActiveAtom: mocks.setActiveAtom,
    setNotification: mocks.notify,
  }),
  useRendering: () => ({ renderBarVisible: false, outdatedMesh: false }),
  useFileImport: () => ({}),
}));
vi.mock("../src/components/main-routes/flowCanvas.jsx", () => ({
  default: () => null,
}));
vi.mock("../src/components/main-routes/lowerHalf.jsx", () => ({
  default: React.forwardRef(({ fullHeight }, _ref) => (
    <div data-testid="model">{fullHeight ? "full height" : "below atoms"}</div>
  )),
}));
vi.mock("../src/components/secondary/codeWindow.jsx", () => ({
  default: () => null,
}));
vi.mock("../src/components/secondary/ParamsMenu.jsx", () => ({
  default: () => null,
}));
vi.mock("../src/js/projectVersions.js", async (importOriginal) => ({
  ...(await importOriginal()),
  revertToVersion: mocks.revert,
  updateIndexAfterRevert: mocks.updateIndex,
}));

/**
 * A project that outputs a circle; with no diameter, nothing; and with
 * "no file", an Import atom that waits for a file it will never get.
 */
const project = (diameter) => ({
  atomType: "Molecule",
  uniqueID: "id-1",
  name: "Box",
  topLevel: true,
  unitsKey: "MM",
  allAtoms: [
    { atomType: "Output", uniqueID: "id-2", x: 0.9, y: 0.5 },
    ...(diameter === "no file"
      ? [{ atomType: "Import", uniqueID: "id-3", x: 0.5, y: 0.5 }]
      : diameter
        ? [
            {
              atomType: "Circle",
              uniqueID: "id-3",
              x: 0.5,
              y: 0.5,
              ioValues: [{ name: "diameter", ioValue: diameter }],
            },
          ]
        : []),
  ],
  allConnectors: diameter
    ? [{ ap1ID: "id-3", ap2ID: "id-2", ap2Name: "number or geometry" }]
    : [],
});
// Newest first, as GitHub lists them
const saved = { v4: 40, v3: 30, v2: 20, v1: null };
/** What GitHub answers when asked for a version's project file. */
let fileOf;

let realCad;
let shown; // what was last sent to the 3D view
let where;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.currentUser = "tester";
  GlobalVariables.resetView = () => {
    GlobalVariables.displayedAtom = null;
    shown = null;
  };
  GlobalVariables.writeToDisplay = (value, _context, isBackground) => {
    if (!isBackground) shown = value;
  };
  GlobalVariables.cad = {
    _pendingCalls: [],
    cancelAll: vi.fn(),
    circle: async (diameter) => ({
      geometry: `circle-${diameter}`,
      geometryType: "replicad.Drawing",
      tags: [],
      bom: [],
    }),
    stopComparing: vi.fn(async () => {}),
    compareShapes: vi.fn(async (older, newer) => ({
      removed: older ? [{ ...older, geometry: "gone" }] : [],
      added: newer ? [{ ...newer, geometry: "new" }] : [],
      unchanged: [],
      uncut: 0,
    })),
  };
  mocks.octokit = {
    request: vi.fn(async (route, params) => {
      if (route.endsWith("/commits")) {
        const day = (n) =>
          new Date(Date.UTC(2026, 0, 20 - n, 12)).toISOString();
        return {
          data: Object.keys(saved).map((sha, n) => ({
            sha,
            commit: { message: "User Save", committer: { date: day(n) } },
            author: { login: "tester" },
          })),
        };
      }
      return { data: fileOf(params.ref) };
    }),
  };
  fileOf = (id) => JSON.stringify(project(saved[id]));
  mocks.revert.mockResolvedValue({ committed: true, id: "v5" });
  mocks.updateIndex.mockResolvedValue();
});

afterEach(() => {
  cleanup();
  mocks.restoring = false;
  GlobalVariables.cad = realCad;
  GlobalVariables.topLevelMolecule = null;
  GlobalVariables.currentMolecule = null;
  vi.clearAllMocks();
});

/** The project as it's open in the editor: v4, or with an unsaved change. */
async function openInEditor({ unsaved = false } = {}) {
  const top = new Molecule({ owner: "tester", repoName: "Box" });
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Box" };
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  top.loadedProjectKey = "tester/Box";
  await top.deserialize(project(saved.v4));
  GlobalVariables.lastSavedProject = {
    projectKey: "tester/Box",
    json: serializeProjectForChangeDetection(top),
  };
  if (unsaved) {
    top.nodesOnTheScreen
      .find((atom) => atom.atomType === "Circle")
      .inputs[0].setValue(44);
  }
  await whenComputed(top, new AbortController().signal);
  return top;
}

async function openHistory(address = "/history/tester/Box") {
  const Where = () => {
    where = useLocation();
    return null;
  };
  render(
    <MemoryRouter initialEntries={[address]}>
      <Where />
      <Routes>
        <Route path="/history/:owner/:repoName" element={<HistoryMode />} />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(rows().length).toBeGreaterThan(3));
  await idle();
}

const rows = () => [...document.querySelectorAll(".version-row")];
const selected = () =>
  rows().flatMap((row, n) =>
    row.classList.contains("is-selected") ? [n] : [],
  );
const status = () => screen.getByRole("status").textContent;
const idle = () =>
  waitFor(() => expect(status()).not.toMatch(/Loading|Computing|Comparing/), {
    timeout: 5000,
  });
async function press(element) {
  await act(async () => fireEvent.click(element));
  await idle();
}
const button = (name) => screen.getByRole("button", { name });
const colorsOf = (geometry) => geometry.geometry.map((leaf) => leaf.color);

describe("from the editor", () => {
  it("starts with the project as it is, and loads a version when one is picked", async () => {
    const live = await openInEditor();
    await openHistory();
    expect(selected()).toEqual([0]);
    expect(shown).toBe(live.value);
    expect(mocks.octokit.request).toHaveBeenCalledTimes(1); // just the list
    expect(where.search).toBe("");

    await press(rows()[2]);
    expect(selected()).toEqual([2]);
    expect(shown.geometry).toBe("circle-20");
    expect(where.search).toBe("?version=v2");
    expect(GlobalVariables.readOnlyReason).toMatch(/version history/);

    // The current version needs no loading: it's the project in the editor
    await press(rows()[0]);
    expect(shown).toBe(live.value);
    expect(mocks.octokit.request).toHaveBeenCalledTimes(2);

    await act(async () => fireEvent.click(button("Back to Editor")));
    expect(where.pathname).toBe("/tester/Box");
    expect(mocks.setReturning).toHaveBeenLastCalledWith(true);
    expect(mocks.setActiveAtom).toHaveBeenLastCalledWith(live);
    expect(GlobalVariables.topLevelMolecule).toBe(live);
    expect(GlobalVariables.readOnlyReason).toBeNull();
  });

  it("waits for the project if it was still computing", async () => {
    const live = await openInEditor();
    let finish;
    GlobalVariables.cad.circle = () => new Promise((done) => (finish = done));
    live.nodesOnTheScreen
      .find((atom) => atom.atomType === "Circle")
      .inputs[0].setValue(41);
    const opening = openHistory();
    await waitFor(() => expect(status()).toBe("Computing this version…"));
    expect(shown?.geometry).toBeUndefined();
    finish({
      geometry: "circle-41",
      geometryType: "replicad.Drawing",
      tags: [],
      bom: [],
    });
    await opening;
    expect(status()).toBe("");
    expect(shown.geometry).toBe("circle-41");
  });

  it("says when a version has nothing to show", async () => {
    await openInEditor();
    await openHistory();
    await press(rows()[3]);
    expect(status()).toMatch(/Nothing is connected to its output/);
  });

  it("says what a version is waiting for when it can't finish", async () => {
    await openInEditor();
    await openHistory();
    fileOf = () => JSON.stringify(project("no file"));
    await press(rows()[2]);
    expect(status()).toBe(
      "It didn't finish computing. Import is still waiting for something it needs.",
    );
    // Comparing it would show all of the other version as new
    await press(button("Compare"));
    expect(status()).toMatch(/couldn't be computed. Import is still waiting/);
    expect(GlobalVariables.cad.compareShapes).not.toHaveBeenCalled();
  });

  it("shows nothing that isn't the project as a version of it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const live = await openInEditor();
    await openHistory();
    // GitHub's description of the file, as the browser's cache answered a
    // request for a large project file's contents
    fileOf = () => ({
      type: "file",
      name: "project.abundance",
      path: "project.abundance",
      content: "",
      encoding: "none",
      git_url: "https://api.github.com/repos/tester/Box/git/blobs/b10b",
    });
    await press(rows()[2]);
    expect(status()).toMatch(
      /description of the file in place of its contents/,
    );
    expect(screen.getByRole("status").className).toContain("is-error");
    // No empty project named after the file took the place of the model
    expect(GlobalVariables.topLevelMolecule).toBe(live);

    // It isn't kept: once GitHub answers properly, the version loads
    fileOf = (id) => JSON.stringify(project(saved[id]));
    await press(rows()[1]);
    await press(rows()[2]);
    expect(status()).toBe("");
    expect(shown.geometry).toBe("circle-20");
  });

  it("compares the version that's shown with the current one", async () => {
    const live = await openInEditor();
    await openHistory();
    await press(rows()[2]);
    await press(button("Compare"));
    expect(selected()).toEqual([0, 2]);
    const [older, newer, context] =
      GlobalVariables.cad.compareShapes.mock.lastCall;
    expect(older.geometry).toBe("circle-20");
    expect(newer).toBe(live.value);
    expect(context).toEqual({ project: "id-1" });
    expect(where.search).toBe("?compare=v2...v4");
    expect(screen.getByTestId("model").textContent).toBe("full height");
    // It's drawn a moment after the status says it's done
    await waitFor(() => expect(shown).not.toBeNull());
    expect(colorsOf(shown)).toEqual(["#a1f908", "#D9544D"]);

    await press(screen.getByLabelText("Added"));
    expect(colorsOf(shown)).toEqual(["#D9544D"]);

    // A third version takes the place of the one picked longest ago
    await press(rows()[1]);
    expect(selected()).toEqual([0, 1]);
    expect(GlobalVariables.cad.compareShapes.mock.lastCall[0].geometry).toBe(
      "circle-30",
    );
    await press(rows()[1]);
    expect(selected()).toEqual([0]);
    expect(screen.getByText(/Check two versions/)).toBeTruthy();
  });

  it("compares the current version with the one before it", async () => {
    await openInEditor();
    await openHistory();
    await press(button("Compare"));
    expect(selected()).toEqual([0, 1]);
    expect(where.search).toBe("?compare=v3...v4");
  });

  it("stops a comparison that's no longer wanted", async () => {
    await openInEditor();
    await openHistory();
    const { cad } = GlobalVariables;
    cad.compareShapes.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => fireEvent.click(button("Compare")));
    await waitFor(() => expect(cad.compareShapes).toHaveBeenCalledTimes(1));
    expect(cad.stopComparing).not.toHaveBeenCalled();
    await press(rows()[2]);
    expect(cad.stopComparing).toHaveBeenCalledTimes(1);
    expect(cad.compareShapes).toHaveBeenCalledTimes(2);
    // One that's done has nothing to stop
    await press(button("View"));
    expect(cad.stopComparing).toHaveBeenCalledTimes(1);
  });

  it("treats unsaved changes as the newest version", async () => {
    const live = await openInEditor({ unsaved: true });
    await openHistory();
    expect(rows()).toHaveLength(5);
    expect(rows()[0].textContent).toMatch(/^Unsaved changes/);
    expect(shown.geometry).toBe("circle-44");
    await press(button("Compare"));
    const [older, newer] = GlobalVariables.cad.compareShapes.mock.lastCall;
    expect(older.geometry).toBe("circle-40"); // what was last saved
    expect(newer).toBe(live.value);
    expect(where.search).toBe(""); // can't be linked to
  });
});

describe("reverting", () => {
  const confirm = async () => {
    await press(button("Revert to This Version"));
    const dialog = screen.getByRole("dialog");
    return within(dialog);
  };

  it("asks first", async () => {
    await openInEditor();
    await openHistory();
    expect(screen.queryByRole("button", { name: /^Revert/ })).toBeNull();
    await press(rows()[2]);
    const dialog = await confirm();
    expect(dialog.queryByText(/unsaved changes/)).toBeNull();
    await press(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.revert).not.toHaveBeenCalled();
  });

  it("opens the project afresh at the new version", async () => {
    const live = await openInEditor();
    await openHistory();
    await press(rows()[2]);
    const dialog = await confirm();
    await act(async () =>
      fireEvent.click(dialog.getByRole("button", { name: "Revert" })),
    );
    await waitFor(() => expect(where.pathname).toBe("/tester/Box"));
    expect(mocks.revert).toHaveBeenCalledWith(mocks.octokit, {
      owner: "tester",
      repo: "Box",
      version: expect.objectContaining({ id: "v2" }),
      project: expect.objectContaining({ name: "Box" }),
      unsavedProject: undefined,
    });
    expect(mocks.updateIndex).toHaveBeenCalledTimes(1);
    expect(mocks.setReturning).toHaveBeenLastCalledWith(false);
    expect(takeNextLoad("tester/Box")).toBe("v2"); // what's in v5, too
    expect(GlobalVariables.topLevelMolecule).toBeNull();
    expect(live.status).toBe("disabled");
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.stringMatching(/^Reverted to the version from/),
      "notice",
    );
  });

  it("hands over the unsaved changes to be kept", async () => {
    await openInEditor({ unsaved: true });
    await openHistory();
    await press(rows()[1]); // the last saved version
    const dialog = await confirm();
    expect(dialog.getByText(/your unsaved changes are saved/)).toBeTruthy();
    await act(async () =>
      fireEvent.click(dialog.getByRole("button", { name: "Revert" })),
    );
    await waitFor(() => expect(mocks.revert).toHaveBeenCalled());
    const { version, unsavedProject } = mocks.revert.mock.lastCall[1];
    expect(version.id).toBe("v4");
    const circle = JSON.parse(unsavedProject).allAtoms.find(
      (atom) => atom.atomType === "Circle",
    );
    expect(circle.ioValues[0].ioValue).toBe(44);
  });

  it("leaves everything as it was when it fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const live = await openInEditor({ unsaved: true });
    await openHistory();
    await press(rows()[2]);
    const dialog = await confirm();
    mocks.revert.mockRejectedValue(new Error("offline"));
    await press(dialog.getByRole("button", { name: "Revert" }));
    expect(mocks.notify).toHaveBeenLastCalledWith(
      "Couldn't revert the project: offline",
      "error",
    );
    expect(where.pathname).toBe("/history/tester/Box");
    await act(async () => fireEvent.click(button("Back to Editor")));
    expect(GlobalVariables.topLevelMolecule).toBe(live);
    expect(live.value.geometry).toBe("circle-44");
  });
});

describe("from a link", () => {
  it("shows the version or comparison it names", async () => {
    await openHistory("/history/tester/Box?version=v3");
    expect(selected()).toEqual([1]);
    expect(shown.geometry).toBe("circle-30");
    cleanup();
    await openHistory("/history/tester/Box?compare=v2...v3");
    expect(selected()).toEqual([1, 2]);
    const [older, newer] = GlobalVariables.cad.compareShapes.mock.lastCall;
    expect([older.geometry, newer.geometry]).toEqual([
      "circle-20",
      "circle-30",
    ]);
  });

  it("loads the current version when it names none", async () => {
    await openHistory();
    expect(selected()).toEqual([0]);
    expect(shown.geometry).toBe("circle-40");
    await act(async () => fireEvent.click(button("Back to Editor")));
    // Nothing is set aside, so the editor has to load the project itself
    expect(mocks.setReturning).toHaveBeenLastCalledWith(false);
    expect(GlobalVariables.topLevelMolecule).toBeNull();
  });

  it("lists each version once, however often the sign-in is checked", async () => {
    const listings = () =>
      mocks.octokit.request.mock.calls.filter(([route]) =>
        route.endsWith("/commits"),
      ).length;
    await openHistory();
    expect(rows()).toHaveLength(4);
    mocks.restoring = true;
    await press(button("Compare"));
    mocks.restoring = false;
    await press(button("View"));
    expect(rows()).toHaveLength(4);
    expect(listings()).toBe(1);
  });

  it("lists a version once when a save has moved it onto the next page", async () => {
    const commit = (sha, hoursAgo) => ({
      sha,
      commit: {
        message: "User Save",
        committer: {
          date: new Date(Date.UTC(2026, 0, 20, 12) - hoursAgo * 3600_000),
        },
      },
      author: { login: "tester" },
    });
    const firstPage = Array.from({ length: VERSIONS_PER_PAGE }, (_, n) =>
      commit(n === 0 ? "v4" : `older-${n}`, n),
    );
    mocks.octokit.request.mockImplementation(async (route, params) => {
      if (!route.endsWith("/commits")) return { data: fileOf(params.ref) };
      return {
        data:
          params.page === 1
            ? firstPage
            : [firstPage.at(-1), commit("oldest", VERSIONS_PER_PAGE)],
      };
    });
    await openHistory();
    expect(rows()).toHaveLength(VERSIONS_PER_PAGE);
    await press(button("Show Older Versions"));
    expect(rows()).toHaveLength(VERSIONS_PER_PAGE + 1);
    expect(
      screen.queryByRole("button", { name: "Show Older Versions" }),
    ).toBeNull();
  });

  it("lets others look but not revert", async () => {
    GlobalVariables.currentUser = "visitor";
    await openHistory("/history/tester/Box?version=v3");
    expect(screen.queryByRole("button", { name: /Revert/ })).toBeNull();
    await act(async () => fireEvent.click(button("Back to Project")));
    expect(where.pathname).toBe("/run/tester/Box");
  });
});
