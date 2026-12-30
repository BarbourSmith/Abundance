/**
 * Showing earlier versions of a project (src/js/versionSession.js) without
 * disturbing the one the user has open in the editor.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/version-session.test.js
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { serializeProjectForChangeDetection } from "../src/js/projectSaveBaseline.js";
import { VersionSession, whenComputed } from "../src/js/versionSession.js";
import { runTool } from "../src/agent/runtime.js";

const atom = (atomType, uniqueID, values) => ({
  atomType,
  uniqueID,
  x: 0.5,
  y: 0.5,
  ...values,
});
const wire = (ap1ID, ap2ID, ap2Name = "number or geometry") => ({
  ap1ID,
  ap2ID,
  ap2Name,
});
const circle = (id, diameter) =>
  atom("Circle", id, { ioValues: [{ name: "diameter", ioValue: diameter }] });
const molecule = (id, name, allAtoms, allConnectors = [], values = {}) =>
  atom("Molecule", id, {
    name,
    allAtoms: [atom("Output", `${id}-output`, { x: 0.9 }), ...allAtoms],
    allConnectors,
    ...values,
  });
const project = (allAtoms, allConnectors = [], id = "id-1") =>
  molecule(id, "Box", allAtoms, allConnectors, {
    topLevel: true,
    unitsKey: "MM",
  });
/** A project that outputs one circle. */
const round = (diameter, id) =>
  project([circle("c", diameter)], [wire("c", `${id ?? "id-1"}-output`)], id);

const neverAborted = new AbortController().signal;
const get = (json) => async () => structuredClone(json);

let realCad;
let computed; // the atoms the CAD worker was asked to compute, in order
let contexts; // the projects it was asked to compute them in
let live;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = vi.fn();
  GlobalVariables.resetView = vi.fn();
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Box" };
  computed = [];
  contexts = new Set();
  const record = (args) => {
    computed.push(args.at(-1)?.__cadTaskMeta?.atomId);
    contexts.add(args.at(-2)?.project);
  };
  GlobalVariables.cad = {
    _pendingCalls: [],
    cancelAll: vi.fn(),
    compareShapes: vi.fn(async () => "compared"),
    circle: async (...args) => {
      record(args);
      if (args[0] < 0) throw new Error("a circle can't be that small");
      return {
        geometry: `circle-${args[0]}`,
        geometryType: "replicad.Drawing",
        plane: null,
        color: "#5A5A5A",
        tags: [],
        bom: [],
      };
    },
    visExport: async (...args) => {
      record(args);
      return args[0];
    },
  };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
  GlobalVariables.readOnlyReason = null;
  GlobalVariables.undoCommandStack = [];
  vi.restoreAllMocks();
});

/** Open a project in the editor, as App.jsx's loadProject does. */
async function openInEditor(json) {
  live = new Molecule({ owner: "tester", repoName: "Box" });
  GlobalVariables.topLevelMolecule = live;
  GlobalVariables.currentMolecule = live;
  GlobalVariables.resetIdCounter(json);
  live.loadedProjectKey = "tester/Box";
  await live.deserialize(structuredClone(json));
  GlobalVariables.lastSavedProject = {
    projectKey: "tester/Box",
    json: serializeProjectForChangeDetection(live),
  };
  await whenComputed(live, neverAborted);
  computed.length = 0;
}

function begin() {
  const session = new VersionSession("tester", "Box");
  session.begin();
  return session;
}

const find = (id, within = GlobalVariables.topLevelMolecule) =>
  within.nodesOnTheScreen.find((a) => a.uniqueID === id);

describe("the project open in the editor", () => {
  it("comes back as it was, without computing it again", async () => {
    await openInEditor(round(10));
    const { value } = live;
    const undo = { description: "a step" };
    GlobalVariables.undoCommandStack = [undo];
    const { idCounter } = GlobalVariables;

    const session = begin();
    expect(GlobalVariables.undoCommandStack).toEqual([]);
    const shown = await session.showVersion("old", get(round(4)), neverAborted);
    await whenComputed(shown, neverAborted);
    expect(GlobalVariables.topLevelMolecule).toBe(shown);
    expect(shown.value.geometry).toBe("circle-4");
    expect(live.status).toBe("ready"); // still switched on, with its result
    expect(live.value).toBe(value);

    computed.length = 0;
    expect(session.end()).toBe(live);
    expect(GlobalVariables.topLevelMolecule).toBe(live);
    expect(GlobalVariables.currentMolecule).toBe(live);
    expect(GlobalVariables.undoCommandStack).toEqual([undo]);
    expect(GlobalVariables.idCounter).toBe(idCounter);
    expect(live.value).toBe(value);
    expect(computed).toEqual([]);
    expect(shown.status).toBe("disabled");

    // It still follows changes
    find("c").inputs[0].setValue(12);
    await whenComputed(live, neverAborted);
    expect(live.value.geometry).toBe("circle-12");
  });

  it("is left alone if the history is closed twice", async () => {
    await openInEditor(round(10));
    const session = begin();
    session.end();
    expect(session.end()).toBeNull();
    expect(GlobalVariables.topLevelMolecule).toBe(live);
    expect(live.status).toBe("ready");
  });

  it("comes back after the history is ended and begun again", async () => {
    // The page's code reloading does this during development
    await openInEditor(round(10));
    const undo = { description: "a step" };
    GlobalVariables.undoCommandStack = [undo];
    const session = begin();
    await session.showVersion("old", get(round(4)), neverAborted);
    session.end();
    session.begin();
    expect(GlobalVariables.readOnlyReason).toBeTruthy();
    expect(GlobalVariables.undoCommandStack).toEqual([]);
    const shown = await session.showVersion("old", get(round(4)), neverAborted);
    expect(GlobalVariables.topLevelMolecule).toBe(shown);

    expect(session.end()).toBe(live);
    expect(GlobalVariables.topLevelMolecule).toBe(live);
    expect(GlobalVariables.readOnlyReason).toBeNull();
    expect(GlobalVariables.undoCommandStack).toEqual([undo]);
    expect(live.status).toBe("ready");
    expect(shown.status).toBe("disabled");
  });

  it("is shown and compared with the changes made in the open molecule", async () => {
    await openInEditor(
      project(
        [
          molecule(
            "part",
            "Part",
            [circle("c", 10)],
            [wire("c", "part-output")],
          ),
        ],
        [wire("part", "id-1-output")],
      ),
    );
    const part = find("part");
    part.doubleClick(
      GlobalVariables.widthToPixels(part.x),
      GlobalVariables.heightToPixels(part.y),
    );
    find("c", part).inputs[0].setValue(20);
    await whenComputed(live, neverAborted);
    expect(live.value.geometry).toBe("circle-10"); // not until Part is left

    const session = begin();
    expect(session.live.hasUnsavedChanges).toBe(true);
    expect(session.showLive()).toBe(live);
    expect((await session.liveOutput(neverAborted)).geometry).toBe("circle-20");
    const saved = JSON.parse(session.unsavedProject());
    expect(saved.filetypeVersion).toBe(1.1);
    expect(
      saved.allAtoms
        .find((a) => a.uniqueID === "part")
        .allAtoms.find((a) => a.uniqueID === "c").ioValues[0].ioValue,
    ).toBe(20);

    // Back where the user was
    expect(session.end()).toBe(part);
    expect(GlobalVariables.currentMolecule).toBe(part);
    expect(GlobalVariables.topLevelMolecule).toBe(live);
  });

  it("knows whether it has changes that aren't saved", async () => {
    await openInEditor(round(10));
    const { live: untouched } = new VersionSession("tester", "Box");
    expect(untouched.hasUnsavedChanges).toBe(false);
    find("c").inputs[0].setValue(11);
    const { live: changed } = new VersionSession("tester", "Box");
    expect(changed.hasUnsavedChanges).toBe(true);
  });

  it("isn't mistaken for another project, or for one still loading", async () => {
    await openInEditor(round(10));
    expect(new VersionSession("tester", "Other").live).toBeNull();
    GlobalVariables.projectIsLoading = true;
    expect(new VersionSession("tester", "Box").live).toBeNull();
    GlobalVariables.projectIsLoading = false;
    live.loadedProjectKey = undefined;
    live.topLevel = false; // the empty placeholder of a project that failed to load
    expect(new VersionSession("tester", "Box").live).toBeNull();
  });

  it("isn't mistaken for an earlier version left on screen", async () => {
    GlobalVariables.topLevelMolecule = null;
    GlobalVariables.currentAWSnode = null;
    const session = begin();
    const shown = await session.showVersion("old", get(round(4)), neverAborted);
    await whenComputed(shown, neverAborted);
    expect(shown.topLevel).toBe(true);
    // Going back to it would put an old version in place of the project
    expect(new VersionSession("tester", "Box").live).toBeNull();
    session.end();
  });

  it("finishes computing if it was still at it", async () => {
    await openInEditor(round(10));
    find("c").setProcessing();
    const session = begin();
    await session.showVersion("old", get(round(4)), neverAborted);
    expect(GlobalVariables.cad.cancelAll).not.toHaveBeenCalled();
    find("c", live).setReady(live.value ?? { geometry: "circle-10" });
    await session.showVersion("older", get(round(5)), neverAborted);
    expect(GlobalVariables.cad.cancelAll).toHaveBeenCalled();
  });

  it("is dropped after a revert", async () => {
    await openInEditor(round(10));
    const session = begin();
    session.showLive();
    session.discard();
    expect(live.status).toBe("disabled");
    expect(GlobalVariables.topLevelMolecule).toBeNull();
    expect(GlobalVariables.readOnlyReason).toBeNull();
    expect(session.end()).toBeNull();
  });
});

describe("an earlier version", () => {
  it("can be opened from a link, with no project in the editor", async () => {
    GlobalVariables.topLevelMolecule = null;
    GlobalVariables.currentAWSnode = null;
    const session = begin();
    expect(session.live).toBeNull();
    expect(GlobalVariables.currentAWSnode).toEqual({
      owner: "tester",
      repoName: "Box",
    });
    const shown = await session.showVersion("old", get(round(4)), neverAborted);
    expect((await whenComputed(shown, neverAborted)).value.geometry).toBe(
      "circle-4",
    );
    expect(session.end()).toBeNull();
    expect(GlobalVariables.topLevelMolecule).toBeNull();
    expect(GlobalVariables.currentAWSnode).toBeNull();
  });

  it("shares the open project's geometry, whatever ID it was saved with", async () => {
    await openInEditor(round(10));
    contexts.clear();
    const session = begin();
    const shown = await session.showVersion(
      "old",
      get(round(4, "id-77")),
      neverAborted,
    );
    await whenComputed(shown, neverAborted);
    expect(shown.value.geometry).toBe("circle-4");
    expect([...contexts]).toEqual(["id-1"]);
    await session.compare(shown.value, null, neverAborted);
    expect(GlobalVariables.cad.compareShapes.mock.calls[0][2]).toEqual({
      project: "id-1",
    });
  });

  it("isn't loaded again when it's still open", async () => {
    await openInEditor(round(10));
    const session = begin();
    const load = vi.fn(get(round(4)));
    const shown = await session.showVersion("old", load, neverAborted);
    expect((await session.outputOf("old", load, neverAborted)).geometry).toBe(
      "circle-4",
    );
    expect(await session.showVersion("old", load, neverAborted)).toBe(shown);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("doesn't prepare files nobody can download", async () => {
    const withExports = project(
      [
        molecule(
          "part",
          "Part",
          [circle("c", 10), atom("Export", "inner-export")],
          [wire("c", "part-output"), wire("c", "inner-export", "geometry")],
        ),
        circle("loose", 3),
        atom("Export", "export"),
      ],
      [wire("part", "id-1-output"), wire("part", "export", "geometry")],
    );
    await openInEditor(withExports);
    expect(find("export").status).not.toBe("disabled"); // the editor does

    const session = begin();
    const shown = await session.showVersion(
      "old",
      get(withExports),
      neverAborted,
    );
    await whenComputed(shown, neverAborted);
    const part = find("part", shown);
    expect(find("loose", shown).status).toBe("ready"); // as in the editor
    expect(find("export", shown).status).toBe("disabled");
    expect(find("inner-export", part).status).toBe("disabled");

    // Not even when the molecule with one in it is opened and left again
    part.doubleClick(
      GlobalVariables.widthToPixels(part.x),
      GlobalVariables.heightToPixels(part.y),
    );
    expect(GlobalVariables.currentMolecule).toBe(part);
    part.goToParentMolecule();
    await whenComputed(shown, neverAborted);
    expect(find("export", shown).status).toBe("disabled");
    expect(find("inner-export", part).status).toBe("disabled");
    expect(computed.filter((id) => /export/.test(id))).toEqual([]);
  });

  it("computes only what its output uses when it's being compared", async () => {
    await openInEditor(round(10));
    const session = begin();
    const output = await session.outputOf(
      "old",
      get(
        project(
          [circle("c", 4), circle("loose", 3)],
          [wire("c", "id-1-output")],
        ),
      ),
      neverAborted,
    );
    expect(output.geometry).toBe("circle-4");
    expect(computed).toEqual(["c"]);
  });

  it("can leave the project open in the editor out, as the pull request view does", async () => {
    await openInEditor(round(10));
    const session = new VersionSession("tester", "Box", { openProject: false });
    expect(session.live).toBeNull();
    const output = await session.outputOf("base", get(round(4)), neverAborted);
    expect(output.geometry).toBe("circle-4");
    expect(GlobalVariables.topLevelMolecule).not.toBe(live);
  });

  it("has no output when nothing is connected to it", async () => {
    const session = begin();
    const empty = project([circle("c", 4)]);
    expect(await session.outputOf("old", get(empty), neverAborted)).toBeNull();
    const shown = await session.showVersion("old", get(empty), neverAborted);
    expect(await whenComputed(shown, neverAborted)).toEqual({
      value: null,
      failure: null,
      stuck: null,
    });
  });

  it("says what it's waiting for when it can't finish", async () => {
    // An Import atom with no file never has a result
    const waits = project(
      [
        molecule(
          "part",
          "Part",
          [atom("Import", "file"), circle("c", 4)],
          [wire("file", "part-output")],
        ),
      ],
      [wire("part", "id-1-output")],
    );
    const session = begin();
    const shown = await session.showVersion("old", get(waits), neverAborted);
    expect(await whenComputed(shown, neverAborted)).toEqual({
      value: null,
      failure: null,
      stuck: "Part / Import is still waiting for something it needs.",
    });
    // Compared as if it were empty, all of the other version would look new
    await expect(
      session.outputOf("older", get(waits), neverAborted),
    ).rejects.toThrow("Part / Import is still waiting");
  });

  it("says which atom failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const session = begin();
    await expect(
      session.outputOf("old", get(round(-1)), neverAborted),
    ).rejects.toThrow(/^Circle: .*can't be that small/);
    const shown = await session.showVersion(
      "old",
      get(round(-1)),
      neverAborted,
    );
    const { value, failure } = await whenComputed(shown, neverAborted);
    expect(value).toBeNull();
    expect(failure).toMatch(/can't be that small/);
  });

  it("is dropped when another is chosen while it loads", async () => {
    await openInEditor(round(10));
    const session = begin();
    const choice = new AbortController();
    let arrive;
    const loading = session.showVersion(
      "slow",
      () => new Promise((resolve) => (arrive = resolve)),
      choice.signal,
    );
    choice.abort();
    const shown = await session.showVersion("old", get(round(4)), neverAborted);
    arrive(round(5));
    await expect(loading).rejects.toThrow();
    expect(GlobalVariables.topLevelMolecule).toBe(shown);
  });
});

describe("while the history is open", () => {
  const center = (a) => [
    GlobalVariables.widthToPixels(a.x),
    GlobalVariables.heightToPixels(a.y),
  ];

  it("atoms can be selected, but not moved or wired", async () => {
    await openInEditor(round(10));
    const drag = () => {
      const c = find("c");
      c.x = c.y = 0.5;
      c.clickDown(...center(c), false);
      c.mouseMove(10, 10);
      c.clickUp(10, 10);
      return [c.selected, c.x !== 0.5];
    };
    const pullWire = () => {
      const { output } = find("c");
      vi.spyOn(output, "isCloseEnoughToTarget").mockReturnValue(true);
      const before = output.connectors.length;
      output.clickDown(0, 0, false);
      return output.connectors.length - before;
    };

    const session = begin();
    session.showLive();
    expect(drag()).toEqual([true, false]);
    expect(pullWire()).toBe(0);
    session.end();
    expect(drag()).toEqual([true, true]);
    expect(pullWire()).toBe(1);
  });

  it("an AI agent can look at the project but not change it", async () => {
    await openInEditor(round(10));
    const session = begin();
    session.showLive();
    const EDIT = { mode: "edit" };
    for (const [tool, args] of [
      ["set_param", { atom: "c", param: "diameter", value: 5 }],
      ["undo", {}],
      ["save_project", {}],
    ]) {
      await expect(runTool(tool, args, EDIT)).rejects.toThrow(
        /Nothing was changed.*version history is open/,
      );
    }
    expect(find("c").inputs[0].value).toBe(10);
    expect((await runTool("get_project", {}, EDIT)).read_only).toMatch(
      /version history is open/,
    );
    session.end();
    await runTool(
      "set_param",
      { atom: "c", param: "diameter", value: 5 },
      EDIT,
    );
    expect(find("c").inputs[0].value).toBe(5);
    expect(await runTool("get_project", {}, EDIT)).not.toHaveProperty(
      "read_only",
    );
  });
});
