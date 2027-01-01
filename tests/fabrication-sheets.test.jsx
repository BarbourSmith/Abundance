/**
 * Fabricate's sheets: moving parts between them, adding and resizing them, and
 * bringing older projects along.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/fabrication-sheets.test.jsx
 */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const active = vi.hoisted(() => ({ set: null }));
vi.mock("../src/contexts/index.js", () => ({
  useAppState: () => ({ setActiveAtom: active.set }),
  useRendering: () => ({ outdatedMesh: false }),
}));

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Atom from "../src/prototypes/atom.js";
import Molecule from "../src/molecules/molecule.js";
import FabricateFlow from "../src/components/secondary/FabricateFlow.jsx";
import EditorPanel from "../src/components/secondary/EditorPanel.jsx";
import GlobalVariables from "../src/js/globalvariables.js";
import {
  fabricationIsOpen,
  GCODE,
  openDesign,
  openFabrication,
} from "../src/molecules/fabrication.js";

let realCad;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = vi.fn();
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  GlobalVariables.undoCommandStack = [];
  GlobalVariables.cad = {
    rectangle: async (x) => ({
      geometry: `rectangle-${x}`,
      geometryType: "replicad.Shape3D",
      tags: [],
      bom: [],
    }),
    assembly: async (geometry) => ({ geometry, tags: [], bom: [] }),
    orient: async (parts) => [parts, [{ downwardFaceIndex: 0 }]],
    displayOrientation: async (parts) => parts,
    visExport: async (parts) => parts,
    findCopies: async (parts) => parts.map((_, i) => i),
    measureParts: async () => [],
  };
});

afterEach(() => {
  cleanup();
  GlobalVariables.cad = realCad;
});

const wire = (ap1ID, ap2ID, ap2Name = "geometry") => ({
  ...{ ap1ID, ap2ID, ap2Name },
});
const atom = (atomType, uniqueID, values) => ({
  ...{ atomType, uniqueID, x: 0.5, y: 0.5 },
  ...values,
});

const load = async (json) => {
  const top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize(json);
  await vi.waitFor(() => expect(top.status).toBe("ready"));
  return top;
};

/** Each part is a shape of its own, in one Assembly. */
const project = (parts) =>
  load({
    ...atom("Molecule", "project"),
    topLevel: true,
    unitsKey: "MM",
    allAtoms: [
      atom("Output", "output"),
      atom("Rectangle", "shape"),
      atom("Assembly", "all", {
        ioValues: parts.map((_, i) => ({
          name: `Shape ${i + 1}`,
          ioValue: null,
        })),
      }),
      ...parts.map(([id, madeBy, material]) =>
        atom("Part", id, {
          ioValues: Object.entries({
            "Made By": madeBy,
            "Item Name": id,
            Material: material,
          }).map(([name, ioValue]) => ({ name, ioValue })),
        }),
      ),
    ],
    allConnectors: [
      ...parts.flatMap(([id], i) => [
        wire("shape", id),
        wire(id, "all", `Shape ${i + 1}`),
      ]),
      wire("all", "output", "number or geometry"),
    ],
  });

const CABINET = [
  ["side", "Cut", "plywood"],
  ["shelf", "Cut", "plywood"],
  ["back", "Cut", "MDF"],
];
const named = (top, name) =>
  top.partsList().find((part) => part.BOMitemName === name);
/** The names of the parts on each sheet. */
const onSheets = (top) =>
  top.fabrication.sheets().map(({ pick }) =>
    top
      .partsList()
      .filter((part) => pick?.picks(part))
      .map((part) => part.BOMitemName)
      .sort(),
  );
/** Connect a part to what picks a sheet or file, and to nothing else. */
const moveTo = async (fabrication, part, pick) => {
  const from = fabrication.picks().filter((other) => other.picks(part));
  fabrication.connectPart(part, pick);
  for (const other of from) await fabrication.disconnectPart(part, other);
};
const undo = () => GlobalVariables.undoCommandStack.pop().undo();
const last = (list) => list[list.length - 1];

it("connects a part to another sheet too, takes it off, and undoes both", async () => {
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  expect(onSheets(top)).toEqual([["back"], ["shelf", "side"]]);
  const [mdf, ply] = fabrication.sheets();

  fabrication.connectPart(named(top, "side"), mdf.pick);
  expect(onSheets(top)).toEqual([
    ["back", "side"],
    ["shelf", "side"],
  ]);
  await vi.waitFor(() =>
    expect(mdf.pick.value?.geometry ?? []).toHaveLength(2),
  );
  await undo();
  expect(onSheets(top)).toEqual([["back"], ["shelf", "side"]]);

  await fabrication.disconnectPart(named(top, "side"), ply.pick);
  expect(onSheets(top)).toEqual([["back"], ["shelf"]]);
  // Back on its own material's sheet, nothing is left to remember
  fabrication.connectPart(named(top, "side"), ply.pick);
  expect(ply.pick.serialize()).not.toHaveProperty("skipped");
  expect(ply.pick.serialize()).not.toHaveProperty("added");
});

it("adds a sheet like the last one, and saves what is on it", async () => {
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  const { layout } = last(fabrication.sheets());
  layout.inputs.find((i) => i.name === "Sheet Width").setValue(600);
  const added = await fabrication.addSheet();
  expect(added.findIOValue("Sheet Width")).toBe(600);
  expect(added.findIOValue("Sheet Height")).toBe(1219);
  const { pick, files } = last(fabrication.sheets());
  expect(files[0].atomType).toBe("Gcode");
  await moveTo(fabrication, named(top, "shelf"), pick);
  await moveTo(fabrication, named(top, "back"), pick);
  expect(onSheets(top)).toEqual([[], ["side"], ["back", "shelf"]]);
  openDesign();

  const again = await load(JSON.parse(JSON.stringify(top.serialize())));
  expect(onSheets(again)).toEqual([[], ["side"], ["back", "shelf"]]);

  const names = GlobalVariables.undoCommandStack;
  GlobalVariables.topLevelMolecule = top;
  while (names.length > 1) await undo(); // both moves
  await undo();
  expect(fabrication.sheets()).toHaveLength(2);
});

it("deletes a sheet with all its atoms, and brings them back", async () => {
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  const count = fabrication.nodesOnTheScreen.length;
  fabrication.deleteSheet(fabrication.sheets()[0]);
  expect(fabrication.nodesOnTheScreen).toHaveLength(count - 4);
  expect(onSheets(top)).toEqual([["shelf", "side"]]);
  await undo();
  expect(fabrication.nodesOnTheScreen).toHaveLength(count);
  expect(onSheets(top)).toContainEqual(["back"]);
});

it("makes G-code or another kind of file from a sheet", async () => {
  await project(CABINET);
  const fabrication = await openFabrication();
  const file = () => fabrication.sheets()[0].files;
  const [gcode] = file();
  expect(fabrication.fileType(gcode)).toBe(GCODE);
  const svg = await fabrication.setFileType(gcode, "SVG");
  expect(file()).toEqual([svg]);
  expect(fabrication.fileType(svg)).toBe("SVG");
  expect(svg.partName).toBe(gcode.partName);
  await fabrication.setFileType(svg, "PDF");
  expect(file()).toEqual([svg]);
  await undo();
  expect(fabrication.fileType(svg)).toBe("SVG");
  await undo();
  expect(file().map((a) => a.atomType)).toEqual(["Gcode"]);
});

const PRINTS = [
  ["cap", "Print", "PLA"],
  ["foot", "Print", "TPU"],
  ["clip", "Print", "PLA"],
];
/** The names of the parts in each file to print. */
const inFiles = (top) =>
  top.fabrication
    .looseFiles()
    .map(({ pick }) =>
      top.fabrication
        .partsOf(pick)
        .map((part) => part.BOMitemName)
        .sort(),
    )
    .sort();

it("gives each part to print a file, until the user puts them together", async () => {
  const top = await project(PRINTS);
  const fabrication = await openFabrication();
  expect(inFiles(top)).toEqual([["cap"], ["clip"], ["foot"]]);
  const fileOf = (name) =>
    fabrication.looseFiles().find(({ pick }) => pick.picks(named(top, name)));
  expect(fileOf("cap").file.findIOValue("Part Name")).toBe("cap");

  await fabrication.setFileType(fileOf("cap").file, "STL");
  const group = fileOf("cap").pick;
  await moveTo(fabrication, named(top, "foot"), group);
  expect(inFiles(top)).toEqual([["cap", "foot"], ["clip"]]);
  // The next update doesn't take them apart, nor does saving
  await fabrication.syncChains();
  expect(inFiles(top)).toEqual([["cap", "foot"], ["clip"]]);
  const saved = JSON.parse(JSON.stringify(top.serialize()));

  // Its own file again is like the one it was in
  await fabrication.disconnectPart(named(top, "foot"), group);
  expect(inFiles(top)).toEqual([["cap"], ["clip"], ["foot"]]);
  expect(fabrication.fileType(fileOf("foot").file)).toBe("STL");
  // Its only file has to stay
  await fabrication.disconnectPart(named(top, "foot"), fileOf("foot").pick);
  await undo();
  expect(inFiles(top)).toEqual([["cap", "foot"], ["clip"]]);
  await undo();
  await undo();
  expect(inFiles(top)).toEqual([["cap"], ["clip"], ["foot"]]);
  expect(fabrication.fileType(fileOf("foot").file)).toBe("STEP");

  expect(inFiles(await load(saved))).toEqual([["cap", "foot"], ["clip"]]);
});

it("splits an older project's print files, with the settings they had", async () => {
  const top = await project(PRINTS);
  const fabrication = await openFabrication();
  // As older versions made them, one for each material
  fabrication.chains.splice(0).forEach((c) => fabrication.deleteChain(c));
  for (const material of ["PLA", "TPU"]) {
    const atoms = await fabrication.placeChain(
      { madeBy: "Print", material },
      ["PickParts", "Export"],
      `${material} parts`,
    );
    const made = fabrication.signature(atoms);
    fabrication.chains.push({ madeBy: "Print", material, atoms, made });
  }
  const [pla] = fabrication.looseFiles();
  await fabrication.setFileType(pla.file, "STL");

  await fabrication.syncChains();
  expect(inFiles(top)).toEqual([["cap"], ["clip"], ["foot"]]);
  const types = fabrication
    .looseFiles()
    .map(({ file }) => [
      file.findIOValue("Part Name"),
      fabrication.fileType(file),
    ])
    .sort();
  expect(types).toEqual([
    ["cap", "STL"],
    ["clip", "STL"],
    ["foot", "STEP"],
  ]);
  // And it stays that way
  const saved = JSON.stringify(fabrication.serialize());
  await fabrication.syncChains();
  expect(JSON.stringify(fabrication.serialize())).toBe(saved);
});

it("finishes a cut material that only had its parts picked", async () => {
  const top = await project([["cover", "Cut", "velvet"]]);
  const fabrication = await openFabrication();
  const [chain] = fabrication.chains;
  // As older versions left it
  chain.atoms
    .slice(1)
    .reverse()
    .forEach((id) => fabrication.atomById(id).deleteNode());
  chain.atoms = chain.atoms.slice(0, 1);
  chain.made = fabrication.signature(chain.atoms);
  expect(fabrication.sheets()).toEqual([]);
  await fabrication.syncChains();
  expect(onSheets(top)).toEqual([["cover"]]);
  expect(chain.atoms).toHaveLength(4);
  expect(fabrication.signature(chain.atoms)).toBe(chain.made);
});

const menu = vi.fn();
function show(top) {
  active.set = vi.fn();
  return render(
    <FabricateFlow
      project={top}
      windowSize={{ width: 1400, height: 850 }}
      setExpandedMenu={menu}
    />,
  );
}
const button = (name) => screen.getByRole("button", { name });
const press = (name) => act(async () => fireEvent.click(button(name)));
/** The settings the panel has for what is chosen. */
const setting = (atom, label) =>
  Object.values(atom.createInputParams(() => {})).find(
    (param) => param.label === label,
  );

it("has a bar for each part, layout and export, wired together", async () => {
  const top = await project([
    ...CABINET,
    ["foot", "Print", "TPU"],
    ["screw", "Buy", ""],
  ]);
  await openFabrication();
  const { container } = show(top);
  const bars = (column, text = ".fab-bar-name") =>
    [...container.querySelectorAll(".fab-bar")]
      .filter((bar) => bar.style.gridColumnStart === String(column))
      .map((bar) => bar.querySelector(text).textContent);
  expect(bars(1)).toEqual(["back", "shelf", "side", "foot"]);
  expect(bars(2)).toEqual(["2438 × 1219 mm", "2438 × 1219 mm"]);
  expect(bars(2, ".fab-bar-info")).toEqual(["MDF", "plywood"]);
  expect(bars(3)).toEqual(["MDF parts", "plywood parts", "foot"]);
  const wires = () => container.querySelectorAll(".fab-wires g");
  // Three parts to their layouts, two layouts and a part to their files
  expect(wires()).toHaveLength(6);

  // The export of a printed part is on its row, past the empty column
  const rowOf = (name) =>
    [...container.querySelectorAll(".fab-bar")]
      .filter((bar) => bar.textContent.includes(name))
      .map((bar) => bar.style.gridRowStart);
  expect(new Set(rowOf("foot")).size).toBe(1);

  // A click on a wire selects it, as on the Design canvas, and Delete takes
  // the part off
  const selected = () => container.querySelectorAll(".fab-wires .is-selected");
  const clickWire = () =>
    act(async () => fireEvent.click(container.querySelector(".fab-wire-hit")));
  const pressDelete = (on = document.body) =>
    act(async () => fireEvent.keyDown(on, { key: "Delete" }));
  await clickWire();
  expect(wires()).toHaveLength(6);
  expect(selected()).toHaveLength(1);
  await press("Layout plywood"); // selects that instead
  expect(selected()).toHaveLength(0);
  await clickWire();
  await pressDelete();
  expect(wires()).toHaveLength(5);
  expect(container.querySelectorAll(".fab-port.is-loose")).toHaveLength(1);
  await act(undo);
  expect(wires()).toHaveLength(6);
});

it("connects a part by clicking its connector, then a bar", async () => {
  const top = await project([...CABINET, ["foot", "Print", "TPU"]]);
  await openFabrication();
  show(top);
  await press("Connect side to a layout or export");
  // Not to the file of a part to print, nor to the layout it's on
  expect(screen.getAllByRole("button", { name: /^Put .* on / })).toHaveLength(
    1,
  );
  await press("Put side on Layout MDF");
  // It is on both
  expect(onSheets(top)).toEqual([
    ["back", "side"],
    ["shelf", "side"],
  ]);
  expect(button("Layout Mixed materials")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Put / })).toBeNull();
});

it("puts printed parts in one file, and takes them out again", async () => {
  const top = await project(PRINTS);
  await openFabrication();
  const { container } = show(top);
  const { fabrication } = top;
  await press(/× ?foot/);
  // Its only file has to stay
  expect(setting(fabrication, "Export: foot").disabled).toBe(true);
  expect(container.querySelectorAll(".fab-wire-hit")).toHaveLength(0);
  await press("Connect foot to a layout or export");
  await press("Put foot on Export cap");
  expect(inFiles(top)).toEqual([["cap", "foot"], ["clip"], ["foot"]]);
  expect(button("Export cap").textContent).toContain("cap + 1 more");

  // The panel can take it out of either
  expect(setting(fabrication, "Add To").options).toEqual([
    "Choose",
    "Export: clip",
    "New export",
  ]);
  await act(async () => setting(fabrication, "Export: foot").onChange(false));
  expect(inFiles(top)).toEqual([["cap", "foot"], ["clip"]]);
  expect(screen.queryByRole("button", { name: "Export foot" })).toBeNull();
  await act(async () => setting(fabrication, "Export: cap").onChange(false));
  await vi.waitFor(() =>
    expect(inFiles(top)).toEqual([["cap"], ["clip"], ["foot"]]),
  );
});

it("exports a part several times, such as in two materials", async () => {
  const top = await project([["foot", "Print", "TPU"]]);
  const fabrication = await openFabrication();
  const { container } = show(top);
  const files = () =>
    fabrication.looseFiles().map(({ file }) => file.findIOValue("Part Name"));
  await press("Connect foot to a layout or export");
  await press("Put foot in an export");
  expect(files()).toEqual(["foot", "foot 2"]);
  // The next update keeps both, and so does loading it again
  await act(() => fabrication.syncChains());
  expect(files()).toEqual(["foot", "foot 2"]);
  const saved = JSON.parse(JSON.stringify(top.serialize()));
  const again = await load(saved);
  expect(inFiles(again)).toEqual([["foot"], ["foot"]]);
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = fabrication;

  // Only the selected wire goes, with the file it leaves empty
  const hits = container.querySelectorAll(".fab-wire-hit");
  expect(hits).toHaveLength(2);
  await act(async () => fireEvent.click(hits[1]));
  expect(container.querySelectorAll(".fab-wires .is-selected")).toHaveLength(1);
  await act(async () => fireEvent.keyDown(document.body, { key: "Delete" }));
  expect(files()).toEqual(["foot"]);
  // The last one can't
  expect(container.querySelectorAll(".fab-wire-hit")).toHaveLength(0);
  await act(undo);
  await press("Delete export foot");
  expect(files()).toEqual(["foot 2"]);
});

it("connects a part by dragging it to a layout", async () => {
  const top = await project(CABINET);
  await openFabrication();
  show(top);
  const port = button("Connect side to a layout or export");
  port.setPointerCapture = () => {};
  const at = (element) => {
    const { left, top: y } = element.getBoundingClientRect();
    return { clientX: left + 9, clientY: y + 9 };
  };
  button("Layout MDF").scrollIntoView({ inline: "center" });
  const target = at(button("Layout MDF"));
  await act(async () => fireEvent.pointerDown(port, at(port)));
  await act(async () => fireEvent.pointerMove(port, target));
  await act(async () => fireEvent.pointerUp(port, target));
  fireEvent.click(port, { detail: 1 });
  expect(onSheets(top)).toEqual([
    ["back", "side"],
    ["shelf", "side"],
  ]);
  expect(screen.queryByRole("button", { name: /^Put / })).toBeNull();
});

it("shows a bar's settings in the panel, and it in the 3D view", async () => {
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  const { container } = show(top);
  const { layout } = fabrication.sheets()[1];
  // The size of its sheet comes first. Its color says that it's waiting, and
  // words do on hover.
  const bar = button("Layout plywood");
  const color = () =>
    bar.closest(".fab-bar").style.getPropertyValue("--fab-status");
  expect(bar.querySelector(".fab-bar-name").textContent).toMatch(
    /^\d+ × \d+ mm$/,
  );
  expect(bar.querySelector(".fab-bar-info").textContent).toBe("plywood");
  expect(bar.querySelector(".fab-bar-state").textContent).toBe("not computed");
  expect(color()).toBe(Atom.statusAsColor("waiting"));

  await press("Layout plywood");
  expect(active.set).toHaveBeenLastCalledWith(layout);
  expect(menu).toHaveBeenLastCalledWith("params");
  await act(async () => {
    layout.placements = [[], []];
    layout.setReady({ geometry: [], tags: [], bom: [], plane: null });
  });
  expect(button("Layout plywood").textContent).toContain("2 sheets");
  expect(color()).toBe("");
  // Again, or on the background, goes back to the design
  await press("Layout plywood");
  expect(active.set).toHaveBeenLastCalledWith(fabrication);
  expect(GlobalVariables.displayedAtom).not.toBe(layout);
  await press("Layout plywood");
  expect(GlobalVariables.displayedAtom).toBe(layout);
  await act(async () =>
    fireEvent.click(container.querySelector(".fab-scroll")),
  );
  expect(layout.selected).toBe(false);

  await press(/× ?side/);
  expect(fabrication.panelTitle).toBe("side");
  expect(setting(fabrication, "Layout: plywood").value).toBe(true);
  expect(setting(fabrication, "Add To").options).toEqual([
    "Choose",
    "Layout: MDF",
    "New export",
  ]);
});

it("changes the type of a file from its panel, and stays on it", async () => {
  const top = await project([...CABINET, ["foot", "Print", "TPU"]]);
  const fabrication = await openFabrication();
  show(top);
  await press("Export plywood parts");
  const file = () => fabrication.sheets()[1].files[0];
  expect(active.set).toHaveBeenLastCalledWith(file());
  await act(async () => setting(file(), "File Type").onChange("SVG"));
  await vi.waitFor(() => expect(file().atomType).toBe("Export"));
  await vi.waitFor(() => expect(active.set).toHaveBeenLastCalledWith(file()));
  expect(setting(file(), "File Type")).toMatchObject({ value: "SVG" });
  expect(setting(file(), "File Type").options).toContain(GCODE);
  // What is printed has no toolpaths
  const [printed] = fabrication.looseFiles();
  expect(setting(printed.file, "File Type").options).not.toContain(GCODE);
});

it("offers to compute the layout where a file waits for it", async () => {
  const top = await project([...CABINET, ["cover", "Cut", "linen"]]);
  const fabrication = await openFabrication();
  const labels = (atom) =>
    Object.values(atom.createInputParams(() => {})).map((p) => p.label);
  for (const { layout, files } of fabrication.sheets()) {
    expect(labels(files[0])).toContain("Compute Layout");
    vi.spyOn(layout, "computeValueButton").mockImplementation(() => {});
    setting(files[0], "Compute Layout").onClick();
    expect(layout.computeValueButton).toHaveBeenCalled();
  }

  const { layout, files } = fabrication
    .sheets()
    .find(({ files: [file] }) => file.atomType === "Gcode");
  layout.placements = [[]];
  layout.setReady({ geometry: [], tags: [], bom: [], plane: null });
  const params = Object.values(files[0].createInputParams(() => {}));
  expect(params[0].label).toBe("File Type");
  expect(params.at(-1)).toMatchObject({ type: "fileRow" }); // under the settings
  expect(labels(files[0])).not.toContain("Compute Layout");
});

it("has only the PDF of the parts list, with the parts in bars", async () => {
  const top = await project([...CABINET, ["screw", "Buy", ""]]);
  const fabrication = await openFabrication();
  expect(Object.keys(fabrication.createBom(() => {}))).toEqual([
    "Download as PDF",
  ]);
  expect(Object.keys(top.createBom(() => {})).length).toBeGreaterThan(1);
});

it("leaves parts with no material for the user to put on a layout", async () => {
  const top = await project([
    ["side", "Cut", ""],
    ["back", "Cut", ""],
  ]);
  const fabrication = await openFabrication();
  const { container } = show(top);
  expect(fabrication.sheets()).toHaveLength(0);
  expect(container.querySelectorAll(".fab-port.is-loose")).toHaveLength(2);
  await press("Add sheet to cut");
  await press("Connect side to a layout or export");
  await press("Put side on Layout Sheet");
  expect(onSheets(top)).toEqual([["side"]]);
  expect(container.querySelectorAll(".fab-port.is-loose")).toHaveLength(1);
  // It stays so when the design changes
  await act(() => fabrication.syncChains());
  expect(onSheets(top)).toEqual([["side"]]);
});

it("turns a part over from its panel, and keeps it so on another sheet", async () => {
  const normals = [
    [0, 0, -1],
    [0, 0, 1],
    [1, 0, 0],
    [-1, 0, 0],
  ];
  const faces = normals.map((normal, index) => ({
    ...{ index, normal, faceCount: 4 },
    size: index < 2 ? [200, 100, 19] : [200, 19, 100],
  }));
  const shown = vi.fn(async (shape) => ({ ...shape }));
  Object.assign(GlobalVariables.cad, {
    restingFaces: vi.fn(async () => faces),
    displayOrientation: shown,
    orient: async (shape) => [
      shape,
      shape.geometry.map(() => ({
        ...{ downwardFaceIndex: 0, faceCount: 4, faceNormal: normals[0] },
      })),
    ],
  });
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  show(top);
  await press(/× ?side/);
  await vi.waitFor(() =>
    expect(setting(fabrication, "Face Down")).toBeTruthy(),
  );
  expect(setting(fabrication, "Face Down")).toMatchObject({
    value: "Automatic",
    options: [
      "Automatic",
      "Opposite face",
      "200 × 19 mm side",
      "200 × 19 mm side (2)",
    ],
  });
  const used = () =>
    shown.mock.lastCall[1].map(({ downwardFaceIndex }) => downwardFaceIndex);

  await act(async () =>
    setting(fabrication, "Face Down").onChange("Opposite face"),
  );
  await vi.waitFor(() => expect(used().sort()).toEqual([0, 1]));
  expect(setting(fabrication, "Face Down").value).toBe("Opposite face");
  // The 3D view has just that part, as it lies
  await vi.waitFor(() =>
    expect(GlobalVariables.writeToDisplay.mock.lastCall[0].bom).toEqual([
      expect.objectContaining({ BOMitemName: "side" }),
    ]),
  );

  // It is saved, and goes with the part
  const { faces: saved } = JSON.parse(JSON.stringify(fabrication.serialize()));
  expect(Object.values(saved)).toEqual([
    { downwardFaceIndex: 1, faceCount: 4 },
  ]);
  shown.mockClear();
  await act(() =>
    moveTo(fabrication, named(top, "side"), fabrication.sheets()[0].pick),
  );
  await vi.waitFor(() =>
    expect(
      shown.mock.calls.some(
        ([, faces]) =>
          faces.length === 2 &&
          faces.some(({ downwardFaceIndex }) => downwardFaceIndex === 1),
      ),
    ).toBe(true),
  );
  await act(undo); // off one sheet
  await act(undo); // on the other
  await act(undo);
  await vi.waitFor(() =>
    expect(setting(fabrication, "Face Down").value).toBe("Automatic"),
  );
  expect(fabrication.serialize()).not.toHaveProperty("faces");
});

it("shows nothing for a layout or file that isn't ready", async () => {
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  const { container } = show(top);
  const { layout } = fabrication.sheets()[1];
  const drawn = () => GlobalVariables.writeToDisplay.mock.lastCall[0];
  for (const name of ["Layout plywood", "Export plywood parts"]) {
    await press(name);
    expect(drawn()).toBeNull();
  }
  await act(async () =>
    fireEvent.click(container.querySelector(".fab-scroll")),
  );
  expect(drawn()).toBe(top.value);

  await press("Layout plywood");
  const result = { geometry: [], tags: [], bom: [], plane: null };
  await act(async () => {
    layout.placements = [[]];
    layout.setReady(result);
  });
  expect(drawn()).toBe(result);
  // Nor once it has to be computed again
  await act(async () => layout.setWaiting());
  expect(drawn()).toBeNull();
});

it("exports parts to cut without a layout", async () => {
  const top = await project([...CABINET, ["foot", "Print", "TPU"]]);
  const fabrication = await openFabrication();
  const { container } = show(top);
  const exports = () =>
    fabrication
      .looseFiles()
      .filter((place) => fabrication.madeByOn(place) === "Cut")
      .map(({ file, pick }) => [
        file.findIOValue("Part Name"),
        fabrication.partsOf(pick).map((part) => part.BOMitemName),
      ]);
  await press("Add export to cut");
  expect(exports()).toEqual([["Cut parts", []]]);
  expect(button("Download Cut parts.svg").disabled).toBe(true);
  expect(button("Export Cut parts").textContent).toContain("no parts");

  // Parts to cut go in it, and are still laid flat
  await press("Connect side to a layout or export");
  await press("Put side on Export Cut parts");
  expect(exports()).toEqual([["Cut parts", ["side"]]]);
  expect(onSheets(top)).toEqual([["back"], ["shelf", "side"]]);
  await vi.waitFor(() =>
    expect(button("Download Cut parts.svg").disabled).toBe(false),
  );
  expect(fabrication.orientOf(named(top, "side")).atomType).toBe("CutOrient");
  await press(/× ?side/);
  expect(setting(fabrication, "Export: Cut parts").value).toBe(true);
  await act(async () =>
    setting(fabrication, "Layout: plywood").onChange(false),
  );
  expect(onSheets(top)).toEqual([["back"], ["shelf"]]);

  // Or in one step, with a name of its own. That is one step to undo, too.
  await press("Connect back to a layout or export");
  await press("Put back in an export");
  expect(exports()).toEqual([
    ["Cut parts", ["side"]],
    ["back", ["back"]],
  ]);
  await act(undo);
  expect(exports()).toEqual([["Cut parts", ["side"]]]);
  expect(onSheets(top)).toEqual([["back"], ["shelf"]]);

  // It can be deleted, and isn't somewhere to put a part to print
  await press("Connect foot to a layout or export");
  expect(screen.queryByRole("button", { name: /^Put foot on/ })).toBeNull();
  await press("Delete export Cut parts");
  expect(exports()).toEqual([]);
  expect(container.querySelectorAll(".fab-port.is-loose")).toHaveLength(1);
  await act(undo);
  await press("Export Cut parts");
  await act(async () => fireEvent.keyDown(document.body, { key: "Delete" }));
  expect(exports()).toEqual([]);
});

it("lays printed parts out on a sheet too", async () => {
  const top = await project([
    ["foot", "Print", "TPU"],
    ["foot", "Print", "TPU"],
    ["knob", "Print", "PLA"],
  ]);
  const fabrication = await openFabrication();
  show(top);
  const prints = () =>
    fabrication
      .looseFiles()
      .map(({ pick }) =>
        fabrication.partsOf(pick).map((part) => part.BOMitemName),
      )
      .sort();
  expect(prints()).toEqual([["foot"], ["knob"]]);
  await press("Add sheet to print");
  const [{ layout, pick, files }] = fabrication.sheets();
  expect(layout.findIOValue("Sheet Width")).toBe(220);
  expect(files[0].atomType).toBe("Export");

  // All the copies of its parts are on it
  for (const name of ["foot", "knob"]) {
    await press(`Connect ${name} to a layout or export`);
    await press(/^Put .* on Layout/);
    await press(`Delete export ${name}`); // it keeps its own until then
  }
  expect(prints()).toEqual([]);
  expect(onSheets(top)).toEqual([["foot", "knob"]]);
  await vi.waitFor(() => expect(pick.value?.geometry).toHaveLength(3));
  expect(pick.serialize().everyCopy).toBe(true);
  expect(fabrication.fileTypeParam(files[0]).options).not.toContain("G-code");

  // One can have a file of its own again
  await press("Connect knob to a layout or export");
  await press("Put knob in an export");
  expect(prints()).toEqual([["knob"]]);
  await act(undo);
  expect(prints()).toEqual([]);

  // So do all of them without the sheet, and undo brings it back
  await press(/^Delete layout/);
  await vi.waitFor(() => expect(prints()).toEqual([["foot"], ["knob"]]));
  await act(undo);
  expect(prints()).toEqual([]);
  expect(onSheets(top)).toEqual([["foot", "knob"]]);
});

it("groups printed parts in an export that was added", async () => {
  const top = await project([
    ["foot", "Print", "TPU"],
    ["knob", "Print", "PLA"],
  ]);
  const fabrication = await openFabrication();
  show(top);
  expect(
    screen.queryByRole("button", { name: "Delete export foot" }),
  ).toBeNull();
  await press("Add export to print");
  for (const name of ["foot", "knob"]) {
    await press(`Connect ${name} to a layout or export`);
    await press("Put " + name + " on Export Printed parts");
    await press(`Delete export ${name}`);
  }
  expect(fabrication.looseFiles()).toHaveLength(1);
  await press("Delete export Printed parts");
  await vi.waitFor(() => expect(fabrication.looseFiles()).toHaveLength(2));
});

it("folds its sections, which say what is in them", async () => {
  const top = await project([...CABINET, ["foot", "Print", "TPU"]]);
  await openFabrication();
  const { container } = show(top);
  const wires = () => container.querySelectorAll(".fab-wires g").length;
  expect(button("Cut (3)")).toBeTruthy();
  expect(button("Print (1)")).toBeTruthy();
  expect(wires()).toBe(6);

  await press("Layout plywood");
  await press("Cut parts");
  expect(button("Cut parts").getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("button", { name: "Layout plywood" })).toBeNull();
  expect(screen.getByText("2 layouts, 2 not computed")).toBeTruthy();
  expect(wires()).toBe(1);
  // Nothing that is out of sight can be deleted
  await act(async () => fireEvent.keyDown(document.body, { key: "Delete" }));
  expect(top.fabrication.sheets()).toHaveLength(2);

  await press("Cut (3)"); // going to it unfolds it
  expect(button("Layout plywood")).toBeTruthy();
  expect(wires()).toBe(6);
});

it("keeps Print in sight however many parts there are to cut", async () => {
  const many = Array.from({ length: 30 }, (_, i) => [
    ...[`board ${i}`, "Cut", "plywood"],
  ]);
  const prints = many.map((_, i) => [`clip ${i}`, "Print", "PLA"]);
  const top = await project([...many, ...prints]);
  await openFabrication();
  const { container } = show(top);
  const pane = container.querySelector(".fab-scroll");
  const box = (element) => element.getBoundingClientRect();
  const isInSight = (element) =>
    box(element).top >= box(pane).top - 1 &&
    box(element).bottom <= box(pane).bottom + 1;
  expect(pane.scrollHeight).toBeGreaterThan(pane.clientHeight * 2);
  expect(isInSight(button("Print (30)"))).toBe(true);
  expect(isInSight(button("Export clip 0"))).toBe(false);

  await press("Print (30)");
  await vi.waitFor(() => expect(isInSight(button("Export clip 0"))).toBe(true));
  // Both headings stay, one under the other, and neither covers a bar
  pane.scrollTo({ top: pane.scrollHeight, behavior: "instant" });
  const [cutHeading, printHeading] = [button("Cut (30)"), button("Print (30)")];
  expect(isInSight(cutHeading)).toBe(true);
  expect(box(printHeading).top).toBeGreaterThanOrEqual(box(cutHeading).bottom);
});

it("deletes the selected layout with the Delete key", async () => {
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  const { container } = show(top);
  const pressKey = (on, key) => act(async () => fireEvent.keyDown(on, { key }));
  await pressKey(document.body, "Delete"); // nothing is selected
  await press("Layout plywood");
  // Not from a field of the panel
  const field = document.body.appendChild(document.createElement("input"));
  await pressKey(field, "Backspace");
  field.remove();
  expect(fabrication.sheets()).toHaveLength(2);

  await pressKey(button("Layout plywood"), "Backspace");
  expect(onSheets(top)).toEqual([["back"]]);
  expect(container.querySelectorAll(".fab-port.is-loose")).toHaveLength(2);
  await act(undo);
  expect(fabrication.sheets()).toHaveLength(2);
});

it("labels a sheet with its parts' material, and warns if they differ", async () => {
  const top = await project([...CABINET, ["cleat", "Cut", ""]]);
  const fabrication = await openFabrication();
  show(top);
  const put = (name, at) =>
    act(() =>
      moveTo(fabrication, named(top, name), fabrication.sheets()[at].pick),
    );
  const info = (name) =>
    button(name).querySelector(".fab-bar-info").textContent;
  const isMixed = (name) =>
    button(name).closest(".fab-bar").classList.contains("is-mixed");

  // One with no material isn't a different one
  await put("cleat", 1);
  expect(info("Layout plywood")).toBe("plywood");
  expect(isMixed("Layout plywood")).toBe(false);

  await put("side", 0);
  expect(info("Layout Mixed materials")).toBe("Mixed materials");
  expect(isMixed("Layout Mixed materials")).toBe(true);
  expect(button("Layout Mixed materials").title).toMatch(
    /MDF, plywood|plywood, MDF/,
  );

  // With no materials at all there is nothing to label it with
  await press("Add sheet to cut");
  await put("cleat", 2);
  expect(info("Layout Sheet")).toBe("");
  expect(isMixed("Layout Sheet")).toBe(false);
});

it("downloads and sends files from their bars", async () => {
  const top = await project([...CABINET, ["foot", "Print", "TPU"]]);
  const fabrication = await openFabrication();
  const { container } = show(top);
  // Nothing to get until the layout is computed, which the icons say
  const waiting = button("Download plywood parts.gcode");
  expect(waiting.disabled).toBe(true);
  expect(waiting.title).toBe("Compute its layout to get this file");
  expect(button("Send plywood parts.gcode to Maslow").disabled).toBe(true);

  // Only G-code is for the machine
  const [{ file }] = fabrication.looseFiles();
  file.exportFile = vi.fn();
  await press("Download foot.step");
  expect(file.exportFile).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: /^Send foot/ })).toBeNull();

  const { layout, files } = fabrication.sheets()[1];
  const [gcode] = files;
  Object.assign(gcode, {
    ...{ status: "ready", gcodeGenerated: true, gcodeString: "G0" },
    gcodeFiles: [1, 2].map((sheet) => ({ sheet, sheetCount: 2, gcode: "G0" })),
    downloadAllGcode: vi.fn(),
  });
  await press("Layout MDF"); // draws the bars again
  await press("Download all 2 files");
  expect(gcode.downloadAllGcode).toHaveBeenCalledOnce();
  await press("Send all 2 files to Maslow");
  fireEvent.click(screen.getByRole("dialog"));
  // Neither changed what is chosen
  expect(fabrication.sheets()[0].layout.selected).toBe(true);
  expect(layout.selected).toBeFalsy();
  expect(container.querySelectorAll(".is-shown")).toHaveLength(1);

  // In the panel the pictures are under the settings
  layout.needsLayout = () => false;
  layout.computing = false;
  const params = Object.values(gcode.createInputParams(() => {}));
  const at = (test) => params.findIndex(test);
  const firstFile = at(({ type }) => type === "fileRow");
  expect(at(({ label }) => label === "File Type")).toBe(0);
  expect(firstFile).toBeGreaterThan(
    at(({ label }) => label === "Sort Direction"),
  );
});

it("shows a layout that failed in red", async () => {
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  show(top);
  await act(async () => fabrication.sheets()[1].layout.setError("No room"));
  const bar = button("Layout plywood");
  expect(bar.closest(".fab-bar").style.getPropertyValue("--fab-status")).toBe(
    "red",
  );
  expect(bar.querySelector(".fab-bar-state").textContent).toBe("failed");
  expect(bar.title).toContain("No room");
});

it("adds a layout and deletes one", async () => {
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  show(top);
  await press("Add sheet to cut");
  expect(button("Layout Sheet").textContent).toContain("no parts");
  await vi.waitFor(() =>
    expect(active.set).toHaveBeenLastCalledWith(fabrication.sheets()[2].layout),
  );
  await press("Delete layout Sheet");
  expect(fabrication.sheets()).toHaveLength(2);
  expect(active.set).toHaveBeenLastCalledWith(fabrication);
  const undoKey = () =>
    act(async () =>
      fireEvent.keyDown(document.body, { key: "z", metaKey: true }),
    );
  await undoKey();
  await vi.waitFor(() => expect(fabrication.sheets()).toHaveLength(3));
  await undoKey();
  await vi.waitFor(() => expect(fabrication.sheets()).toHaveLength(2));
});

it("says what to do when there is nothing to make", async () => {
  const top = await project([["screw", "Buy", ""]]);
  await openFabrication();
  expect(fabricationIsOpen()).toBe(true);
  show(top);
  expect(screen.getByText(/Nothing to cut or print yet/)).toBeTruthy();
});

it("names the panel after the chosen part", async () => {
  const top = await project(CABINET);
  const fabrication = await openFabrication();
  render(
    <EditorPanel
      panel={{ pane: {}, shown: true, tab: "params" }}
      activeAtom={fabrication}
    />,
  );
  expect(screen.getByRole("tab", { name: /Fabrication/ })).toBeTruthy();
  act(() => fabrication.choosePart(named(top, "side")));
  expect(screen.getByRole("tab", { name: /side/ })).toBeTruthy();
});
