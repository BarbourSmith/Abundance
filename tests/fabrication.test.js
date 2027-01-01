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
import { serializeProjectForChangeDetection } from "../src/js/projectSaveBaseline.js";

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
    "CutLayout", // plywood
    "CutLayout", // velvet
    "CutOrient",
    "CutOrient",
    "Export", // the foot
    "Export", // velvet, which a router doesn't cut
    "FinishedDesign",
    "Gcode",
    "PickParts",
    "PickParts",
    "PickParts",
  ]);
  await vi.waitFor(() =>
    expect(find(fabrication, "CutOrient").status).toBe("ready"),
  );
  const [{ file }] = fabrication.looseFiles();
  expect(file.findIOValue("File Type")).toBe("STEP");
  expect(file.partName).toBe("foot");
  const [, velvet] = fabrication.sheets();
  expect(velvet.files[0].findIOValue("File Type")).toBe("PDF");
  // The layout waits for the user to press Compute Layout
  expect(find(fabrication, "CutLayout").status).toBe("waiting");

  expect(openDesign()).toBe(top);
  expect(fabrication.selected).toBe(false);
  expect(await openFabrication()).toBe(fabrication);
  expect(typesIn(fabrication)).toHaveLength(11);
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

it("leaves a deleted chain deleted", async () => {
  await project([part("side", "Cut", "velvet")]);
  const fabrication = await openFabrication();
  fabrication.deleteSheet(fabrication.sheets()[0]);
  openDesign();
  await openFabrication();
  expect(typesIn(fabrication)).toEqual(["FinishedDesign"]);
});

it("leaves cut parts with no material off the sheets until they get one", async () => {
  const top = await project([
    part("side", "Cut", ""),
    part("foot", "Print", ""),
    part("screw", "Buy", ""),
  ]);
  const fabrication = await openFabrication();
  const picks = () =>
    fabrication.nodesOnTheScreen.filter((a) => a.atomType === "PickParts");
  expect(typesIn(fabrication)).toEqual([
    "Export",
    "FinishedDesign",
    "PickParts",
  ]);
  expect(find(fabrication, "Export").partName).toBe("foot");

  // It's fine to leave it out
  expect(JSON.stringify(top.createBom(() => {}))).not.toContain("warning");

  setMaterial(tag(top, "side"), "velvet");
  await vi.waitFor(() =>
    expect(picks().map((a) => a.name)).toEqual(["Pick foot", "Pick velvet"]),
  );
});

it("takes away a sheet all parts with no material were put on, unless it was changed", async () => {
  await project([part("side", "Cut", "")]);
  const fabrication = await openFabrication();
  const shared = { madeBy: "Cut", material: "" };
  await fabrication.addChain(shared);
  expect(fabrication.sheets()).toHaveLength(1);
  await fabrication.syncChains();
  expect(fabrication.sheets()).toHaveLength(0);

  await fabrication.addChain(shared);
  const width = find(fabrication, "CutLayout").inputs.find(
    (input) => input.name === "Sheet Width",
  );
  width.setValue(600);
  await fabrication.syncChains();
  expect(fabrication.sheets()).toHaveLength(1);
});

it("picks nothing until told what to, unlike a saved pick of parts with no material", async () => {
  const top = await project([part("side", "Cut", "")]);
  const fabrication = await openFabrication();
  const place = (uniqueID, settings) =>
    fabrication.placeAtom(
      { atomType: "PickParts", uniqueID, x: 0.5, y: 0.9, ...settings },
      false,
    );
  await place("new");
  await place("old", { madeBy: "Cut", material: "" });
  expect(fabrication.atomById("new").name).toBe("Pick Parts");
  const again = await load(JSON.parse(JSON.stringify(top.serialize())));
  const names = again.fabrication.nodesOnTheScreen.map((a) => a.name);
  expect(names).toContain("Pick Cut, no material");
  expect(names).toContain("Pick Parts");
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
    expect(find(again.fabrication, "PickParts").material).toBe("velvet"),
  );
  expect(typesIn(again.fabrication)).toHaveLength(5);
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

it("lays out as many printed parts as needed, but exports one", async () => {
  const top = await project(
    [part("side", "Cut", "plywood")],
    [
      part("knob", "Print", "PLA", {
        "List Even If Unused": true,
        "Number Needed": 3,
      }),
    ],
  );
  GlobalVariables.cad.findCopies = async (parts) => parts.map(() => 0);
  const fabrication = await openFabrication();
  const solids = (pick) => pick.value?.geometry?.length;
  const [{ pick }] = fabrication.looseFiles();
  await vi.waitFor(() => expect(solids(pick)).toBe(1));
  await fabrication.addSheet("Print");
  const bed = fabrication.sheets().at(-1).pick;
  const knob = top.partsList().find((p) => p.BOMitemName === "knob");
  fabrication.connectPart(knob, bed);
  await vi.waitFor(() => expect(solids(bed)).toBe(3));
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
  await project([part("foot", "Cut", "PLA")]);
  const fabrication = await openFabrication();
  const name = find(fabrication, "Export")
    .serialize()
    .ioValues.find((v) => v.name === "Part Name");
  expect(name).toMatchObject({ ioValue: "PLA parts" });
  expect(name.currentEquation).not.toBe("Fabrication");
});

const checkbox = (pick, label) =>
  Object.values(pick.createInputParams(() => {})).find(
    (p) => p.type === "boolean" && p.label === label,
  );

it("picks only the ticked parts, without changing the design or the list", async () => {
  const top = await project([
    part("base", "Cut", "plywood"),
    part("lid", "Cut", "plywood"),
  ]);
  // The test's parts share one shape, so give it two separate ones
  const entry = (name) => ({
    BOMitemName: name,
    madeBy: "Cut",
    material: "plywood",
    numberNeeded: 1,
    costUSD: 0,
  });
  const leaf = (name) => ({
    geometry: name,
    geometryType: "replicad.Shape3D",
    tags: [],
    bom: [entry(name)],
  });
  const both = { geometry: [leaf("base"), leaf("lid")], tags: [], bom: [] };
  const fabrication = await openFabrication();
  const pick = find(fabrication, "PickParts");
  const input = pick.inputs.find((i) => i.name === "geometry");
  const feed = (value) => {
    input.value = value;
    pick.onUpstreamChange();
  };
  const findIOValue = pick.findIOValue.bind(pick);
  pick.findIOValue = (name) =>
    name === "geometry" ? input.value : findIOValue(name);
  const names = () => pick.value.geometry.map((node) => node.geometry);
  feed(both);
  expect(names()).toEqual(["base", "lid"]);
  expect(pick.name).toBe("Pick plywood");
  const list = JSON.stringify(top.partsList());

  checkbox(pick, "lid").onChange(false);
  expect(names()).toEqual(["base"]);
  expect(pick.name).toBe("Pick plywood (1 of 2 parts)");
  expect(JSON.stringify(top.partsList())).toBe(list);
  expect(pick.serialize()).toMatchObject({
    name: "Pick plywood",
    skipped: ["lid"],
  });

  // A part added to the design later starts ticked
  feed({ ...both, geometry: [...both.geometry, leaf("leg"), leaf("leg")] });
  expect(names()).toEqual(["base", "leg", "leg"]);
  expect(checkbox(pick, "leg × 2").value).toBe(true);

  ["base", "leg × 2"].forEach((name) => checkbox(pick, name).onChange(false));
  expect(pick.status).toBe("waiting");
  checkbox(pick, "base").onChange(true);
  expect(names()).toEqual(["base"]);
});

it("doesn't reuse a layout for other parts, and brings it back with its own", async () => {
  const { default: CutLayout } = await import("../src/molecules/cutlayout.js");
  const layout = new CutLayout({ parent: GlobalVariables.currentMolecule });
  const assembly = (...names) => ({
    geometry: names.map((name) => ({
      geometry: name,
      tags: [],
      bom: [{ BOMitemName: name }],
    })),
    tags: [],
    bom: [],
  });
  let shape;
  layout.inputsAreReady = () => true;
  layout.findIOValue = () => shape;
  const at = (id) => ({ id, translate: { x: id, y: 0 }, rotate: 0 });

  shape = assembly("base", "lid");
  layout.placements = [[at(0), at(1)]]; // saved before it noted its parts
  expect(layout.matchPlacementsToParts()).toBe(false);
  const saved = layout.serialize();
  expect(saved.placedParts).toBeTruthy();

  shape = assembly("lid");
  expect(layout.matchPlacementsToParts()).toBe(true);
  expect(layout.getPlacements()).toEqual([]);

  shape = assembly("base", "lid");
  expect(layout.matchPlacementsToParts()).toBe(false);
  expect(layout.getPlacements()).toHaveLength(1);

  // Also when the parts changed while it was closed
  const again = new CutLayout(saved);
  again.inputsAreReady = () => true;
  again.findIOValue = () => assembly("base");
  expect(again.matchPlacementsToParts()).toBe(true);
});

it("withdraws the layout while its parts are away", async () => {
  await project([part("base", "Cut", "plywood")]);
  const fabrication = await openFabrication();
  const layout = find(fabrication, "CutLayout");
  await vi.waitFor(() =>
    expect(find(fabrication, "CutOrient").status).toBe("ready"),
  );
  GlobalVariables.cad.displayLayout = async (parts) => parts;
  layout.handleNewPlacements(
    [[{ id: 0, translate: { x: 5, y: 5 }, rotate: 0 }]],
    layout.findIOValue("geometry"),
    true,
  );
  await vi.waitFor(() => expect(layout.status).toBe("ready"));

  const pick = find(fabrication, "PickParts");
  checkbox(pick, "base").onChange(false);
  expect(layout.status).toBe("waiting");
  checkbox(pick, "base").onChange(true);
  await vi.waitFor(() => expect(layout.status).toBe("ready"));
  expect(layout.getPlacements()[0][0].translate).toEqual({ x: 5, y: 5 });
});

it("asks for a new layout when a part is resized, until it is that size again", async () => {
  await project([part("base", "Cut", "plywood")]);
  const fabrication = await openFabrication();
  const layout = find(fabrication, "CutLayout");
  const gcode = find(fabrication, "Gcode");
  await vi.waitFor(() =>
    expect(find(fabrication, "CutOrient").status).toBe("ready"),
  );
  let sizes = [[100, 50, 5000]];
  GlobalVariables.cad.displayLayout = async (parts) => parts;
  GlobalVariables.cad.partFootprints = async () => sizes;
  layout.handleNewPlacements(
    [[{ id: 0, translate: { x: 5, y: 5 }, rotate: 0 }]],
    layout.findIOValue("geometry"),
    true,
  );
  await vi.waitFor(() => expect(layout.status).toBe("ready"));
  expect(layout.serialize().placedSizes).toEqual(sizes);
  const labels = () =>
    Object.values(gcode.createLayoutParams(() => {})).map((c) => c.label);
  expect(labels()).toEqual([]);

  // A rounding difference isn't a new size
  sizes = [[100.001, 50, 5000.1]];
  layout.onUpstreamChange();
  await vi.waitFor(() => expect(layout.status).toBe("ready"));

  sizes = [[130, 50, 6500]];
  layout.onUpstreamChange();
  await vi.waitFor(() => expect(layout.status).toBe("waiting"));
  expect(layout.alert.message).toMatch(/Press Compute Layout/);
  expect(layout.getPlacements()).toEqual([]);
  expect(gcode.status).not.toBe("ready");
  expect(labels()).toContain("Compute Layout");

  sizes = [[100, 50, 5000]];
  layout.onUpstreamChange();
  await vi.waitFor(() => expect(layout.status).toBe("ready"));
  expect(layout.getPlacements()[0][0].translate).toEqual({ x: 5, y: 5 });
});

it("notices a part resized while the project was closed, but trusts an older save", async () => {
  const { default: CutLayout } = await import("../src/molecules/cutlayout.js");
  const placements = [[{ id: 0, translate: { x: 5, y: 5 }, rotate: 0 }]];
  const load = (saved) =>
    new CutLayout({
      parent: GlobalVariables.currentMolecule,
      placements,
      placementsVersion: 2,
      ...saved,
    });
  const now = [[130, 50, 6500]];
  expect(
    load({ placedSizes: [[100, 50, 5000]] }).matchPlacementsToSizes(now),
  ).toBe(true);
  const older = load({});
  const before = serializeProjectForChangeDetection(older);
  expect(older.matchPlacementsToSizes(now)).toBe(false);
  expect(older.placedSizes).toEqual(now);
  // Noting the sizes isn't a change to save, but moving a part is
  expect(serializeProjectForChangeDetection(older)).toBe(before);
  older.placements[0][0].translate.x = 6;
  expect(serializeProjectForChangeDetection(older)).not.toBe(before);
});

it("drops G-code that was being made when the parts changed", async () => {
  const { default: Gcode } = await import("../src/molecules/gcode.js");
  const gcode = new Gcode({ parent: GlobalVariables.currentMolecule });
  let finish;
  gcode._generatePartsGcode = () =>
    new Promise((resolve) => (finish = () => resolve(["G0"])));
  gcode.findIOValue = (name) => (name === "geometry" ? "part" : 1);
  gcode._checkIfAssembly = async () => false;
  gcode._partsBySheet = async (parts) => [{ index: 0, center: [0, 0], parts }];
  const run = gcode._generateGcode();
  await vi.waitFor(() => expect(finish).toBeTruthy());
  gcode.isEnabled = () => true;
  gcode.pullDeferredSources = () => false;
  gcode.inputsHaveErrors = () => false;
  gcode.inputsAreReady = () => false;
  gcode.onUpstreamChange();
  finish();
  await run;
  expect(gcode.gcodeGenerated).toBe(false);
  expect(gcode.status).toBe("waiting");
});

it("picks one part by name, as many copies as asked", async () => {
  await project([part("post", "Cut", "MDF")]);
  const fabrication = await openFabrication();
  const pick = find(fabrication, "PickParts");
  const leaf = (name, material) => ({
    geometry: name,
    geometryType: "replicad.Shape3D",
    tags: [],
    bom: [{ BOMitemName: name, madeBy: "Cut", material, numberNeeded: 1 }],
  });
  let shape = {
    geometry: [
      ...Array(4).fill(leaf("post", "MDF")),
      leaf("lid", "MDF"),
      leaf("peg", ""),
    ],
    tags: [],
    bom: [],
  };
  pick.findIOValue = () => shape;
  pick.onUpstreamChange();
  const param = (label) =>
    Object.values(pick.createInputParams(() => {})).find(
      (p) => p.label === label,
    );
  const names = () => pick.value.geometry.map((node) => node.geometry);

  param("Pick By").onChange("Name");
  expect(pick.status).toBe("waiting");
  expect(param("How Many")).toBeUndefined();

  param("Part").onChange("post, MDF");
  expect(names()).toHaveLength(4);
  expect(param("How Many").value).toBe(4);
  param("How Many").onChange(1);
  expect(names()).toEqual(["post"]);
  expect(pick.name).toBe("Pick post (1 of 4)");
  expect(pick.serialize()).toMatchObject({
    name: "Pick post",
    pickBy: "Name",
    namedPart: { name: "post", madeBy: "Cut", material: "MDF" },
    howMany: 1,
  });

  // One with no material can be picked too, and a new part starts with all
  param("Part").onChange("peg, no material");
  expect(names()).toEqual(["peg"]);
  expect(param("How Many").value).toBe(1);

  // A renamed part isn't swapped for another
  shape = { ...shape, geometry: [leaf("post", "MDF")] };
  pick.onUpstreamChange();
  expect(pick.status).toBe("waiting");
  expect(param("Part").value).toBe("peg, no material");

  // Back to the material it had
  param("Pick By").onChange("Material");
  expect(pick.name).toBe("Pick MDF");
  expect(names()).toEqual(["post"]);
  expect(pick.serialize()).not.toHaveProperty("pickBy");
});

it("picks one of each identical part to print", async () => {
  await project([part("button", "Print", "PETG")]);
  const fabrication = await openFabrication();
  const pick = find(fabrication, "PickParts");
  // The whole material, as in projects from before
  Object.assign(pick, { material: "PETG", added: [] });
  const leaf = (name, id) => ({
    geometry: id,
    geometryType: "replicad.Shape3D",
    tags: [],
    bom: [
      {
        BOMitemName: name,
        madeBy: "Print",
        material: "PETG",
        numberNeeded: 1,
      },
    ],
  });
  const shape = {
    geometry: [
      leaf("button", "a"),
      leaf("button", "b"),
      leaf("foot", "c"),
      leaf("button", "other"),
    ],
    tags: [],
    bom: [],
  };
  pick.findIOValue = () => shape;
  const findCopies = vi.fn(async (parts) =>
    parts.map(({ geometry }, i) => (geometry === "b" ? 0 : i)),
  );
  GlobalVariables.cad.findCopies = findCopies;
  const param = (label) =>
    Object.values(pick.createInputParams(() => {})).find(
      (p) => p.label === label,
    );
  const picked = () => pick.value.geometry.map((node) => node.geometry);
  const ready = () => vi.waitFor(() => expect(pick.status).toBe("ready"));

  pick.onUpstreamChange();
  expect(pick.status).toBe("processing");
  await ready();
  expect(findCopies.mock.calls[0][1]).toEqual([
    "button",
    "button",
    "foot",
    "button",
  ]);
  expect(picked()).toEqual(["a", "c", "other"]);
  expect(param("button × 3").value).toBe(true); // still says how many to print

  // By name too, unless more are asked for
  param("Pick By").onChange("Name");
  param("Part").onChange("button, PETG");
  await ready();
  expect(picked()).toEqual(["a", "other"]);
  expect(param("How Many").value).toBe(2);
  param("How Many").onChange(3);
  expect(picked()).toEqual(["a", "b", "other"]);
  param("How Many").onChange(1);
  expect(picked()).toEqual(["a"]);
  param("How Many").onChange(2);
  await ready();
  expect(pick.howMany).toBeNull();

  // An answer that comes after the pick changed is dropped
  let answer;
  GlobalVariables.cad.findCopies = () => new Promise((r) => (answer = r));
  pick.onUpstreamChange();
  param("How Many").onChange(1);
  answer([0, 0]);
  await Promise.resolve();
  expect(picked()).toEqual(["a"]);
  expect(pick.howMany).toBe(1);
});

it("shows the part pointed at in Pick Parts and in the parts list", async () => {
  const { currentHighlight, clearHighlight } =
    await import("../src/js/partHighlight.js");
  const asked = [];
  GlobalVariables.displayScheduler = {
    cancel: () => {},
    request: (slot, { args, onResult }) => {
      asked.push([slot, args[0]]);
      onResult({ mesh: [{ color: "#fff" }] });
    },
  };
  try {
    const top = await project(
      [part("side", "Cut", "plywood")],
      [part("jig", "Cut", "plywood", { "List Even If Unused": true })],
    );
    const fabrication = await openFabrication();
    const pick = find(fabrication, "PickParts");
    await vi.waitFor(() => expect(pick.status).toBe("ready"));

    checkbox(pick, "side").onHighlight(true);
    expect(asked.at(-1)[0]).toBe("highlight");
    expect(currentHighlight()).toMatchObject({ alone: false, faint: false });
    // Unticking it while pointing at it shows it faintly
    checkbox(pick, "side").onChange(false);
    expect(currentHighlight()).toMatchObject({ alone: false, faint: true });
    checkbox(pick, "side").onHighlight(false);
    expect(currentHighlight()).toBeNull();

    // One that isn't in the model is shown without it
    checkbox(pick, "jig").onHighlight(true);
    expect(currentHighlight()).toMatchObject({ alone: true });

    const row = (label) =>
      Object.values(top.createBom(() => {})).find((p) => p.label === label);
    row("side").onHighlight(true);
    expect(currentHighlight()).toMatchObject({ alone: false, faint: false });
    row("jig").onHighlight(true);
    expect(currentHighlight()).toMatchObject({ alone: true });
    row("jig").onHighlight(false);
    expect(currentHighlight()).toBeNull();
  } finally {
    clearHighlight();
    delete GlobalVariables.displayScheduler;
  }
});
