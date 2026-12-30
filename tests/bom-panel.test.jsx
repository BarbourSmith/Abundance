/**
 * The bill of materials panel beside the 3D view.
 */
import React, { useEffect } from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AppStateProvider, useAppState } from "../src/contexts/index.js";
import BomMenu from "../src/components/secondary/BomMenu.jsx";
// Load order matters: attachmentpoint first, or molecule.js hits a circular import.
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";

afterEach(cleanup);

it("shows the project's list whatever is selected in Fabrication", () => {
  const project = Object.assign(Object.create(Molecule.prototype), {
    atomType: "Molecule",
    compiledBom: [
      { BOMitemName: "Screw", numberNeeded: 2, costUSD: 1, source: "" },
    ],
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
