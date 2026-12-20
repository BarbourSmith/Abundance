/**
 * Tagged parts that aren't in the finished design: a note names them, and
 * List Even If Unused puts one on the list anyway.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/parts-list-unused.test.js
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { runTool } from "../src/agent/runtime.js";

let realCad;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  GlobalVariables.cad = {
    rectangle: async () => ({
      geometry: "rectangle",
      geometryType: "replicad.Shape3D",
      tags: [],
      bom: [],
    }),
    measureParts: vi.fn(async (shape) =>
      shape.bom.map(() => ({ size: [40, 30, 18], volume: 1 })),
    ),
  };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
});

const atom = (atomType, uniqueID, values) => ({
  atomType,
  uniqueID,
  x: 0.5,
  y: 0.5,
  ...values,
});
const wire = (ap1ID, ap2ID, ap2Name = "geometry") => ({
  ap1ID,
  ap2ID,
  ap2Name,
});
const part = (id, name, values = {}) =>
  atom("Part", id, {
    ioValues: Object.entries({
      "Made By": "Cut",
      "Item Name": name,
      Material: "plywood",
      ...values,
    }).map(([key, ioValue]) => ({ name: key, ioValue })),
  });
const LISTED = { "List Even If Unused": true, "Number Needed": 3 };

/** A project whose output is the part "side", plus other atoms. */
async function open(atoms, wires, side = {}) {
  const top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize({
    ...atom("Molecule", "project"),
    topLevel: true,
    unitsKey: "MM",
    allAtoms: [
      atom("Output", "output"),
      atom("Rectangle", "rectangle"),
      part("side", "Side", side),
      ...atoms,
    ],
    allConnectors: [
      wire("rectangle", "side"),
      wire("side", "output", "number or geometry"),
      ...wires,
    ],
  });
  await vi.waitFor(() => expect(top.status).toBe("ready"));
  return top;
}

const rowsOf = (molecule) => Object.values(molecule.createBom(() => {}));
const notesOf = (molecule) =>
  rowsOf(molecule)
    .filter(({ type }) => type === "note")
    .map(({ value }) => value);

it("names a tagged part that isn't connected to the output", async () => {
  const top = await open(
    [part("shelf", "Shelf"), part("empty", "Not a part yet")],
    [wire("rectangle", "shelf")],
  );
  expect(top.partsList().map((item) => item.BOMitemName)).toEqual(["Side"]);
  expect(notesOf(top)).toEqual([
    "Tagged but not in the finished design: Shelf",
  ]);
  expect(top.formatBom()).not.toContain("Shelf");
});

it("lists it anyway when told to, with how many to make and its size", async () => {
  const top = await open(
    [part("jig", "Jig", LISTED)],
    [wire("rectangle", "jig")],
  );
  await top.measureParts();
  expect(rowsOf(top)).toMatchObject([
    { type: "heading", label: "Cut from plywood" },
    { label: "Side", quantity: 1, value: "40 × 30 × 18 mm" },
    { label: "Jig", quantity: 3, extra: true, value: "40 × 30 × 18 mm" },
    { type: "button" },
  ]);
  expect(top.formatBom()).toContain("|Jig (not shown in the model)|3|");
});

it("counts a part that is in the design once, whatever its setting", async () => {
  const top = await open([], [], LISTED);
  expect(top.partsList()).toMatchObject([
    { BOMitemName: "Side", numberNeeded: 1 },
  ]);
  expect(top.partsList()[0].extra).toBeUndefined();
});

it("computes and lists one inside a closed molecule", async () => {
  const jigs = atom("Molecule", "jigs", {
    name: "Jigs",
    allAtoms: [
      atom("Output", "jigs-output"),
      atom("Rectangle", "jig-rectangle"),
      part("jig", "Jig", LISTED),
      part("spare", "Spare"),
    ],
    allConnectors: [
      wire("jig-rectangle", "jig"),
      wire("jig-rectangle", "spare"),
    ],
  });
  const top = await open([jigs], []);
  const items = await top.measureParts();
  expect(items[1]).toMatchObject({ BOMitemName: "Jig", size: [40, 30, 18] });
  expect(notesOf(top)[0]).toMatch(/Spare$/);
});

it("shows Number Needed for a part to make only when it is listed anyway", async () => {
  const top = await open([], []);
  const side = top.nodesOnTheScreen.find((a) => a.uniqueID === "side");
  const changed = vi.fn();
  const control = (label) =>
    Object.values(side.createInputParams(changed)).find(
      (param) => param.label === label,
    );
  expect(control("Number Needed")).toBeUndefined();
  control("List Even If Unused").onChange(true);
  expect(changed).toHaveBeenCalled();
  expect(control("Number Needed")).toBeDefined();
  expect(side.serialize().BOMitem).not.toHaveProperty("id");
});

it("tells agents about both", async () => {
  const top = await open(
    [part("jig", "Jig", LISTED), part("shelf", "Shelf")],
    [wire("rectangle", "jig"), wire("rectangle", "shelf")],
  );
  expect(top.status).toBe("ready");
  expect(await runTool("get_bom", {}, { mode: "read" })).toMatchObject({
    cut: [
      { part: "Side" },
      { part: "Jig", quantity: 3, not_shown_in_model: true },
    ],
    tagged_but_not_in_design: [{ id: "shelf", part: "Shelf" }],
  });
});
