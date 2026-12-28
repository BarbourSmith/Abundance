/**
 * Run mode's Controls panel lists the project's inputs first, right under its
 * title, then the project units, the export and download rows, and the
 * description last. The inputs used to come after the exports and the
 * description, so a slider could sit below the panel's fold unseen.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/run-params-order.test.jsx
 */
import React, { useEffect } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { AppStateProvider, useAppState } from "../src/contexts/index.js";
import RunParams from "../src/components/secondary/RunParams.jsx";
// Load order matters: attachmentpoint first, or molecule.js hits a circular import.
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";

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
  return (
    <RunParams
      id="run-params"
      contentCollapsed={false}
      setContentCollapsed={() => {}}
      closeMenu={() => {}}
    />
  );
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

it("lists the project's inputs first and the description last", async () => {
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
  expect(rows).toHaveLength(4);
  expect(rows[0]).toMatch(/^Back_Angle:/);
  expect(rows[1]).toBe("Project Units: MM");
  expect(rows[2]).toMatch(/^Export /);
  expect(rows[3]).toMatch(/^A sofa bed\./);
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
  expect(rows[3]).toMatch(/^Export /);
});
