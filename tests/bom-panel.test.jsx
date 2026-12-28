/**
 * The bill of materials panel beside the 3D view.
 */
import React, { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AppStateProvider, useAppState } from "../src/contexts/index.js";
import BomMenu from "../src/components/secondary/BomMenu.jsx";
// Load order matters: attachmentpoint first, or molecule.js hits a circular import.
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import Export from "../src/molecules/export.js";
import GlobalVariables from "../src/js/globalvariables.js";

afterEach(cleanup);

it("shows the project's list whatever is selected in Fabrication", () => {
  const project = Object.assign(Object.create(Molecule.prototype), {
    atomType: "Molecule",
    compiledBom: [
      { BOMitemName: "Screw", numberNeeded: 2, costUSD: 1, source: "" },
    ],
    nodesOnTheScreen: [],
  });
  const fabrication = { isFabrication: true, parent: project };
  render(
    <AppStateProvider>
      <Panel molecule={{ atomType: "FinishedDesign", parent: fabrication }} />
    </AppStateProvider>,
  );
  expect(screen.getByText(/Screw/)).toBeTruthy();
  // Each section is a card, with its total, and the rest is outside
  const card = screen.getByText("Buy", { selector: "h3" }).parentElement;
  expect(card.className).toBe("scp-section");
  expect(card.textContent).toContain("Total");
  expect(card.textContent).not.toContain("Download");
});

function Panel({ molecule }) {
  const { setActiveAtom } = useAppState();
  useEffect(() => setActiveAtom(molecule), [molecule]);
  return <BomMenu id="panel" contentCollapsed={false} closeMenu={() => {}} />;
}

it("shows a list compiled after another panel took over the molecule's callback", () => {
  const molecule = Object.assign(Object.create(Molecule.prototype), {
    atomType: "Molecule",
    compiledBom: [],
  });
  const page = () => (
    <AppStateProvider>
      <Panel molecule={molecule} />
    </AppStateProvider>
  );
  const { rerender } = render(page());
  expect(screen.queryByText("Download as PDF")).toBeNull();

  molecule.setInputChanged = () => {};
  molecule.compiledBom = [
    { BOMitemName: "M3 screw", numberNeeded: 4, costUSD: 0, source: "" },
  ];
  rerender(page());
  expect(screen.getByText("M3 screw")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Download as PDF" })).toBeTruthy();
});

it("has the files to download in Fabricate, and not in Design", () => {
  const pick = {
    atomType: "PickParts",
    isGroupChosen: true,
    madeBy: "Print",
    material: "PLA",
    inputs: [],
  };
  const file = Object.assign(Object.create(Export.prototype), {
    atomType: "Export",
    uniqueID: "print",
    partName: "PLA parts",
    status: "ready",
    value: "file",
    inputs: [{ connectors: [{ attachmentPoint1: { parentMolecule: pick } }] }],
    findIOValue: (name) => (name === "File Type" ? "STEP" : undefined),
    exportFile: vi.fn(),
    sendToRender: vi.fn(),
  });
  const part = { numberNeeded: 1, costUSD: 0, source: "" };
  const fabrication = {
    atomType: "Molecule",
    isFabrication: true,
    createBom: () => ({}),
    measureParts: async () => [],
    missingMaterials: () => [],
    disable() {},
    nodesOnTheScreen: [file],
    collectExportAndGcodeAtoms: Molecule.prototype.collectExportAndGcodeAtoms,
  };
  const project = Object.assign(Object.create(Molecule.prototype), {
    atomType: "Molecule",
    uniqueID: "project",
    nodesOnTheScreen: [fabrication],
    compiledBom: [
      { ...part, BOMitemName: "Cap", madeBy: "Print", material: "PLA" },
      { ...part, BOMitemName: "Base", madeBy: "Cut", material: "cork" },
    ],
    measureParts: async () => [],
    sendToRender: vi.fn(),
    disable() {},
  });
  fabrication.parent = project;
  const chosen = {
    atomType: "PickParts",
    selected: true,
    parent: fabrication,
    sendToRender: vi.fn(),
  };
  fabrication.nodesOnTheScreen.push(chosen);
  const { topLevelMolecule, currentMolecule } = GlobalVariables;
  GlobalVariables.topLevelMolecule = project;
  GlobalVariables.currentMolecule = fabrication;
  const page = (molecule) => (
    <AppStateProvider>
      <Panel molecule={molecule} />
    </AppStateProvider>
  );
  try {
    const { unmount } = render(page(chosen));
    const section = (name) =>
      screen.getByText(name, { selector: "h3" }).closest("section");
    const download = screen.getByRole("button", {
      name: "Download PLA parts.step",
    });
    expect(section("Print in PLA").contains(download)).toBe(true);
    fireEvent.click(download);
    expect(file.exportFile).toHaveBeenCalledOnce();
    expect(section("Cut from cork").textContent).toContain("No file yet");

    // Leaving the list shows the selected atom, not the previewed file
    fireEvent.click(
      screen.getByRole("button", { name: "Preview PLA parts.step" }),
    );
    expect(project.previewedFile()).toBe(file);
    unmount();
    expect(project.previewedFile()).toBeNull();
    expect(chosen.sendToRender).toHaveBeenCalledOnce();

    render(page(project));
    expect(screen.getByText("Cap")).toBeTruthy();
    expect(screen.queryByText("PLA parts.step")).toBeNull();
  } finally {
    Object.assign(GlobalVariables, { topLevelMolecule, currentMolecule });
  }
});
