/**
 * Run mode's "Change it": the project's inputs first, then its units, and one
 * button that puts every input back.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/run-params-order.test.jsx
 */
import React, { useEffect, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AppStateProvider, useAppState } from "../src/contexts/index.js";
import RunParams from "../src/components/secondary/RunParams.jsx";
// Load order matters: attachmentpoint first, or molecule.js hits a circular import.
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import {
  inputsChanged,
  restoreInputs,
  saveInputs,
} from "../src/js/savedInputs.js";

let top;
let flowCanvas;

beforeEach(() => {
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.undoCommandStack = [];
  GlobalVariables.currentAWSnode = {
    owner: "tester",
    repoName: "Couch",
    description: "A sofa bed. The Back_Angle slider folds the back down flat.",
  };

  // Placing atoms the way the user does needs the flow canvas. Run mode hides
  // it, which keeps the editor's Delete Selected button out of the panel.
  flowCanvas = document.createElement("div");
  flowCanvas.id = "flow-canvas";
  flowCanvas.style.display = "none";
  document.body.appendChild(flowCanvas);

  top = new Molecule({
    x: 0.5,
    y: 0.5,
    parent: null,
    uniqueID: GlobalVariables.generateUniqueID(),
    topLevel: true,
  });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
});

afterEach(() => {
  cleanup();
  flowCanvas.remove();
});

function addAtom(values) {
  return top.placeAtom(
    { uniqueID: GlobalVariables.generateUniqueID(), x: 0.5, y: 0.5, ...values },
    false,
  );
}

function Panel({ molecule }) {
  const { setActiveAtom } = useAppState();
  useEffect(() => setActiveAtom(molecule), [molecule]);
  const [saved] = useState(() =>
    saveInputs(molecule, molecule.createInputParams()),
  );
  return <RunParams id="run-params" saved={saved} />;
}

/** The panel's rows, top to bottom, as text */
function panelRows() {
  render(
    <AppStateProvider>
      <Panel molecule={top} />
    </AppStateProvider>,
  );
  const list = document.querySelector("#run-params .scp-list");
  return [...list.children].map((row) =>
    row.innerText.replace(/\s+/g, " ").trim(),
  );
}

it("lists the project's inputs, then its units", async () => {
  await addAtom({ atomType: "Export", name: "Export" });
  await addAtom({
    atomType: "Input",
    name: "Back_Angle",
    type: "range",
    min: 0,
    max: 113.9,
    value: 0,
  });

  const rows = panelRows();
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatch(/^Back_Angle:/);
  expect(rows[1]).toBe("Project Units: MM");
});

it("asks for an import input's file at the top of the panel", async () => {
  await addAtom({ atomType: "Export", name: "Export" });
  // No file saved with the project: a visitor has to pick one
  const profile = await addAtom({
    atomType: "Input",
    name: "Profile",
    type: "import",
  });
  expect(profile.needsFile()).toBe(true);

  const rows = panelRows();
  expect(rows[0]).toBe("Profile: Choose a SVG file to run this project.");
  expect(rows[1]).toBe("Import Profile");
  expect(rows[2]).toBe("Project Units: MM");
});

it("puts every input back with one button", async () => {
  await addAtom({ atomType: "Input", name: "Height", value: 300 });
  await addAtom({
    atomType: "Input",
    name: "Lean",
    type: "range",
    min: 0,
    max: 50,
    value: 10,
  });
  const values = () => top.inputs.map((input) => Number(input.value));
  panelRows();
  const reset = () => screen.getByRole("button", { name: "Reset" });
  expect(screen.getAllByRole("button", { name: "Reset" })).toHaveLength(1);
  expect(values()).toEqual([300, 10]);
  expect(reset().disabled).toBe(true);

  const height = document.querySelector("#run-params input:not([type=range])");
  fireEvent.focus(height);
  fireEvent.change(height, { target: { value: "420" } });
  fireEvent.blur(height);
  const lean = document.querySelector("#run-params input[type=range]");
  fireEvent.change(lean, { target: { value: "35" } });
  fireEvent.mouseUp(lean);
  expect(values()).toEqual([420, 35]);
  expect(reset().disabled).toBe(false);

  fireEvent.click(reset());
  expect(values()).toEqual([300, 10]);
  expect(reset().disabled).toBe(true);
  expect(height.value).toBe("300");
});

it("goes back to the project's own file, but not to having none", () => {
  const file = (fileName) => ({
    fileName,
    fileType: "SVG",
    isLocalFile: false,
    updateParentAPOptions: vi.fn(),
    loadAndPropagate: vi.fn(),
  });
  const [own, none] = [file("own.svg"), file(undefined)];
  const molecule = {
    inputs: [own, none].map((inputAtom) => ({
      options: { importType: true, inputAtom },
    })),
  };
  const saved = saveInputs(molecule, {});
  none.fileName = "theirs.svg";
  expect(inputsChanged({}, saved)).toBe(false);
  Object.assign(own, { fileName: "theirs.svg", isLocalFile: true });
  expect(inputsChanged({}, saved)).toBe(true);
  restoreInputs({}, saved);
  expect(own.fileName).toBe("own.svg");
  expect(own.isLocalFile).toBe(false);
  expect(own.loadAndPropagate).toHaveBeenCalledTimes(1);
  expect(none.fileName).toBe("theirs.svg");
});

it("says so when there is nothing to change", () => {
  expect(panelRows()).toEqual(["This project has nothing to change."]);
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
});
