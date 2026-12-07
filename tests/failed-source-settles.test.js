/**
 * When an atom fails, everything after it has to settle on an error too, so the
 * project finishes loading and shows what failed. Some molecule inputs treated
 * a failed source as one still on its way: those taking picked edges, faces, or
 * parts, and those used by name in an equation. Their molecule then waited
 * forever, and the project looked like it was still loading.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/failed-source-settles.test.js
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";

const solid = {
  geometry: "stub-leaf",
  geometryType: "replicad.Shape3D",
  plane: null,
  color: "#5A5A5A",
  tags: [],
  bom: [],
};

const output = (uniqueID) => ({ atomType: "Output", uniqueID, x: 0.9, y: 0.5 });
const wire = (ap1ID, ap2ID, ap2Name = "number or geometry") => ({
  ap1ID,
  ap2ID,
  ap2Name,
});
const code = (uniqueID, compiledCode, signature) => ({
  atomType: "Code",
  uniqueID,
  x: 0.5,
  y: 0.5,
  interpreterVersion: 1,
  code: `function run(${signature}) { return 1 }`,
  compiledCode,
});

/**
 * Project > Side: a Code atom that fails -> Part -> Side's output. Part takes
 * the failed value through an input of `type`, and `inside` uses it.
 */
function project({ type, inside, sideType = "Molecule" }) {
  return {
    atomType: "Molecule",
    uniqueID: "project",
    name: "Project",
    topLevel: true,
    unitsKey: "MM",
    allAtoms: [
      output("project-output"),
      {
        atomType: sideType,
        uniqueID: "side",
        name: "Side",
        x: 0.5,
        y: 0.5,
        unitsKey: "MM",
        parentRepo: { owner: "tester", repoName: "Side" },
        allAtoms: [
          output("side-output"),
          code("source", "SOURCE", ""),
          {
            atomType: "Molecule",
            uniqueID: "part",
            name: "Part",
            x: 0.7,
            y: 0.5,
            allAtoms: [
              output("part-output"),
              ...(inside.beforeInput ?? []),
              { atomType: "Input", uniqueID: "in", name: "T", type },
              ...inside.atoms,
            ],
            allConnectors: [
              ...inside.wires,
              wire(inside.atoms.at(-1).uniqueID, "part-output"),
            ],
          },
        ],
        allConnectors: [
          wire("source", "part", "T"),
          wire("part", "side-output"),
        ],
      },
    ],
    allConnectors: [wire("side", "project-output")],
  };
}

const circle = (extra) => ({
  atomType: "Circle",
  uniqueID: "last",
  x: 0.6,
  y: 0.5,
  ...extra,
});

/** A Code atom that takes the shape from Part's input. */
const passOn = {
  atoms: [code("last", "PASS_ON", "shape: Assembly")],
  wires: [wire("in", "last", "shape")],
};

/** A parameter that uses Part's input in an equation. */
const parameterEquation = {
  atoms: [
    circle({
      ioValues: [{ name: "diameter", ioValue: 10, currentEquation: "T*2" }],
    }),
  ],
  wires: [],
};

const equation = {
  atomType: "Equation",
  uniqueID: "equation",
  x: 0.3,
  y: 0.5,
  currentEquation: "T*2",
};

/** An Equation atom that uses Part's input by name. */
const equationAtom = {
  atoms: [equation, circle()],
  wires: [wire("equation", "last", "diameter")],
};

/** The same, with the Equation atom saved before the input it uses. */
const equationBeforeInput = {
  beforeInput: [equation],
  atoms: [circle()],
  wires: equationAtom.wires,
};

/** A molecule inside Part whose own input uses Part's input by name. */
const moleculeInput = {
  atoms: [
    {
      atomType: "Molecule",
      uniqueID: "last",
      name: "Inside",
      x: 0.6,
      y: 0.5,
      ioValues: [{ name: "T", ioValue: 10, currentEquation: "T" }],
      allAtoms: [
        output("inside-output"),
        { atomType: "Input", uniqueID: "inside-in", name: "T", type: "number" },
        { ...parameterEquation.atoms[0], uniqueID: "circle" },
      ],
      allConnectors: [wire("circle", "inside-output")],
    },
  ],
  wires: [],
};

let realCad;
/** What the Code atom before Part returns; it fails while this is null. */
let sourceValue;
/** What it waits for before it returns or fails. */
let computing;
let top;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  sourceValue = null;
  computing = null;
  GlobalVariables.cad = {
    code: async (compiled, args) => {
      if (compiled !== "SOURCE") return args.shape;
      await computing;
      if (sourceValue === null) throw new Error("no fillet possible");
      return sourceValue;
    },
    circle: async () => solid,
  };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
});

/** Open a project as the app does. */
async function open(json) {
  top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize(json);
}

function find(id, molecule = top) {
  for (const atom of molecule.nodesOnTheScreen) {
    if (atom.uniqueID === id) return atom;
    const inner = atom.nodesOnTheScreen && find(id, atom);
    if (inner) return inner;
  }
  return null;
}

/** The status of the atom that failed, what it feeds, and the molecules around them. */
const statuses = () => ({
  source: find("source").status,
  part: find("part").status,
  side: find("side").status,
  project: top.status,
});

const settledOnTheError = {
  source: "error",
  part: "upstream_error",
  side: "error",
  project: "error",
};

describe("a project with an atom that fails", () => {
  for (const [taker, type, inside, value] of [
    ["a geometry input", "geometry", passOn, solid],
    ["an edge-select input", "edgeselect", passOn, solid],
    ["a face-select input", "faceselect", passOn, solid],
    ["a part-select input", "partselect", passOn, solid],
    ["an equation in a parameter", "number", parameterEquation, 5],
    ["an Equation atom", "number", equationAtom, 5],
    ["an older Equation atom", "number", equationBeforeInput, 5],
    ["a molecule's input", "number", moleculeInput, 5],
  ]) {
    it(`finishes loading when ${taker} uses the failed value`, async () => {
      await open(project({ type, inside }));
      await vi.waitFor(() => expect(statuses()).toEqual(settledOnTheError));
      expect(find("source").alert.message).toContain("no fillet possible");
      // The input didn't fail, its source did
      expect(find("in").status).toBe("upstream_error");

      // Fixing the atom that failed is enough to recover
      sourceValue = value;
      find("source").onUpstreamChange();
      await vi.waitFor(() => expect(top.status).toBe("ready"));
    });
  }

  it("isn't in error when the failed value isn't needed", async () => {
    // Part's output is a circle of a fixed size
    await open(
      project({ type: "number", inside: { atoms: [circle()], wires: [] } }),
    );
    await vi.waitFor(() => expect(top.status).toBe("ready"));
    // Nothing needs the failing atom, so it isn't even computed until its
    // molecule is opened (see src/js/demand.js)
    expect(find("source").status).toBe("disabled");
  });

  it("shows no error while the failed atom is computing again", async () => {
    const inside = {
      atoms: [equation, ...parameterEquation.atoms],
      wires: [],
    };
    inside.atoms[1] = { ...inside.atoms[1], uniqueID: "circle" };
    inside.atoms.push(code("last", "PASS_ON", "shape: Assembly, n: number"));
    inside.wires.push(
      wire("circle", "last", "shape"),
      wire("equation", "last", "n"),
    );
    await open(project({ type: "number", inside }));
    await vi.waitFor(() => expect(statuses()).toEqual(settledOnTheError));

    let finish;
    computing = new Promise((resolve) => (finish = resolve));
    sourceValue = 5;
    find("source").onUpstreamChange();
    expect(Object.values(statuses()).join()).not.toContain("error");
    finish();
    await vi.waitFor(() => expect(top.status).toBe("ready"));
  });

  it("is in error after going into a molecule, where it failed, and back up", async () => {
    sourceValue = solid;
    await open(project({ type: "geometry", inside: passOn }));
    await vi.waitFor(() => expect(top.status).toBe("ready"));

    const side = find("side");
    side.doubleClick(
      GlobalVariables.widthToPixels(side.x),
      GlobalVariables.heightToPixels(side.y),
    );
    expect(GlobalVariables.currentMolecule).toBe(side);
    sourceValue = null;
    find("source").onUpstreamChange();
    await vi.waitFor(() => expect(side.status).toBe("error"));
    side.goToParentMolecule();
    expect(statuses()).toEqual(settledOnTheError);
  });

  it("names the failed atom on a library molecule, which can't be opened to look", async () => {
    await open(
      project({
        type: "edgeselect",
        inside: passOn,
        sideType: "GitHubMolecule",
      }),
    );
    await vi.waitFor(() => expect(statuses()).toEqual(settledOnTheError));
    expect(find("side").alert.message).toContain("no fillet possible");
  });
});

it("finishes loading when an Equation atom was saved before the input it uses", async () => {
  // Nothing fails here, but the input's value arrives after the project opens
  sourceValue = 5;
  await open(project({ type: "number", inside: equationBeforeInput }));
  await vi.waitFor(() => expect(top.status).toBe("ready"));
});
