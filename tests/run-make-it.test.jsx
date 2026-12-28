/**
 * Run mode's "Make it" panel: the parts list with the files to make each part.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/run-make-it.test.jsx
 */
import React, { useEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  LineSegments,
} from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppStateProvider, useAppState } from "../src/contexts/index.js";
// Load order matters: attachmentpoint first, or molecule.js hits a circular import.
import "../src/styles/global.css";
import "../src/styles/RunPanel.css";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import Gcode from "../src/molecules/gcode.js";
import Export from "../src/molecules/export.js";
import GlobalVariables from "../src/js/globalvariables.js";
import FileRow from "../src/components/secondary/FileRow.jsx";
import MakeMenu from "../src/components/secondary/MakeMenu.jsx";
import { sectionPickedFor } from "../src/js/fileSection.js";
import { toolpathPicture } from "../src/js/toolpathPicture.js";

const from = (...sources) => [
  {
    name: "geometry",
    connectors: sources.map((parentMolecule) => ({
      attachmentPoint1: { parentMolecule },
    })),
    getState: () => ({ status: "ready" }),
  },
];
const pick = (madeBy, material) => ({
  atomType: "PickParts",
  isGroupChosen: true,
  madeBy,
  material,
  inputs: [],
});
const named = (name, madeBy, material) => ({
  atomType: "PickParts",
  byName: true,
  namedPart: { name, madeBy, material },
  inputs: [],
});
const file = (type, id, partName, source, values = {}) =>
  Object.assign(Object.create(type.prototype), {
    atomType: type === Gcode ? "Gcode" : "Export",
    uniqueID: id,
    partName,
    status: "ready",
    inputs: from(source),
    findIOValue: (name) => values[name],
  });

const paths = (points, name = "path_layer0") => {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
  const lines = new LineSegments(geometry);
  lines.name = name;
  return new Group().add(lines);
};

const PLYWOOD = { BOMitemName: "Side", madeBy: "Cut", material: "plywood" };
const item = (values) => ({
  numberNeeded: 1,
  costUSD: 0,
  source: "",
  ...values,
});

/** A project with some parts and some files. */
const project = ({ parts = [], files = [], readme = [], fabrication } = {}) =>
  Object.assign(Object.create(Molecule.prototype), {
    atomType: "Molecule",
    uniqueID: "project",
    unitsKey: "MM",
    nodesOnTheScreen: fabrication ? [...files, fabrication] : files,
    compiledBom: parts.map(item),
    compiledReadme: readme.map((readMeText) => ({ readMeText })),
    measureParts: async () => [],
    sendToRender: vi.fn(),
    disable() {}, // when another becomes the open project
  });

/** Cut files for two sheets. */
const cutFiles = (source) => {
  const layout = {
    atomType: "CutLayout",
    needsLayout: () => false,
    inputs: from(source),
    findIOValue: (name) =>
      ({ "Sheet Width": 2440, "Sheet Height": 1220 })[name],
  };
  const atom = file(Gcode, "cut", "plywood parts", layout, { "Tool Size": 6 });
  return Object.assign(atom, {
    gcodeGenerated: true,
    gcodeFiles: [1, 2].map((sheet) => ({ sheet, sheetCount: 2, gcode: "" })),
    gcodeString: "G0",
    previewSheet: 1,
    gcodePreviewGroups: new Map(
      [1, 2].map((sheet) => [sheet, paths([0, 0, -1, 100, 0, -1])]),
    ),
    sendToRender: vi.fn(),
  });
};

function Panel({ molecule, ...props }) {
  const { setActiveAtom } = useAppState();
  useEffect(() => setActiveAtom(molecule), [molecule]);
  return <MakeMenu id="panel" {...props} />;
}
const show = (molecule, props) => {
  GlobalVariables.topLevelMolecule = molecule;
  return render(
    <AppStateProvider>
      <Panel molecule={molecule} {...props} />
    </AppStateProvider>,
  );
};
const card = (title) =>
  screen.getByText(title, { selector: "h3" }).closest("section");

let before;
beforeEach(() => {
  before = GlobalVariables.topLevelMolecule;
});
afterEach(() => {
  cleanup();
  GlobalVariables.topLevelMolecule = before;
});

it("finds the section a file's parts are in", () => {
  const through = (source) => ({ atomType: "CutOrient", inputs: from(source) });
  const section = (...sources) =>
    sectionPickedFor({ inputs: from(...sources) });
  expect(section(through(pick("Cut", "plywood")))).toBe("Cut from plywood");
  expect(section(named("Foot", "Print", "PLA"))).toBe("Print in PLA");
  expect(section(named("Foot", "Print", "PLA"), pick("Print", "PLA"))).toBe(
    "Print in PLA",
  );
  // Parts of two materials, or not from a Pick Parts atom
  expect(section(pick("Cut", "MDF"), pick("Cut", "plywood"))).toBeNull();
  expect(section({ atomType: "Extrude", inputs: from() })).toBeNull();
});

it("puts each file with its material, and the others and the readme last", () => {
  show(
    project({
      parts: [
        { BOMitemName: "Screw", costUSD: 2 },
        PLYWOOD,
        { BOMitemName: "Foot", madeBy: "Print", material: "PLA" },
      ],
      files: [
        cutFiles(pick("Cut", "plywood")),
        file(Export, "feet", "PLA parts", pick("Print", "PLA"), {
          "File Type": "STL",
        }),
        file(Export, "all", "Stool", undefined, { "File Type": "STEP" }),
      ],
      readme: ["Glue the sides first."],
    }),
  );
  const titles = screen
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);
  expect(titles).toEqual([
    "Buy",
    "Cut from plywood",
    "Print in PLA",
    "Other files",
    "Put it together",
  ]);
  const cut = card("Cut from plywood").textContent;
  expect(cut).toContain("2 sheets of 2440 × 1220 mm, 6 mm tool");
  expect(cut).toContain("plywood parts-sheet-1.gcode");
  expect(cut).toContain("plywood parts-sheet-2.gcode");
  expect(card("Print in PLA").textContent).toContain("PLA parts.stl");
  expect(card("Other files").textContent).toContain("Stool.step");
  expect(card("Put it together").textContent).toContain(
    "Glue the sides first.",
  );
});

it("shows the sheet whose picture is clicked, then the model again", () => {
  const cut = cutFiles(pick("Cut", "plywood"));
  const top = project({ parts: [PLYWOOD], files: [cut] });
  const { unmount } = show(top);
  const pictures = () => screen.getAllByRole("button", { name: /^Show what/ });
  expect(pictures()).toHaveLength(2);

  fireEvent.click(pictures()[1]);
  expect(cut.previewSheet).toBe(2);
  expect(cut.sendToRender).toHaveBeenCalledTimes(1);
  expect(top.sendToRender).not.toHaveBeenCalled();
  // The other sheet takes its place
  GlobalVariables.displayedAtom = cut;
  fireEvent.click(pictures()[0]);
  expect(cut.previewSheet).toBe(1);
  expect(cut._isPreviewing).toBe(true);
  expect(top.sendToRender).not.toHaveBeenCalled();
  // Leaving for "Change it" goes back to the model
  unmount();
  expect(top.sendToRender).toHaveBeenCalledTimes(1);
  expect(cut._isPreviewing).toBe(false);
  GlobalVariables.displayedAtom = null;
});

it("has an eye on each sheet that shows it, then the model again", () => {
  const cut = cutFiles(pick("Cut", "plywood"));
  const top = project({ parts: [PLYWOOD], files: [cut] });
  show(top);
  const eyes = () => screen.getAllByRole("button", { name: /^Preview / });
  expect(eyes()).toHaveLength(2);
  eyes().forEach((eye) =>
    expect(getComputedStyle(eye).display).not.toBe("none"),
  );

  fireEvent.click(eyes()[1]);
  expect(cut.previewSheet).toBe(2);
  expect(cut._isPreviewing).toBe(true);
  expect(eyes()[1].getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(eyes()[1]);
  expect(top.sendToRender).toHaveBeenCalledTimes(1);
  expect(cut._isPreviewing).toBe(false);
});

it("shows no sheet as open once the view is back on the model", () => {
  const cut = cutFiles(pick("Cut", "plywood"));
  const molecule = project({ parts: [PLYWOOD], files: [cut] });
  show(molecule);
  const pressed = () =>
    screen
      .getAllByRole("button", { name: /^Show what/ })
      .map((picture) => picture.getAttribute("aria-pressed"));
  fireEvent.click(screen.getAllByRole("button", { name: /^Show what/ })[1]);
  expect(pressed()).toEqual(["false", "true"]);
  expect(molecule.previewedFile()).toBe(cut);
  // "Back to the model"
  act(() => molecule.stopPreview());
  expect(pressed()).toEqual(["false", "false"]);
  expect(molecule.previewedFile()).toBeNull();
});

it("asks for a layout by the material that waits for one", () => {
  const computeValueButton = vi.fn();
  const layout = {
    atomType: "CutLayout",
    needsLayout: () => true,
    computeValueButton,
    inputs: from(pick("Cut", "plywood")),
  };
  const cut = file(Gcode, "cut", "Sides", layout);
  show(project({ parts: [PLYWOOD], files: [cut] }));
  const { textContent } = card("Cut from plywood");
  expect(textContent).toContain("Arrange the parts on sheets");
  expect(textContent).not.toContain(".gcode"); // there is no file yet
  fireEvent.click(screen.getByRole("button", { name: "Compute Layout" }));
  expect(computeValueButton).toHaveBeenCalled();

  // With no material to say which files they are, their name does
  cleanup();
  layout.inputs = [];
  show(project({ files: [cut] }));
  expect(card("Files").textContent).toContain("Sides: Arrange the parts");
});

it("only tells the owner what is missing", () => {
  const parts = [
    PLYWOOD,
    { BOMitemName: "Cover", madeBy: "Cut", material: "" },
  ];
  const fabrication = {
    atomType: "Molecule",
    isFabrication: true,
    nodesOnTheScreen: [],
    missingMaterials: () => [PLYWOOD],
  };
  const { container } = show(project({ parts, fabrication }));
  expect(container.textContent).not.toMatch(/No material|Not in Fab|no file/);

  cleanup();
  show(project({ parts, fabrication }), { isOwner: true });
  expect(screen.getByText("No material set: Cover")).toBeTruthy();
  expect(screen.getByText("Not in Fabrication: plywood")).toBeTruthy();
  expect(card("Cut from plywood").textContent).toContain(
    "Add one in Fabricate",
  );
});

it("says so when there is nothing to make", () => {
  show(project());
  expect(screen.getByText(/no parts list or files yet/)).toBeTruthy();
});

it("updates when a file gets ready", async () => {
  const cut = cutFiles(pick("Cut", "plywood"));
  cut.status = "processing";
  show(project({ parts: [PLYWOOD], files: [cut] }));
  expect(screen.getByText("Getting the cut files ready…")).toBeTruthy();
  cut.status = "ready";
  window.dispatchEvent(
    new CustomEvent("observable-entity-changed", {
      detail: { uniqueID: "cut" },
    }),
  );
  expect(await screen.findByText("plywood parts-sheet-1.gcode")).toBeTruthy();
});

it("shows the pictures in the G-code atom's own panel too", () => {
  const cut = cutFiles(pick("Cut", "plywood"));
  const showRows = () => {
    cleanup();
    const rows = Object.entries(cut.createFileParams("plywood parts"));
    render(rows.map(([key, row]) => <FileRow key={key} config={row} />));
  };
  showRows();
  const pictures = () =>
    screen.queryAllByRole("button", { name: /^Show what/ });
  expect(pictures()).toHaveLength(2);
  // There, clicking one picks the sheet the 3D view shows
  fireEvent.click(pictures()[1]);
  expect(cut.previewSheet).toBe(2);
  showRows();
  expect(pictures()[1].getAttribute("aria-pressed")).toBe("true");
  // With only one there's nothing to pick
  cut.gcodeFiles = cut.gcodeFiles.slice(0, 1);
  showRows();
  expect(document.querySelectorAll(".file-row-picture")).toHaveLength(1);
  expect(pictures()).toHaveLength(0);
});

it("draws what is cut from a sheet, each line once", () => {
  // Two passes of one line, and a move that cuts nothing
  const toolpaths = paths([-50, 0, -1, 50, 0, -1, -50, 0, -2, 50, 0, -2]);
  toolpaths.add(...paths([0, 0, 5, 50, 25, 5], "rapid_layer0").children);
  const picture = toolpathPicture(toolpaths, [100, 50]);
  expect(picture.viewBox).toEqual([0, 0, 500, 250]);
  expect(picture.path).toBe("M0 125L500 125");
  expect(toolpathPicture(new Group(), [100, 50])).toBeNull();
});
