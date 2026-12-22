/**
 * Cut Layout on the plywood of a work cart: 8 arm layers and 4 drawer fronts,
 * 18 mm thick, on 1114.4 x 818.1 mm offcuts. On the live site this layout
 * came back as 2 sheets with all 12 parts placed and one arm layer lying
 * across two to four others.
 *
 * Two things went wrong, and both are checked here against the real parts and
 * the real nesting engine:
 * - Cut Layout could not find the face a part lies on once Cut Orient had
 *   turned the part, and nested an approximate outline instead.
 * - On those outlines the engine places a part on top of others in about one
 *   layout in a hundred, and such a layout scores best.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/cutlayout-no-overlap.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as replicad from "replicad";

import { extrude, move, rotate } from "../src/worker/actions";
import {
  displayLayout,
  layout,
  orient,
  prepShapesForLayout,
} from "../src/worker/cutlayout";
import { RequestContext } from "../src/worker/geometryProvider";
import { difference, fusion } from "../src/worker/interaction";
import { circle, rectangle } from "../src/worker/shapes";
import * as util from "../src/worker/util";
import { assemblyOf, flattenAssembly, init } from "../src/worker/util";

const PLY = 18;

/**
 * One layer of a pull-out arm, modelled standing up: a 758.9 x 176.4 body, a
 * block at one end that stands 25 above it, and a 45 degree gusset between
 * the two that stops 1 short of the block's top. Overall 758.9 x 201.4.
 */
async function armLayer(context: RequestContext) {
  const body = await move(
    await rectangle(758.9, 176.4, context),
    -290.55,
    89.2,
    0,
    context,
  );
  const block = await move(
    await rectangle(76.2, 52.4, context),
    50.8,
    176.2,
    0,
    context,
  );
  const side = 24 * Math.SQRT2;
  const gusset = await move(
    await rotate(await rectangle(side, side, context), 0, 0, 45, context),
    12.7,
    177.4,
    0,
    context,
  );
  const outline = await fusion([body, block, gusset], true, context);
  return rotate(await extrude(outline, PLY, context), 90, 0, 0, context);
}

/** What the arm layer's flat outline encloses: body, block and gusset. */
const ARM_AREA = 758.9 * 176.4 + 76.2 * 25 + (24 * 24) / 2;

/** A 627.4 x 114.625 drawer front with a finger slot through it. */
async function drawerFront(context: RequestContext) {
  const slot = await fusion(
    [
      await move(
        await rectangle(95.25, 31.75, context),
        0,
        27.3125,
        0,
        context,
      ),
      await move(await circle(31.75, context), -47.625, 27.3125, 0, context),
      await move(await circle(31.75, context), 47.625, 27.3125, 0, context),
    ],
    true,
    context,
  );
  const face = await difference(
    await rectangle(627.4, 114.625, context),
    slot,
    context,
  );
  return move(
    await rotate(await extrude(face, PLY, context), 90, 0, 0, context),
    0,
    PLY,
    60.3125,
    context,
  );
}

/** The parts where the cart has them: four arms of two layers, four fronts. */
async function cartParts(context: RequestContext) {
  const corners: [number, number, number][] = [
    [-30, 660.4, -355.6],
    [150, -660.4, 355.6],
    [30, 660.4, 355.6],
    [-150, -660.4, -355.6],
  ];
  const arms = [];
  for (const [angle, x, y] of corners) {
    const layers = [];
    for (let k = 0; k < 2; k++) {
      let layer = await armLayer(context);
      layer = await move(layer, 254, PLY * k, 0, context);
      layer = await rotate(layer, 0, 0, angle, context);
      layers.push(await move(layer, x, y, 718, context));
    }
    arms.push(assemblyOf(layers));
  }
  const fronts = [];
  for (let i = 0; i < 4; i++) {
    fronts.push(
      await move(
        await drawerFront(context),
        (i % 2) * 640 - 320,
        -400,
        Math.floor(i / 2) * 130 + 100,
        context,
      ),
    );
  }
  return assemblyOf([assemblyOf(arms), assemblyOf(fronts)]);
}

function areaOf(outline: { x: number; y: number }[]): number {
  let twice = 0;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    twice += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twice) / 2;
}

/** The pairs of laid-out parts that share material, as check_interference finds them. */
async function overlappingParts(laidOut: any, context: RequestContext) {
  const parts = [];
  for (const leaf of flattenAssembly(laidOut)) {
    const shape = (await util.geometryProvider!.get(
      leaf.geometry,
      context,
    )) as replicad.Shape3D;
    parts.push({ shape, bounds: shape.boundingBox.bounds });
  }
  const pairs: { a: number; b: number; volume: number }[] = [];
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i];
      const b = parts[j];
      const apart = [0, 1, 2].some(
        (k) =>
          a.bounds[1][k] <= b.bounds[0][k] || b.bounds[1][k] <= a.bounds[0][k],
      );
      if (apart) continue;
      const volume = replicad.measureVolume(
        (a.shape.clone() as any).intersect(b.shape.clone()),
      );
      if (volume > 1) {
        pairs.push({ a: i, b: j, volume });
      }
    }
  }
  return pairs;
}

describe("cut layout of the work cart's plywood", () => {
  beforeAll(async () => {
    await init();
  });

  it("nests the outline of the face each part lies on, after Cut Orient has turned it", async () => {
    const context: RequestContext = {
      project: `cutlayout-no-overlap-outline-${Date.now()}`,
    };
    const [oriented] = await orient(
      await cartParts(context),
      { units: "MM" },
      context,
    );
    const [, shapes] = await prepShapesForLayout(oriented, context);
    expect(shapes).toHaveLength(12);

    // The arm layers stand at 30 degree angles in the cart, so laying them
    // flat leaves their faces a rounding error off level. Their outline is
    // still that of the face: the step and the gusset, not a wrap around them
    // (which encloses about 8,500 mm2 more).
    for (const { shape } of shapes.slice(0, 8)) {
      expect(areaOf(shape)).toBeCloseTo(ARM_AREA, 0);
      const xs = shape.map((p: { x: number }) => p.x);
      const ys = shape.map((p: { y: number }) => p.y);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(201.4, 2);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(758.9, 2);
    }
    // Identical parts get identical outlines, so the engine works out how
    // they fit against each other once.
    const rounded = (shape: { x: number; y: number }[]) =>
      JSON.stringify(
        shape.map((p) => [Math.round(p.x * 100), Math.round(p.y * 100)]),
      );
    expect(new Set(shapes.slice(0, 8).map((s) => rounded(s.shape))).size).toBe(
      1,
    );
    for (const { shape } of shapes.slice(8)) {
      expect(areaOf(shape)).toBeCloseTo(627.4 * 114.625, 0);
    }
  }, 120000);

  it("lays the 12 parts out on two sheets with none overlapping", async () => {
    const context: RequestContext = {
      project: `cutlayout-no-overlap-${Date.now()}`,
    };
    const [oriented] = await orient(
      await cartParts(context),
      { units: "MM" },
      context,
    );
    const layoutConfig = {
      width: 1114.4,
      height: 818.1,
      partPadding: 8,
      rotations: 4,
      searchMinutes: 0.25,
    };
    const warnings: string[] = [];
    const [, placements] = await layout(
      oriented,
      () => {},
      (message) => warnings.push(message),
      () => {},
      layoutConfig,
      context,
    );

    // Four arm layers and two fronts fit side by side on each offcut.
    expect(placements).toHaveLength(2);
    expect(
      placements
        .flat()
        .map((p) => p.id)
        .sort((a, b) => Number(a) - Number(b)),
    ).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(warnings).toEqual([]);

    // What the atom shows, and what the Gcode atom would cut.
    const problems: string[] = [];
    const displayed = await displayLayout(
      oriented,
      placements,
      (message) => problems.push(message),
      layoutConfig,
      context,
    );
    expect(problems).toEqual([]);
    expect(await overlappingParts(displayed, context)).toEqual([]);
  }, 180000);
});
