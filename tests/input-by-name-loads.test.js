/**
 * A molecule's input can use a constant, or an input of the molecule around it,
 * by name. When a project opens, the molecule can be enabled before that has a
 * value: atoms are enabled in the order they were saved, and some values take
 * time to compute. The molecule's input used to ignore a value that came later,
 * so the project never finished loading.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/input-by-name-loads.test.js
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";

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
const sizeInput = (uniqueID) =>
  atom("Input", uniqueID, { name: "Size", type: "number" });

/** A rectangle as wide as Part's input, which uses "Size" from around Part. */
const part = atom("Molecule", "part", {
  name: "Part",
  ioValues: [{ name: "Size", ioValue: 10, currentEquation: "Size" }],
  allAtoms: [
    atom("Output", "part-output"),
    sizeInput("part-size"),
    atom("Rectangle", "rectangle", {
      ioValues: [{ name: "x length", ioValue: 10, currentEquation: "Size" }],
    }),
  ],
  allConnectors: [wire("rectangle", "part-output")],
});
const color = atom("Color", "color");
const constant = atom("Constant", "constant", { name: "Size", value: 50 });

let realCad;
let width;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  width = null;
  GlobalVariables.cad = {
    rectangle: async (x) => {
      width = x;
      return { geometry: "rectangle", color: "#5A5A5A", tags: [], bom: [] };
    },
  };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
});

/** Open a project as the app does, and wait for it to finish loading. */
async function open(allAtoms, allConnectors) {
  const top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  const project = atom("Molecule", "project", {
    topLevel: true,
    unitsKey: "MM",
    allAtoms: [atom("Output", "output"), ...allAtoms],
    allConnectors,
  });
  await top.deserialize(structuredClone(project));
  await vi.waitFor(() => expect(top.status).toBe("ready"));
}

for (const [order, atoms] of [
  ["after", [part, color, constant]],
  ["before", [part, constant, color]],
]) {
  it(`finishes loading with the constant ${order} an atom wired from the part`, async () => {
    await open(atoms, [
      wire("part", "color", "geometry"),
      wire("color", "output"),
    ]);
    expect(width).toBe(50);
  });
}

it("finishes loading when the value is still being computed", async () => {
  const outer = atom("Molecule", "outer", {
    name: "Outer",
    allAtoms: [atom("Output", "outer-output"), sizeInput("outer-size"), part],
    allConnectors: [wire("part", "outer-output")],
  });
  const equation = atom("Equation", "equation", { currentEquation: "25*2" });
  await open(
    [equation, outer],
    [wire("equation", "outer", "Size"), wire("outer", "output")],
  );
  expect(width).toBe(50);
});
