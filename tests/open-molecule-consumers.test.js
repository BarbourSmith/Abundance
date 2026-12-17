/**
 * The molecule open in the editor keeps what changes inside it from the atoms
 * that use it until the editor leaves it, so a recompute up there doesn't
 * hold up work inside. An agent's edits don't move the editor, though: an edit
 * deep inside the open molecule left the atoms using it with their old results,
 * all "ready", and wait_for_settle reported the project settled. Exports of
 * those atoms used the old geometry.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/open-molecule-consumers.test.js
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { runTool } from "../src/agent/runtime.js";

const READ = { mode: "read" };
const EDIT = { mode: "edit" };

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
const molecule = (id, name, allAtoms, allConnectors, values = {}) =>
  atom("Molecule", id, {
    name,
    allAtoms: [atom("Output", `${id}-output`, { x: 0.9 }), ...allAtoms],
    allConnectors,
    ...values,
  });
const fusion = (id, inputs) =>
  atom("Fusion", id, { ioValues: inputs.map((name) => ({ name })) });

/**
 * Project > Outer > Inner. Inner fuses a circle with a rectangle, and with
 * the rectangle moved. At the top, two Extract Tags use Outer's output.
 */
const PROJECT = molecule(
  "project",
  "Project",
  [
    molecule(
      "outer",
      "Outer",
      [
        molecule(
          "inner",
          "Inner",
          [
            atom("Circle", "base", {
              ioValues: [{ name: "diameter", ioValue: 1 }],
            }),
            atom("Rectangle", "slice"),
            fusion("fusion", ["Shape1", "Shape2"]),
            atom("Move", "shift"),
            fusion("join", ["Shape1", "Shape2"]),
          ],
          [
            wire("base", "fusion", "Shape1"),
            wire("slice", "fusion", "Shape2"),
            wire("slice", "shift", "geometry"),
            wire("fusion", "join", "Shape1"),
            wire("shift", "join", "Shape2"),
            wire("join", "inner-output"),
          ],
        ),
      ],
      [wire("inner", "outer-output")],
    ),
    atom("ExtractTag", "extract-a", { includeUntagged: true }),
    atom("ExtractTag", "extract-b", { includeUntagged: true }),
    fusion("top-join", ["Shape1", "Shape2"]),
  ],
  [
    wire("outer", "extract-a", "geometry"),
    wire("outer", "extract-b", "geometry"),
    wire("extract-a", "top-join", "Shape1"),
    wire("extract-b", "top-join", "Shape2"),
    wire("top-join", "project-output"),
  ],
  { topLevel: true, unitsKey: "MM" },
);

const INNER = "Project/Outer/Inner";

/**
 * The shape of the batch that went wrong: cut the rectangle with a circle,
 * wire the cut into both atoms that used the rectangle, group it into a
 * molecule, and size the circle from a new input of that molecule.
 */
const NARROW_THE_SLICE = [
  {
    tool: "add_atom",
    arguments: {
      type: "Circle",
      molecule: INNER,
      ref: "cut",
      params: { diameter: 56 },
    },
  },
  {
    tool: "add_atom",
    arguments: {
      type: "Intersection",
      molecule: INNER,
      ref: "inter",
      inputs: { geometry1: "slice", geometry2: "cut" },
    },
  },
  {
    tool: "connect",
    arguments: { from: "inter", to: "fusion", input: "Shape2" },
  },
  {
    tool: "connect",
    arguments: { from: "inter", to: "shift", input: "geometry" },
  },
  {
    tool: "group_atoms",
    arguments: { atoms: ["slice", "cut", "inter"], name: "Arc Outline" },
  },
  {
    tool: "add_atom",
    arguments: {
      type: "Input",
      molecule: `${INNER}/Arc Outline`,
      name: "Riser_ID",
    },
  },
  {
    tool: "set_param",
    arguments: { atom: `${INNER}/Arc Outline`, param: "Riser_ID", value: 50 },
  },
  {
    tool: "set_param",
    arguments: {
      atom: `${INNER}/Arc Outline/Circle`,
      param: "diameter",
      value: "Riser_ID + 6",
    },
  },
];

let realCad;
let top;
/** CAD answers wait for this while it's set */
let held = null;
/** Atoms the CAD stub computed, by ID */
let computed;

const shape = (geometry) => ({
  geometry,
  geometryType: "replicad.Shape3D",
  plane: null,
  color: "#5A5A5A",
  tags: [],
  bom: [],
});
const text = (value) => value?.geometry ?? String(value);

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.resetView = () => {};
  GlobalVariables.undoCommandStack = [];
  GlobalVariables.undoCaptureStack = null;
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  held = null;
  computed = [];
  // Like the CAD worker, answers come back later; the last argument says
  // which atom asked
  const cad =
    (make) =>
    async (...args) => {
      computed.push(args.at(-1)?.__cadTaskMeta?.atomId);
      await held;
      await new Promise((resolve) => setTimeout(resolve, 1));
      return shape(make(...args));
    };
  GlobalVariables.cad = {
    circle: cad((d) => `circle(${d})`),
    rectangle: cad((x, y) => `rect(${x},${y})`),
    move: cad((s) => `move(${text(s)})`),
    intersect: cad((a, b) => `intersect(${text(a)},${text(b)})`),
    fusion: cad((list) => `fuse(${list.map(text).join(",")})`),
  };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
  vi.restoreAllMocks();
});

const settle = () => runTool("wait_for_settle", { timeout_ms: 10000 }, READ);

async function open() {
  top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize(structuredClone(PROJECT));
  await settle();
}

function search(id, mol) {
  for (const a of mol.nodesOnTheScreen) {
    if (a.uniqueID === id) return a;
    const inner = a.nodesOnTheScreen && search(id, a);
    if (inner) return inner;
  }
  return null;
}

const find = (id) => search(id, top);

/** Open a molecule in the editor, as double-clicking it does. */
function enter(id) {
  const mol = find(id);
  mol.doubleClick(
    GlobalVariables.widthToPixels(mol.x),
    GlobalVariables.heightToPixels(mol.y),
  );
  expect(GlobalVariables.currentMolecule).toBe(mol);
}

/** Wait until no CAD answer is due and no atom is computing (no agent call). */
async function quiet() {
  await vi.waitFor(() => {
    const busy = [];
    const walk = (mol) =>
      mol.nodesOnTheScreen.forEach((a) => {
        if (a.status === "processing") busy.push(a.uniqueID);
        if (a.nodesOnTheScreen) walk(a);
      });
    walk(top);
    expect(busy).toEqual([]);
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/** The Extract Tags pass Outer's output through unchanged. */
function expectUsersOfOuterCurrent() {
  const outer = find("outer").value;
  expect(find("extract-a").value).toBe(outer);
  expect(find("extract-b").value).toBe(outer);
  expect(find("extract-a").status).toBe("ready");
  expect(find("extract-b").status).toBe("ready");
  expect(text(top.value)).toBe(`fuse(${text(outer)},${text(outer)})`);
}

describe("an agent's edit inside the molecule open in the editor", () => {
  for (const openMolecule of ["outer", "inner"]) {
    it(`reaches the atoms using ${openMolecule === "outer" ? "it" : "the molecule around it"}, and wait_for_settle waits for them`, async () => {
      await open();
      enter("outer");
      if (openMolecule === "inner") enter("inner");
      await quiet();
      const before = find("outer").value;

      const edit = await runTool(
        "apply_edits",
        {
          description: "Narrow the slice",
          edits: structuredClone(NARROW_THE_SLICE),
        },
        EDIT,
      );
      expect(edit.applied).toBe(NARROW_THE_SLICE.length);
      const settled = await settle();

      expect(settled.settled).toBe(true);
      expect(find("outer").value).not.toBe(before);
      expect(text(find("outer").value)).toContain(
        "intersect(rect(10,10),circle(56))",
      );
      expectUsersOfOuterCurrent();
      // The editor stays where it was
      expect(GlobalVariables.currentMolecule).toBe(find(openMolecule));
    });
  }

  it("doesn't leave the atoms using it reporting their old result as ready", async () => {
    await open();
    enter("outer");
    await quiet();

    held = new Promise(() => {}); // CAD answers don't come back yet
    await runTool(
      "set_param",
      { atom: "base", param: "diameter", value: 2 },
      EDIT,
    );
    const consumer = await runTool("get_atom", { atom: "extract-a" }, READ);
    expect(consumer.status).not.toBe("ready");
  });

  it("tells the atoms using it that it has no result any more", async () => {
    await open();
    enter("outer");
    await quiet();

    await runTool(
      "disconnect",
      { atom: "outer-output", input: "number or geometry" },
      EDIT,
    );
    expect(find("outer").status).toBe("waiting");
    for (const atom of ["extract-a", "extract-b"]) {
      const consumer = await runTool("get_atom", { atom }, READ);
      expect(consumer.status).toBe("waiting");
    }
  });
});

describe("the user working inside a molecule", () => {
  it("passes what changed inside on when the editor leaves it, once", async () => {
    await open();
    enter("outer");
    await quiet();
    const before = find("outer").value;

    // Atoms not shown wait until the user leaves
    find("base").inputs[0].setValue(3);
    await quiet();
    expect(find("outer").value).not.toBe(before);
    expect(find("extract-a").value).toBe(before);

    computed = [];
    find("outer").goToParentMolecule();
    await quiet();
    expectUsersOfOuterCurrent();
    expect(computed).toEqual(["top-join"]);

    // Nothing changed this time: nothing recomputes
    computed = [];
    enter("outer");
    find("outer").goToParentMolecule();
    await quiet();
    expect(computed).toEqual([]);
  });

  it("tells the atoms using it, when the editor leaves, that it has no result any more", async () => {
    await open();
    enter("outer");
    await quiet();

    const output = find("outer-output").inputs[0];
    output.deleteConnector(output.connectors[0]);
    await quiet();
    expect(find("outer").status).toBe("waiting");
    expect(find("extract-a").status).toBe("ready"); // not shown yet

    find("outer").goToParentMolecule();
    await quiet();
    expect(find("extract-a").status).toBe("waiting");
    expect(find("extract-b").status).toBe("waiting");
  });

  it("doesn't recompute the atoms using it again after an agent passed the change on", async () => {
    await open();
    enter("outer");
    await quiet();

    find("base").inputs[0].setValue(4);
    await settle(); // an agent waits, passing the change on
    expectUsersOfOuterCurrent();

    computed = [];
    find("outer").goToParentMolecule();
    await quiet();
    expect(computed).toEqual([]);
    expectUsersOfOuterCurrent();
  });
});
