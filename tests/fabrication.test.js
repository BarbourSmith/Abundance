/**
 * The Fabrication canvas: it follows the finished design, makes a chain of
 * atoms for each tagged material, and is saved with the project.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/fabrication.test.js
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { openDesign, openFabrication } from "../src/molecules/fabrication.js";
import { arrangeAtoms } from "../src/js/arrangeAtoms.js";

let realCad;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = vi.fn();
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  const shape = (name) => ({
    geometry: name,
    geometryType: "replicad.Shape3D",
    tags: [],
    bom: [],
  });
  GlobalVariables.cad = {
    rectangle: async (x) => shape(`rectangle-${x}`),
    assembly: async (shapes) => ({ ...shape(), geometry: shapes }),
    orient: async (parts) => [parts, [{ downwardFaceIndex: 0 }]],
    displayOrientation: async (parts) => parts,
    visExport: async (parts) => parts,
    measureParts: async () => [],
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
const part = (id, madeBy, material, values = {}) =>
  atom("Part", id, {
    ioValues: Object.entries({
      "Made By": madeBy,
      "Item Name": id,
      Material: material,
      ...values,
    }).map(([name, ioValue]) => ({ name, ioValue })),
  });

const load = async (json) => {
  const top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize(json);
  await vi.waitFor(() => expect(top.status).toBe("ready"));
  return top;
};

/** A project of parts stacked in one output: each tags the one before it. */
const project = (parts, extras = []) =>
  load({
    ...atom("Molecule", "project"),
    topLevel: true,
    unitsKey: "MM",
    allAtoms: [
      atom("Output", "output"),
      atom("Rectangle", "shape"),
      ...parts,
      ...extras,
    ],
    allConnectors: [
      ...["shape", ...parts.map((p) => p.uniqueID)].map((id, i, all) =>
        i + 1 < all.length
          ? wire(id, all[i + 1])
          : wire(id, "output", "number or geometry"),
      ),
      ...extras.map((p) => wire("shape", p.uniqueID)),
    ],
  });

const typesIn = (fabrication) =>
  fabrication.nodesOnTheScreen.map((a) => a.atomType).sort();
const find = (molecule, type) =>
  molecule.nodesOnTheScreen.find((a) => a.atomType === type);
const tag = (top, id) => top.nodesOnTheScreen.find((a) => a.uniqueID === id);
const setMaterial = (part, material) => {
  Object.values(part.createInputParams(() => {}))
    .find(({ label }) => label === "Material")
    .onChange(material);
};

it("makes a chain for each material the first time it is opened", async () => {
  const top = await project([
    part("side", "Cut", "18 mm plywood"),
    part("foot", "Print", "PLA"),
    part("cover", "Cut", "velvet"),
  ]);
  expect(top.fabrication).toBeUndefined();

  const fabrication = await openFabrication();
  expect(GlobalVariables.currentMolecule).toBe(fabrication);
  expect(top.fabrication).toBe(fabrication);
  expect(typesIn(fabrication)).toEqual([
    "CutLayout",
    "CutOrient",
    "Export",
    "FinishedDesign",
    "Gcode",
    "PickParts", // plywood
    "PickParts", // PLA
    "PickParts", // velvet, which the user finishes
  ]);
  await vi.waitFor(() =>
    expect(find(fabrication, "CutOrient").status).toBe("ready"),
  );
  const file = find(fabrication, "Export");
  expect(file.findIOValue("File Type")).toBe("STEP");
  expect(file.partName).toBe("PLA parts");
  // The layout waits for the user to press Compute Layout
  expect(find(fabrication, "CutLayout").status).toBe("waiting");

  expect(openDesign()).toBe(top);
  expect(fabrication.selected).toBe(false);
  expect(await openFabrication()).toBe(fabrication);
  expect(typesIn(fabrication)).toHaveLength(8);
});

it("follows the tags: adds new materials and drops unused, unchanged chains", async () => {
  const top = await project([part("side", "Cut", "plywood")]);
  const fabrication = await openFabrication();
  openDesign();

  setMaterial(tag(top, "side"), "MDF");
  const picked = () =>
    fabrication.nodesOnTheScreen
      .filter((a) => a.atomType === "PickParts")
      .map((a) => a.material);
  await vi.waitFor(() => expect(picked()).toEqual(["MDF"]));
  expect(typesIn(fabrication)).toHaveLength(5);

  // One the user changed stays, waiting for its material to come back
  find(fabrication, "CutLayout")
    .inputs.find((i) => i.name === "Sheet Width")
    .setValue(1200);
  setMaterial(tag(top, "side"), "OSB");
  await vi.waitFor(() => expect(picked()).toEqual(["MDF", "OSB"]));
  expect(find(fabrication, "PickParts").status).toBe("waiting");
});

it("leaves a deleted chain deleted, and says so on the list", async () => {
  const top = await project([part("side", "Cut", "velvet")]);
  const fabrication = await openFabrication();
  find(fabrication, "PickParts").deleteNode();
  openDesign();
  await openFabrication();
  expect(typesIn(fabrication)).toEqual(["FinishedDesign"]);
  expect(Object.values(top.createBom(() => {}))).toContainEqual({
    type: "note",
    value: "Not in Fabrication: velvet",
  });
});

it("is saved with the project, and loads unchanged", async () => {
  const top = await project([part("side", "Cut", "plywood")]);
  const fabrication = await openFabrication();
  const before = typesIn(fabrication);
  openDesign();
  const saved = JSON.parse(JSON.stringify(top.serialize()));

  const again = await load(saved);
  expect(again.fabrication.isFabrication).toBe(true);
  expect(typesIn(again.fabrication)).toEqual(before);
  // Its downloads are ready without opening it
  await vi.waitFor(() =>
    expect(find(again.fabrication, "CutOrient").status).toBe("ready"),
  );
  // Still known to be unchanged, so it can go with its material
  setMaterial(tag(again, "side"), "velvet");
  await vi.waitFor(() =>
    expect(typesIn(again.fabrication)).toEqual(["FinishedDesign", "PickParts"]),
  );
});

it("offers parts that are only listed, as many as needed", async () => {
  const top = await project(
    [part("side", "Cut", "plywood")],
    [
      part("jig", "Cut", "plywood", {
        "List Even If Unused": true,
        "Number Needed": 3,
      }),
    ],
  );
  const fabrication = await openFabrication();
  const start = find(fabrication, "FinishedDesign");
  await vi.waitFor(() => expect(start.status).toBe("ready"));
  expect(start.value.geometry).toHaveLength(4);
  expect(find(fabrication, "PickParts").value.geometry).toHaveLength(4);
  // The design is shown without them
  expect(GlobalVariables.writeToDisplay.mock.lastCall[0]).toBe(top.value);
  expect(top.partsList().map((item) => item.numberNeeded)).toEqual([1, 3]);
});

it("stays out of the way on the Design canvas", async () => {
  const top = await project([part("side", "Cut", "plywood")]);
  const fabrication = await openFabrication();
  openDesign();
  const { x, y } = fabrication;
  arrangeAtoms(top);
  expect([fabrication.x, fabrication.y]).toEqual([x, y]);
  fabrication.selectBox(0, 0, 10000, 10000);
  expect(fabrication.selected).toBeFalsy();
  const at = [
    GlobalVariables.widthToPixels(x),
    GlobalVariables.heightToPixels(y),
  ];
  fabrication.clickDown(...at, false);
  fabrication.doubleClick(...at);
  expect(fabrication.selected).toBeFalsy();
  expect(GlobalVariables.currentMolecule).toBe(top);
});

it("shows the parts list before the design is computed", async () => {
  const top = new Molecule({ owner: "tester", repoName: "Project" });
  top.topLevel = true;
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await openFabrication();
  expect(top.value).toBeFalsy();
  expect(top.createBom(() => {})).toEqual(expect.any(Object));
  expect(top.partsList()).toEqual([]);
  // Saving takes an array as a finished list, and would empty the BOM file
  expect(Array.isArray(top.compiledBom)).toBe(false);
});

it("keeps every row on the canvas, however many materials there are", async () => {
  const materials = ["18 mm plywood", "MDF", "acrylic", "velvet", "PLA", "TPU"];
  await project(materials.map((m, i) => part(`part${i}`, "Cut", m)));
  const fabrication = await openFabrication();
  const rows = fabrication.nodesOnTheScreen
    .filter((a) => a.atomType === "PickParts")
    .map((a) => a.y);
  expect(new Set(rows).size).toBe(6);
  expect(Math.min(...rows)).toBeGreaterThan(0.1);
  expect(Math.max(...rows)).toBeLessThan(0.95);
  // A row added later fits too
  await fabrication.addChain({ madeBy: "Print", material: "PETG" });
  fabrication.fitRows();
  fabrication.nodesOnTheScreen.forEach((a) => expect(a.y).toBeLessThan(0.95));
});

it("names each file after its material", async () => {
  await project([part("foot", "Print", "PLA")]);
  const fabrication = await openFabrication();
  const name = find(fabrication, "Export")
    .serialize()
    .ioValues.find((v) => v.name === "Part Name");
  expect(name).toMatchObject({ ioValue: "PLA parts" });
  expect(name.currentEquation).not.toBe("Fabrication");
});
