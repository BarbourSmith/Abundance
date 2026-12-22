/**
 * The marks Collaborate draws on changed atoms, which must not stay on the
 * project once it's back in the editor.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/change-marks.test.js
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { TOP } from "../src/js/atomChanges.js";
import { drawMarkedAtoms } from "../src/js/changeMarks.js";

const GREEN = "#a1f908";
let realCad;
let top;
let curves; // the color of each wire drawn

beforeEach(async () => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  const c = canvas.getContext("2d");
  GlobalVariables.c = c;
  curves = [];
  vi.spyOn(c, "bezierCurveTo").mockImplementation(() =>
    curves.push(c.strokeStyle),
  );
  GlobalVariables.writeToDisplay = vi.fn();
  GlobalVariables.cad = { _pendingCalls: [], cancelAll: vi.fn() };
  top = new Molecule({ owner: "tester", repoName: "Box" });
  GlobalVariables.topLevelMolecule = top;
  await top.deserialize({
    uniqueID: "id-1",
    topLevel: true,
    allAtoms: [
      { atomType: "Output", uniqueID: "out", x: 0.9, y: 0.5 },
      { atomType: "Circle", uniqueID: "c", x: 0.5, y: 0.5 },
    ],
    allConnectors: [
      { ap1ID: "c", ap2ID: "out", ap2Name: "number or geometry" },
    ],
  });
  GlobalVariables.currentMolecule = top;
});

afterEach(() => {
  GlobalVariables.cad = realCad;
  GlobalVariables.topLevelMolecule = null;
  GlobalVariables.currentMolecule = null;
  vi.restoreAllMocks();
});

it("draws a changed atom's wires in green, only while it's marked", () => {
  const changes = {
    states: new Map([["c", "changed"]]),
    removedAtoms: [],
    removedWires: [],
  };
  drawMarkedAtoms(top, { molecules: new Map([[TOP, changes]]) });
  expect(curves.length).toBeGreaterThan(0);
  expect(new Set(curves)).toEqual(new Set([GREEN]));

  // As the editor draws them
  curves.length = 0;
  top.nodesOnTheScreen.forEach((atom) => atom.update());
  expect(curves.length).toBeGreaterThan(0);
  expect(curves).not.toContain(GREEN);
});
