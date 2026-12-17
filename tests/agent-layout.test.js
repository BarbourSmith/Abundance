/**
 * Where the AI agent bridge puts the atoms it adds (src/agent/runtime.js with
 * src/js/arrangeAtoms.js), and the editor's Arrange Atoms command. Equation
 * and Constant atoms compute without the CAD worker, so these run quickly in
 * the headless browser.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/agent-layout.test.js
 */
import { beforeEach, describe, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { resolveAtom, runTool } from "../src/agent/runtime.js";
import {
  arrangeOpenMolecule,
  layoutView,
  moleculeGraph,
} from "../src/js/arrangeAtoms.js";
import { layoutQuality } from "../src/js/atomLayout.js";

const EDIT = { mode: "edit" };
let top;

beforeEach(async () => {
  // The flow canvas on a 1500 x 900 window
  const canvas = document.createElement("canvas");
  canvas.width = 1500;
  canvas.height = 405;
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.undoCommandStack = [];
  GlobalVariables.undoCaptureStack = null;
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Proj" };
  top = new Molecule({
    x: 0.5,
    y: 0.5,
    parent: null,
    uniqueID: GlobalVariables.generateUniqueID(),
    topLevel: true,
  });
  top.name = "Proj";
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  // Where a project's Output goes, as when one loads
  await top.placeAtom(
    {
      parent: top,
      parentMolecule: top,
      x: 0.98,
      y: 0.5,
      name: "Output",
      atomType: "Output",
      uniqueID: GlobalVariables.generateUniqueID(),
    },
    false,
  );
});

const quality = (mol) =>
  layoutQuality(
    moleculeGraph(mol, () => false),
    layoutView(),
  );
const position = (ref) => {
  const atom = resolveAtom(ref);
  return { x: atom.x, y: atom.y };
};
const equation = (equation, extra = {}) => ({
  tool: "add_atom",
  arguments: {
    type: "Equation",
    params: { "Current Equation": equation },
    ...extra,
  },
});
const connect = (from, to, input = "x") => ({
  tool: "connect",
  arguments: { from, to, input },
});

/**
 * A chain the user laid out by hand: Width → Double → Plus One → Output, with
 * the given x positions. Atoms placed at a given x and y stay where they are.
 */
async function handMadeChain(xs = [0.2, 0.45, 0.7]) {
  const { results } = await runTool(
    "apply_edits",
    {
      description: "hand-made chain",
      edits: [
        {
          tool: "add_atom",
          arguments: { type: "Constant", name: "Width", x: xs[0], y: 0.5 },
        },
        equation("x * 2", { ref: "double", x: xs[1], y: 0.5 }),
        equation("x + 1", { ref: "plusOne", x: xs[2], y: 0.5 }),
        connect("Width", "double"),
        connect("double", "plusOne"),
        connect("plusOne", top.getOutputAtom().uniqueID, "number or geometry"),
      ],
    },
    EDIT,
  );
  GlobalVariables.undoCommandStack = [];
  return {
    width: results[0].result.id,
    double: results[1].result.id,
    plusOne: results[2].result.id,
  };
}

describe("atoms the agent adds", () => {
  it("lays out a molecule the agent builds, left to right", async () => {
    const { results } = await runTool(
      "apply_edits",
      {
        description: "build a part",
        edits: [
          {
            tool: "add_atom",
            arguments: { type: "Molecule", name: "Part", ref: "part" },
          },
          {
            tool: "add_atom",
            arguments: { type: "Input", name: "Size", molecule: "part" },
          },
          equation("x * 2", { molecule: "part", ref: "a" }),
          equation("x + 1", { molecule: "part", ref: "b" }),
          equation("x * x", { molecule: "part", ref: "c" }),
          connect("c", "b"),
          connect("b", "a"),
          connect("part/Size", "c"),
          connect("a", "part/Output", "number or geometry"),
        ],
      },
      EDIT,
    );
    const part = resolveAtom(results[0].result.id);
    const [a, b, c] = [2, 3, 4].map((i) => resolveAtom(results[i].result.id));
    expect(c.x).toBeLessThan(b.x);
    expect(b.x).toBeLessThan(a.x);
    expect(quality(part)).toEqual({
      backward: 0,
      crossings: 0,
      hidden: 0,
      overlaps: 0,
    });
    // Moving atoms is part of the edit's one undo step
    expect(GlobalVariables.undoCommandStack).toHaveLength(1);
  });

  it("puts an atom inserted into the user's chain between its ends, leaving theirs be", async () => {
    const user = await handMadeChain();
    const before = Object.values(user).map(position);
    const { results } = await runTool(
      "apply_edits",
      {
        description: "triple it too",
        edits: [
          equation("x * 3", { ref: "triple", inputs: { x: user.double } }),
          connect("triple", user.plusOne),
        ],
      },
      EDIT,
    );
    expect(Object.values(user).map(position)).toEqual(before);
    const triple = resolveAtom(results[0].result.id);
    expect(triple.x).toBeGreaterThan(0.45);
    expect(triple.x).toBeLessThan(0.7);
    expect(quality(top)).toMatchObject({ backward: 0, overlaps: 0 });
  });

  it("moves the user's atoms right to make room, and undo puts them back", async () => {
    const user = await handMadeChain([0.2, 0.45, 0.5]);
    await runTool(
      "apply_edits",
      {
        description: "triple it too",
        edits: [
          equation("x * 3", { ref: "triple", inputs: { x: user.double } }),
          connect("triple", user.plusOne),
        ],
      },
      EDIT,
    );
    expect(position(user.width)).toEqual({ x: 0.2, y: 0.5 });
    expect(position(user.double)).toEqual({ x: 0.45, y: 0.5 });
    expect(position(user.plusOne).x).toBeGreaterThan(0.5);
    expect(quality(top)).toMatchObject({ backward: 0, overlaps: 0 });

    await runTool("undo", {}, EDIT);
    expect(position(user.plusOne)).toEqual({ x: 0.5, y: 0.5 });
  });

  it("places an atom again when a later edit wires it", async () => {
    const user = await handMadeChain();
    const { id } = await runTool("add_atom", { type: "Equation" }, EDIT);
    await runTool(
      "set_param",
      { atom: id, param: "Current Equation", value: "x * 3" },
      EDIT,
    );
    await runTool("connect", { from: user.double, to: id, input: "x" }, EDIT);
    await runTool("connect", { from: id, to: user.plusOne, input: "x" }, EDIT);
    expect(resolveAtom(id).x).toBeGreaterThan(0.45);
    expect(resolveAtom(id).x).toBeLessThan(0.7);
    expect(quality(top)).toMatchObject({ backward: 0, overlaps: 0 });
  });

  it("leaves an atom the user dragged where they put it", async () => {
    const user = await handMadeChain();
    const { id } = await runTool(
      "add_atom",
      {
        type: "Equation",
        params: { "Current Equation": "x * 3" },
        inputs: { x: user.double },
      },
      EDIT,
    );
    // Drag it, as the editor does
    const atom = resolveAtom(id);
    atom.isMoving = true;
    atom.mouseMove(0.9 * 1500, 0.15 * 405);
    atom.isMoving = false;
    const dragged = position(id);
    await runTool("connect", { from: id, to: user.plusOne, input: "x" }, EDIT);
    expect(position(id)).toEqual(dragged);
  });

  it("puts an atom where it was told to", async () => {
    await handMadeChain();
    const { id } = await runTool(
      "add_atom",
      { type: "Constant", name: "Gap", x: 0.3, y: 0.8 },
      EDIT,
    );
    await runTool("add_atom", { type: "Constant", name: "Depth" }, EDIT);
    expect(position(id)).toEqual({ x: 0.3, y: 0.8 });
  });

  it("lays out the atoms group_atoms moves into a new molecule", async () => {
    const user = await handMadeChain([0.7, 0.2, 0.45]);
    const { molecule, output_from } = await runTool(
      "group_atoms",
      { atoms: [user.double, user.plusOne], name: "Math" },
      EDIT,
    );
    const inside = resolveAtom(molecule.id);
    const atoms = inside.nodesOnTheScreen.filter(
      (a) => a.atomType !== "Output",
    );
    expect(atoms).toHaveLength(2);
    expect(quality(inside)).toEqual({
      backward: 0,
      crossings: 0,
      hidden: 0,
      overlaps: 0,
    });
    expect(resolveAtom(output_from.id).x).toBeGreaterThan(
      atoms.find((a) => a !== resolveAtom(output_from.id)).x,
    );
  });
});

describe("arranging a whole molecule", () => {
  it("arrange_atoms lays out the user's atoms too, as one undo step", async () => {
    // Wires running right to left
    const user = await handMadeChain([0.7, 0.45, 0.2]);
    const before = Object.values(user).map(position);
    const result = await runTool("arrange_atoms", {}, EDIT);
    expect(result.moved).toBe(3);
    expect(result.before.wires_right_to_left).toBe(2);
    expect(result.after).toEqual({
      wires_right_to_left: 0,
      wires_crossing: 0,
      wires_behind_atoms: 0,
      atoms_overlapping: 0,
    });
    expect(GlobalVariables.undoCommandStack).toHaveLength(1);
    expect(GlobalVariables.undoCommandStack[0].description).toBe(
      "AI: arrange atoms in the open molecule",
    );
    await runTool("undo", {}, EDIT);
    expect(Object.values(user).map(position)).toEqual(before);
  });

  it("the editor's Arrange Atoms arranges the molecule on screen", async () => {
    const user = await handMadeChain([0.7, 0.45, 0.2]);
    expect(arrangeOpenMolecule()).toBe(3);
    expect(quality(top).backward).toBe(0);
    expect(GlobalVariables.undoCommandStack).toHaveLength(1);
    expect(GlobalVariables.undoCommandStack[0].description).toBe(
      "Arrange atoms",
    );
    await top.undo();
    expect(position(user.width)).toEqual({ x: 0.7, y: 0.5 });
  });

  it("the editor's Arrange Atoms moves only the selected atoms when several are", async () => {
    const user = await handMadeChain([0.7, 0.45, 0.2]);
    resolveAtom(user.double).selected = true;
    resolveAtom(user.plusOne).selected = true;
    arrangeOpenMolecule();
    expect(position(user.width)).toEqual({ x: 0.7, y: 0.5 });
    expect(position(user.plusOne)).not.toEqual({ x: 0.2, y: 0.5 });
  });
});
