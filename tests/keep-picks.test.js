/**
 * The edges, faces, and parts picked on a molecule's inputs stay picked when the
 * molecule is reloaded from GitHub, copied, or moved, and when the project is
 * opened again. They used to be dropped or replaced without a word: a fillet
 * just stopped rounding its edges. Picks still go when the user wires in another
 * shape, and follow the shape when a molecule before this one picks by a rule
 * (select.*).
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/keep-picks.test.js
 */
import { createElement } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { serializeProjectForChangeDetection } from "../src/js/projectSaveBaseline.js";
import FlowCanvas from "../src/components/main-routes/flowCanvas.jsx";
import { RenderingProvider } from "../src/contexts/index.js";
import { runTool } from "../src/agent/runtime.js";

const solid = (selection) => ({
  geometry: "stub-leaf",
  geometryType: "replicad.Shape3D",
  plane: null,
  color: "#5A5A5A",
  tags: [],
  bom: [],
  ...(selection ? { selection } : {}),
});

const FIELDS = {
  edgeselect: "selectedEdgeData",
  faceselect: "selectedFaceData",
  partselect: "selectedLeafIndexes",
};
const INPUTS = {
  edges: "edgeselect",
  faces: "faceselect",
  parts: "partselect",
};
const PICKED = { edges: { 0: [4, 5] }, faces: { 0: [1] }, parts: [0] };

const output = (uniqueID) => ({ atomType: "Output", uniqueID, x: 0.9, y: 0.5 });
const wire = (ap1ID, ap2ID, ap2Name = "number or geometry") => ({
  ap1ID,
  ap2ID,
  ap2Name,
});
const code = (uniqueID, compiledCode, inputs = []) => ({
  atomType: "Code",
  uniqueID,
  x: 0.5,
  y: 0.5,
  interpreterVersion: 1,
  code: `function run(${inputs.map((name) => `${name}: Assembly`).join(", ")}) { return 1 }`,
  compiledCode,
});

/** What a molecule taking picked edges, faces, and parts is made of. */
function contents(id, inputs = INPUTS, picks = {}) {
  const names = Object.keys(inputs);
  return {
    name: "Mark",
    x: 0.5,
    y: 0.5,
    unitsKey: "MM",
    allAtoms: [
      output(`${id}-output`),
      code(`${id}-code`, "MARK", names),
      ...names.map((name) => ({
        atomType: "Input",
        uniqueID: `${id}-${name}`,
        name,
        type: inputs[name],
        ...(picks[name] ? { [FIELDS[inputs[name]]]: picks[name] } : {}),
      })),
    ],
    allConnectors: [
      ...names.map((name) => wire(`${id}-${name}`, `${id}-code`, name)),
      wire(`${id}-code`, `${id}-output`),
    ],
  };
}

/** A copy of that molecule in a project, with picks made on its inputs. */
const copy = (id, picks) => ({
  ...contents(id, INPUTS, picks),
  atomType: "GitHubMolecule",
  uniqueID: id,
  topLevel: false,
  parentRepo: { owner: "tester", repoName: "Mark" },
});

const wireAll = (from, to) =>
  Object.keys(INPUTS).map((name) => wire(from, to, name));

/** A project: source -> first -> second -> output */
const project = (firstPicks, secondPicks) => ({
  atomType: "Molecule",
  uniqueID: "project",
  name: "Project",
  topLevel: true,
  unitsKey: "MM",
  allAtoms: [
    output("project-output"),
    code("source", "SOURCE"),
    copy("first", firstPicks),
    copy("second", secondPicks),
  ],
  allConnectors: [
    ...wireAll("source", "first"),
    ...wireAll("first", "second"),
    wire("second", "project-output"),
  ],
});

/** Stands in for GitHub, where the molecule now has these inputs. */
const github = (inputs) => ({
  request: async () => ({
    data: {
      path: "project.abundance",
      encoding: "base64",
      content: btoa(
        JSON.stringify({
          ...contents("library", inputs),
          atomType: "Molecule",
          uniqueID: "library",
          topLevel: true,
        }),
      ),
    },
  }),
});

let realCad;
let top;
/** The shape the project starts from. */
let source;
/** Whether the molecules' code leaves the picks marked on its result. */
let resultKeepsMarks;
/** The marks on the shapes each run of a molecule's code was given. */
let runs;
/** The project as the app remembers it on opening, to tell if it was edited. */
let asOpened;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.undoCommandStack = [];
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  source = solid();
  resultKeepsMarks = false;
  runs = [];
  GlobalVariables.cad = {
    code: async (compiled, args) => {
      // Shapes take a while, so they arrive after the project has opened
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (compiled === "SOURCE") return source;
      runs.push({
        edges: args.edges?.selection.edges,
        faces: args.faces?.selection.faces,
        part: args.parts?.selection.part,
      });
      return resultKeepsMarks ? args.edges : solid();
    },
  };
});

afterEach(() => {
  cleanup();
  GlobalVariables.ctrlDown = false;
  GlobalVariables.cad = realCad;
});

/** Open a project as the app does, and wait for it to compute. */
async function open(json) {
  top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize(structuredClone(json));
  asOpened = serializeProjectForChangeDetection(top);
  await ready();
}

const ready = () => vi.waitFor(() => expect(top.status).toBe("ready"));
const sourceOf = (atom) => atom.inputs[0].connectors[0]?.attachmentPoint1;
const second = () => sourceOf(top.getOutputAtom()).parentMolecule;
const first = () => sourceOf(second()).parentMolecule;

/** Change the shape the project starts from, and wait for it to come through. */
async function change(shape) {
  source = shape;
  top.nodesOnTheScreen
    .find((atom) => atom.uniqueID === "source")
    .onUpstreamChange();
  await ready();
}

/** The picks on a molecule's inputs, by input name. */
const picksOf = (molecule) =>
  Object.fromEntries(
    molecule.nodesOnTheScreen
      .filter((atom) => atom.atomType === "Input")
      .map((input) => [input.name, input[FIELDS[input.type]]]),
  );

/** Pick on a molecule's inputs, as the user does in the 3D view. */
async function pick(molecule, picks) {
  molecule.nodesOnTheScreen
    .filter((atom) => atom.atomType === "Input")
    .forEach((input) => {
      input[FIELDS[input.type]] = picks[input.name];
      input.onUpstreamChange();
    });
  await ready();
}

/** Reload a molecule from GitHub, and wait for the new copy to compute. */
async function reload(molecule, inputs = INPUTS) {
  const id = molecule.uniqueID;
  runs = [];
  await molecule.reloadMoleculeFromGithub(github(inputs), ["repo"]);
  await vi.waitFor(() => {
    expect(top.nodesOnTheScreen.some((a) => a.uniqueID === id)).toBe(false);
    expect(runs.length).toBeGreaterThan(0);
  });
  await ready();
}

/** Select atoms in the editor and press shortcuts, as the user does. */
function press(keys, atoms) {
  const props = { shortCuts: { c: "Copy", v: "Paste", m: "Move" } };
  for (const set of ["setActiveAtom", "setExpandedMenu"]) props[set] = () => {};
  const { container } = render(
    createElement(
      MemoryRouter,
      null,
      createElement(RenderingProvider, null, createElement(FlowCanvas, props)),
    ),
  );
  top.nodesOnTheScreen.forEach((atom) => {
    atom.selected = atoms.includes(atom);
  });
  GlobalVariables.ctrlDown = true;
  for (const key of keys) {
    fireEvent.keyDown(container.querySelector("#flow-canvas"), { key });
  }
}

describe("reloading a molecule from GitHub", () => {
  it("keeps its picks, and those on the molecule after it", async () => {
    const after = { edges: { 0: [7] }, faces: { 0: [2, 3] }, parts: [0] };
    await open(project(PICKED, after));

    await reload(first());
    expect(picksOf(first())).toEqual(PICKED);
    expect(picksOf(second())).toEqual(after);
    // They're marked on the shapes the code gets, from the first run on
    expect(runs).toEqual([
      { edges: [4, 5], faces: [1], part: true },
      { edges: [7], faces: [2, 3], part: true },
    ]);
  });

  it("keeps picks made in place of ones the wired-in shape came with", async () => {
    source = solid({ edges: [8], faces: [9] });
    await open(project({}, {}));
    await pick(first(), PICKED);
    await reload(first());
    expect(picksOf(first())).toEqual(PICKED);
    expect(runs[0]).toEqual({ edges: [4, 5], faces: [1], part: true });
  });

  it("skips inputs that are gone or have another type in the new version", async () => {
    await open(project(PICKED, {}));
    await reload(first(), { edges: "edgeselect", faces: "edgeselect" });
    expect(picksOf(first())).toEqual({ edges: PICKED.edges, faces: {} });
  });

  it("leaves nothing to undo that would disconnect it again", async () => {
    await open(project(PICKED, {}));
    await reload(first());
    expect(GlobalVariables.undoCommandStack.length).toBe(0);
  });
});

describe("opening a project", () => {
  it("keeps saved picks when the shape carries ones from an earlier molecule", async () => {
    resultKeepsMarks = true;
    const own = { edges: { 0: [29, 25] }, faces: { 0: [6] }, parts: [0] };
    await open(project(PICKED, own));
    expect(picksOf(second())).toEqual(own);

    // Also when the shape changes, or arrives without those picks for a while
    await change({ ...solid(), geometry: "thicker" });
    resultKeepsMarks = false;
    await change({ ...solid(), geometry: "thinner" });
    resultKeepsMarks = true;
    await change(solid());
    expect(picksOf(second())).toEqual(own);

    await open(top.serialize());
    expect(picksOf(second())).toEqual(own);
  });

  it("doesn't change its picks, which the next autosave would keep", async () => {
    // The first molecule has the shape's picks, the second has its own
    source = solid({ edges: [3] });
    resultKeepsMarks = true;
    await open(project({ edges: { 0: [3] } }, { edges: { 0: [7] } }));
    expect(serializeProjectForChangeDetection(top)).toBe(asOpened);
  });

  it("keeps changes the user made to the picks a shape came with", async () => {
    source = solid({ edges: [3], part: true });
    for (const picks of [PICKED, { edges: {}, faces: {}, parts: [] }]) {
      await open(project({}, {}));
      await pick(first(), picks);
      await open(top.serialize());
      expect(picksOf(first())).toEqual(picks);
    }
  });

  it("follows picks made by a rule on the wired-in shape", async () => {
    source = solid({ edges: [3] });
    await open(project({}, {}));
    expect(picksOf(first()).edges).toEqual({ 0: [3] });

    await change(solid({ edges: [5] }));
    expect(picksOf(first()).edges).toEqual({ 0: [5] });

    // Also when the saved picks aren't the ones it gives now, as in a library
    // molecule that's used with other values than it was saved with
    source = solid({ edges: [6] });
    for (const saved of [top.serialize(), project({ edges: { 0: [3] } }, {})]) {
      await open(saved);
      expect(picksOf(first()).edges).toEqual({ 0: [6] });
    }
  });
});

describe("copying and moving molecules", () => {
  const picks = [
    PICKED,
    { edges: { 0: [7] }, faces: { 0: [2, 3] }, parts: [0] },
  ];
  const find = (type) => top.nodesOnTheScreen.find((a) => a.atomType === type);

  /** The picks on the copies of Mark in a molecule, once it has computed. */
  async function picksIn(molecule, count = 2) {
    const copies = () =>
      molecule.nodesOnTheScreen.filter((a) => a.atomType === "GitHubMolecule");
    await vi.waitFor(() =>
      expect([molecule, ...copies()].map((atom) => atom.status)).toEqual(
        Array(1 + count).fill("ready"),
      ),
    );
    return copies().map(picksOf);
  }

  beforeEach(async () => {
    // The second molecule gets a shape that carries the first one's picks
    resultKeepsMarks = true;
    await open(project(...picks));
  });

  it("keeps the picks on pasted copies", async () => {
    press("cv", top.nodesOnTheScreen);
    expect(await picksIn(top, 4)).toEqual([...picks, ...picks]);
  });

  it("keeps the picks inside a pasted copy of a molecule", async () => {
    const part = { ...top.serialize(), uniqueID: "part", topLevel: false };
    await open({
      ...project(),
      allAtoms: [output("whole-output"), part],
      allConnectors: [wire("part", "whole-output")],
    });
    press("cv", [find("Molecule")]);
    await vi.waitFor(() => expect(top.nodesOnTheScreen.length).toBe(3));
    expect(await picksIn(top.nodesOnTheScreen[2])).toEqual(picks);
  });

  it("keeps every shape a pasted Fusion joins, so later picks still fit", async () => {
    GlobalVariables.cad.fusion = async () => solid();
    const through = {
      atomType: "Molecule",
      uniqueID: "through",
      allAtoms: [
        output("through-output"),
        { atomType: "Input", uniqueID: "in", name: "shape", type: "geometry" },
      ],
      allConnectors: [wire("in", "through-output")],
    };
    const ioValues = [{ name: "Shape 1" }, { name: "Shape 2" }];
    await open({
      ...project(),
      allAtoms: [
        output("project-output"),
        code("source", "SOURCE"),
        through,
        { atomType: "Fusion", uniqueID: "fusion", ioValues },
      ],
      allConnectors: [
        wire("source", "through", "shape"),
        wire("source", "fusion", "Shape 1"),
        wire("through", "fusion", "Shape 2"),
        wire("fusion", "project-output"),
      ],
    });
    press("cv", top.nodesOnTheScreen);
    const copies = () => top.nodesOnTheScreen.slice(4);
    await vi.waitFor(() =>
      expect(copies().map((atom) => atom.status)).toEqual(
        Array(3).fill("ready"),
      ),
    );
    const { inputs } = copies().find((atom) => atom.atomType === "Fusion");
    expect(inputs.filter((input) => input.connectors.length)).toHaveLength(2);
  });

  it("keeps the picks on molecules moved into a new one, and on undo", async () => {
    press("m", top.nodesOnTheScreen);
    await vi.waitFor(() => expect(find("Molecule")).toBeDefined());
    expect(await picksIn(find("Molecule"))).toEqual(picks);

    while (GlobalVariables.undoCommandStack.length) await top.undo();
    expect(find("Molecule")).toBeUndefined();
    expect(await picksIn(top)).toEqual(picks);
  });

  it("keeps the picks on a molecule an agent groups, and on the one after it", async () => {
    const atoms = ["source", "first"];
    await runTool("group_atoms", { atoms, name: "Group" }, { mode: "edit" });
    expect(await picksIn(find("Molecule"), 1)).toEqual([picks[0]]);
    expect(await picksIn(top, 1)).toEqual([picks[1]]);

    await top.undo();
    await picksIn(top);
    expect([first(), second()].map(picksOf)).toEqual(picks);
  });
});

it("clears an input's picks when the user wires in another shape", async () => {
  await open(project(PICKED, {}));
  await top.placeAtom(code("other", "SOURCE"), false);
  top.placeConnector(wire("other", "first", "edges"));
  expect(picksOf(first())).toEqual({ ...PICKED, edges: {} });
});
