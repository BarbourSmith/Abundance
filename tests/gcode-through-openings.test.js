/**
 * An opening that goes all the way through a part only needs its edge cut: the
 * piece inside drops out. A G-code atom used to clear some of them out like
 * pockets as well, which on a large opening is hours of extra cutting.
 *
 * Kiri:Moto's roughing pass skips an opening at each depth if its outline there
 * is the same as at the bottom of the part. It allowed the two areas to differ
 * by only 0.05 mm². The mesh of a wall that curves along a spline isn't quite
 * vertical, so its outline shifts by a few hundredths of a millimetre with
 * depth, and all the way around an opening that adds up to more. Round holes
 * and straight sides mesh to vertical walls, so they were never affected.
 *
 * public/worker.js is changed to skip an opening unless part of it is closed
 * further down, by a ledge or a floor wide enough to be real. This fails if a
 * newer Kiri:Moto is dropped in without that change.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/gcode-through-openings.test.js
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Load the atom classes in the app's order; gcode.js alone hits an import cycle.
import "../src/prototypes/attachmentpoint.js";
import "../src/molecules/molecule.js";
import Gcode from "../src/molecules/gcode.js";
import GlobalVariables from "../src/js/globalvariables.js";
import * as worker from "../src/worker/worker.ts";
import { executeCode } from "../src/worker/code.ts";

const context = { project: `gcode-through-openings-${Date.now()}` };

/** mm. Pockets and ledges are halfway down the plate. */
const THICKNESS = 12;
const POCKET_DEPTH = 6;

/** Where each cutout is along the plate, in mm. */
const THROUGH = -90;
const POCKET = 0;
const LEDGE = 90;

/**
 * A plate with three cutouts whose sides are splines: one that goes all the
 * way through, a pocket, and one that goes all the way through with a 10 mm
 * wide ledge around it.
 */
const plateCode = `function run() {
  const outline = (a, b, x) => {
    const point = (i) => {
      const angle = (2 * Math.PI * i) / 10;
      const r = 1 + 0.12 * Math.cos(3 * angle);
      return [x + a * r * Math.cos(angle), b * r * Math.sin(angle)];
    };
    let pen = replicad.draw(point(0));
    for (let i = 1; i <= 10; i++) pen = pen.smoothSplineTo(point(i % 10));
    return pen.close();
  };
  const cut = (plate, drawing, depth) =>
    plate.cut(
      drawing.sketchOnPlane("XY", ${THICKNESS} - depth).extrude(depth + 1),
    );
  let plate = replicad
    .drawRectangle(280, 100)
    .sketchOnPlane("XY")
    .extrude(${THICKNESS});
  plate = cut(plate, outline(35, 30, ${THROUGH}), ${THICKNESS + 1});
  plate = cut(plate, outline(35, 30, ${POCKET}), ${POCKET_DEPTH});
  plate = cut(plate, outline(35, 30, ${LEDGE}), ${POCKET_DEPTH});
  return cut(plate, outline(25, 20, ${LEDGE}), ${THICKNESS + 1});
}`;

/** The level cuts in a G-code file: the pass each is in, its X, and its depth. */
function levelCuts(gcode) {
  const cuts = [];
  let pass = null;
  let [x, z] = [0, 0];
  for (const line of gcode.split("\n")) {
    const starting = /^; starting (\w+) op/.exec(line);
    if (starting) pass = starting[1];
    if (!/^G[01] /.test(line)) continue;
    const nextX = Number(/X(-?[\d.]+)/.exec(line)?.[1] ?? x);
    const nextZ = Number(/Z(-?[\d.]+)/.exec(line)?.[1] ?? z);
    if (line.startsWith("G1") && nextZ === z && z < 0) {
      cuts.push({ pass, x: nextX, depth: -z });
    }
    [x, z] = [nextX, nextZ];
  }
  return cuts;
}

describe("G-code for openings with curved sides", () => {
  const realCad = GlobalVariables.cad;
  // Set directly: the topLevelMolecule setter disables the molecule it replaces
  const realTopLevel = GlobalVariables._topLevelMolecule;
  let cuts;

  /** How deep `pass` cuts at the cutout centred on `x`; empty if it doesn't. */
  const depths = (pass, x) => [
    ...new Set(
      cuts
        .filter((cut) => cut.pass === pass && Math.abs(cut.x - x) < 44)
        .map((cut) => cut.depth),
    ),
  ];

  beforeAll(async () => {
    await worker.started;
    await import("../KirimotoUpdate.js");
    GlobalVariables.cad = worker;
    GlobalVariables._topLevelMolecule = { unitsKey: "MM" };

    const plate = await executeCode(plateCode, {}, context, 1, "MM", "plate");
    const atom = new Gcode({
      x: 0.5,
      y: 0.5,
      uniqueID: "gcode-through-openings",
      ioValues: [
        { name: "Tool Size", ioValue: 5 },
        { name: "Passes", ioValue: 4 },
        { name: "Cut Through", ioValue: 1 },
      ],
    });
    atom.getContext = () => context;
    const [gcode] = await atom._generatePartsGcode([plate]);
    cuts = levelCuts(gcode);
  }, 120000);

  afterAll(() => {
    GlobalVariables.cad = realCad;
    GlobalVariables._topLevelMolecule = realTopLevel;
  });

  it("cuts only the edge of an opening that goes all the way through", () => {
    expect(depths("rough", THROUGH)).toEqual([]);
    // Four passes, the last 1 mm below the part
    const profile = depths("outline", THROUGH);
    expect(profile).toHaveLength(4);
    expect(Math.max(...profile)).toBeCloseTo(THICKNESS + 1, 1);
  });

  it("clears out a pocket down to its floor", () => {
    expect(Math.max(...depths("rough", POCKET))).toBeCloseTo(POCKET_DEPTH, 1);
  });

  it("clears an opening down to a ledge, and only cuts its edge below that", () => {
    expect(Math.max(...depths("rough", LEDGE))).toBeCloseTo(POCKET_DEPTH, 1);
    expect(Math.max(...depths("outline", LEDGE))).toBeCloseTo(THICKNESS + 1, 1);
  });
});
