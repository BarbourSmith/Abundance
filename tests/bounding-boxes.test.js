// Bounding boxes only let cuts be skipped, so a box may be too large but
// never too small: a cut skipped because a box missed part of its geometry
// leaves parts overlapping. A branch's box used to be merged from whichever
// children had one, and once set it was trusted without checking deeper.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/bounding-boxes.test.js
import { beforeAll, describe, expect, it, vi } from "vitest";
import { assembly } from "../src/worker/interaction.ts";
import { rectangle } from "../src/worker/shapes.ts";
import { extrude, move, rotate } from "../src/worker/actions.ts";
import { executeCode } from "../src/worker/code.ts";
import * as replicad from "replicad";
import * as util from "../src/worker/util.ts";

let projectCount = 0;
const newContext = () => ({ project: `bounds-${Date.now()}-${projectCount++}` });

/** A size x size x size box centered on x and y, from z = 0. */
async function box(size, context) {
  return extrude(await rectangle(size, size, context), size, context);
}

const leaf = (geometry, boundingBox) => ({
  geometry,
  geometryType: "replicad.Shape3D",
  tags: [],
  color: "#000000",
  plane: util.XYPlane,
  bom: [],
  ...(boundingBox ? { boundingBox } : {}),
});
const branch = (children, boundingBox) => ({
  geometry: children,
  tags: [],
  color: "#000000",
  plane: util.XYPlane,
  bom: [],
  ...(boundingBox ? { boundingBox } : {}),
});
const bb = (min, max) => ({ min, max });

beforeAll(async () => {
  await util.init();
});

describe("branch bounds", () => {
  it("are left unset when a child's bounds are unknown, not merged from the rest", () => {
    const result = util.computeAssemblyBounds(
      branch([leaf("a", bb([0, 0, 0], [1, 1, 1])), leaf("b")]),
    );
    expect(result.boundingBox).toBeUndefined();
  });

  it("merge every child's bounds and ignore empty branches", () => {
    const result = util.computeAssemblyBounds(
      branch([
        leaf("a", bb([0, 0, 0], [1, 1, 1])),
        leaf("b", bb([-2, 0, 0], [0, 3, 1])),
        branch([]),
      ]),
    );
    expect(result.boundingBox).toEqual(bb([-2, 0, 0], [1, 3, 1]));
  });

  it("treat empty and null (empty after JSON) boxes as unknown", () => {
    const empty = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    const stored = JSON.parse(JSON.stringify(empty));
    expect(stored.min).toEqual([null, null, null]);
    expect(util.boundsOverlap(stored, bb([5, 5, 5], [6, 6, 6]))).toBe(true);
    expect(util.boundsOverlap(empty, bb([5, 5, 5], [6, 6, 6]))).toBe(true);
    expect(
      util.computeAssemblyBounds(branch([leaf("a", stored)])).boundingBox,
    ).toBeUndefined();
  });
});

describe("withAssemblyBoundingBoxes", () => {
  it("corrects a nested branch box that misses some of its parts", async () => {
    const context = newContext();
    const a = await box(10, context); // x, y -5..5
    const b = await move(await box(10, context), 30, 0, 0, context); // x 25..35
    const measuredA = await util.withAssemblyBoundingBoxes(a, context);
    const measuredB = await util.withAssemblyBoundingBoxes(b, context);
    // The inner branch's box only covers a, and the outer one copies it,
    // though both hold b too. Every node has a box, so the old check passed.
    const stale = measuredA.boundingBox;
    const tree = branch([branch([measuredA, measuredB], stale)], stale);

    const result = await util.withAssemblyBoundingBoxes(tree, context);

    expect(result.boundingBox.max[0]).toBeCloseTo(35);
    expect(result.geometry[0].boundingBox.max[0]).toBeCloseTo(35);
  });

  it("measures a leaf whose stored box is null", async () => {
    const context = newContext();
    const a = await box(10, context);
    const result = await util.withAssemblyBoundingBoxes(
      { ...a, boundingBox: { min: [null, null, null], max: [null, null, null] } },
      context,
    );
    expect(result.boundingBox.min[0]).toBeCloseTo(-5);
    expect(result.boundingBox.max[2]).toBeCloseTo(10);
  });
});

describe("Assembly", () => {
  it("cuts a part even when the cutter's stored box is too small", async () => {
    const context = newContext();
    const target = await box(10, context); // x -5..5
    const near = await util.withAssemblyBoundingBoxes(
      await move(await box(4, context), 20, 0, 0, context),
      context,
    ); // x 18..22, far from target
    const overlapping = await util.withAssemblyBoundingBoxes(
      await move(await box(4, context), 4, 0, 0, context),
      context,
    ); // x 2..6, overlaps target
    // A cutter branch whose box only covers the far part.
    const cutter = branch([near, overlapping], near.boundingBox);

    const result = await assembly([target, cutter], context);

    expect(result.geometry[0].geometry).toMatch(/^cut-/);
  });
});

// A move or a rotation by quarter turns takes a part's box along instead of
// discarding it, so an Assembly further on doesn't load the shape to measure
// it again. The box carried has to be the one measuring would give: a box that
// misses the part lets a cut be skipped.
describe("a bounding box through Move and Rotate", () => {
  /** A block with no symmetry about the origin, with its box measured. */
  async function lopsided(context) {
    const block = await extrude(await rectangle(10, 20, context), 30, context);
    return util.withAssemblyBoundingBoxes(await move(block, 7, 3, 2, context), context);
  }
  /** The box measured from the part's shape, whatever box it carries. */
  const measure = async (part, context) =>
    (await util.withAssemblyBoundingBoxes(part, context, true)).boundingBox;
  const expectSameBox = (actual, expected, digits = 6) => {
    expect(actual).toBeDefined();
    for (const corner of ["min", "max"]) {
      for (let axis = 0; axis < 3; axis++) {
        expect(actual[corner][axis]).toBeCloseTo(expected[corner][axis], digits);
      }
    }
  };
  // Measured boxes are a hair larger than the shape: written out by hand,
  // they are only right to about a millionth.
  const NOMINAL = 4;
  const volumeOf = async (leaf, context) =>
    replicad.measureVolume(await util.geometryProvider.get(leaf.geometry, context));

  it("follows a move", async () => {
    const context = newContext();
    const part = await lopsided(context);
    expectSameBox(part.boundingBox, bb([2, -7, 2], [12, 13, 32]), NOMINAL);

    const moved = await move(structuredClone(part), 100, -50, 25, context);

    expectSameBox(moved.boundingBox, bb([102, -57, 27], [112, -37, 57]), NOMINAL);
    expectSameBox(moved.boundingBox, await measure(moved, context));
  });

  it("follows quarter turns about every axis", async () => {
    const context = newContext();
    const part = await lopsided(context);
    const turns = [
      [90, 0, 0],
      [0, 90, 0],
      [0, 0, 90],
      [180, 0, 0],
      [0, -90, 0],
      [0, 0, 270],
      [90, 90, 0],
      [270, 180, 90],
      [0, 0, 450],
    ];
    for (const [x, y, z] of turns) {
      const turned = await rotate(structuredClone(part), x, y, z, context);
      expectSameBox(turned.boundingBox, await measure(turned, context));
    }
  });

  it("follows a turn and a move one after the other", async () => {
    const context = newContext();
    const part = await lopsided(context);
    const placed = await move(
      await rotate(structuredClone(part), 90, 0, 180, context),
      -40,
      15,
      6,
      context,
    );
    expectSameBox(placed.boundingBox, await measure(placed, context));
  });

  it("is dropped by any other rotation", async () => {
    const context = newContext();
    const part = await lopsided(context);
    for (const [x, y, z] of [[0, 0, 30], [45, 0, 0], [90, 0.5, 0]]) {
      const turned = await rotate(structuredClone(part), x, y, z, context);
      expect(turned.boundingBox).toBeUndefined();
    }
  });

  it("stays unknown for a part that had none", async () => {
    const context = newContext();
    const part = await extrude(await rectangle(10, 20, context), 30, context);
    expect(part.boundingBox).toBeUndefined();
    expect((await move(part, 5, 0, 0, context)).boundingBox).toBeUndefined();
    expect((await rotate(part, 90, 0, 0, context)).boundingBox).toBeUndefined();
  });

  it("is carried by every part of a moved assembly", async () => {
    const context = newContext();
    const pair = await assembly(
      [await box(10, context), await move(await box(10, context), 30, 0, 0, context)],
      context,
    );
    const moved = await rotate(await move(pair, 3, 4, 5, context), 0, 0, 90, context);
    const leaves = util.flattenAssembly(moved);
    expect(leaves).toHaveLength(2);
    for (const part of leaves) {
      expectSameBox(part.boundingBox, await measure(part, context));
    }
  });

  it("follows a sketch moved or turned within its plane", async () => {
    const context = newContext();
    const sketch = await util.withAssemblyBoundingBoxes(
      await move(await rectangle(10, 20, context), 7, 3, 0, context),
      context,
    );
    expectSameBox(sketch.boundingBox, bb([2, -7, 0], [12, 13, 0]), NOMINAL);

    // Its z distance moves the sketch's plane, not the sketch within it.
    const moved = await move(structuredClone(sketch), 100, -50, 25, context);
    expectSameBox(moved.boundingBox, bb([102, -57, 0], [112, -37, 0]), NOMINAL);
    expectSameBox(moved.boundingBox, await measure(moved, context));

    const turned = await rotate(structuredClone(sketch), 0, 0, 90, context);
    expectSameBox(turned.boundingBox, await measure(turned, context));

    const tilted = await rotate(structuredClone(sketch), 0, 0, 30, context);
    expect(tilted.boundingBox).toBeUndefined();
  });

  it("lets an Assembly cut parts that a move or a turn brought together", async () => {
    const context = newContext();
    // Two parts measured where they don't touch.
    const apart = await assembly(
      [await box(10, context), await move(await box(10, context), 30, 0, 0, context)],
      context,
    );
    const [first, second] = util.flattenAssembly(apart);
    expect(first.geometry).not.toMatch(/^cut/);

    // Moved back so it covers half of the first: x 0..10 against -5..5.
    const overlapping = await move(structuredClone(second), -25, 0, 0, context);
    const moved = await assembly([structuredClone(first), overlapping], context);
    expect(await volumeOf(util.flattenAssembly(moved)[0], context)).toBeCloseTo(500, 3);

    // Turned a half turn about z it sits at x -35..-25; moved it covers
    // x -5..5 again, but only y 0..10 of the first's -5..5.
    const turned = await move(
      await rotate(structuredClone(second), 0, 0, 180, context),
      30,
      5,
      0,
      context,
    );
    const viaTurn = await assembly([structuredClone(first), turned], context);
    expect(await volumeOf(util.flattenAssembly(viaTurn)[0], context)).toBeCloseTo(500, 3);
  });

  it("keeps every copy in its place when a pattern of moved sketches runs on two rows", async () => {
    // The pattern library molecules do this in a legacy Code atom. When a
    // moved sketch kept its old box, every copy in a column looked as if it
    // overlapped the others, so the pattern cut them against each other, and
    // a second run on another row was handed the first run's cut copies.
    // A honeycomb panel built this way lost 28 of its 70 hexagons.
    const PATTERN = `//Inputs:[Shape, Count, Dist];
let copies = [];
for (let i = 0; i < Count; i++) {
  copies.push(await Move(Shape, 0, Dist * i, 0));
}
return await Assembly(copies);`;
    const context = newContext();
    const sketches = [];
    for (let i = 0; i < 3; i++) {
      sketches.push(await move(await rectangle(10, 10, context), 30 * i, 0, 0, context));
    }
    // Three sketches side by side, measured by the assembly, and the same
    // row again half a step along and up.
    const row = await assembly(sketches, context);
    const offsetRow = await move(structuredClone(row), 15, 13, 0, context);
    const run = (shape) =>
      executeCode(PATTERN, { Shape: shape, Count: 3, Dist: 30 }, context, 0, "MM", "pattern");

    const both = await assembly([await run(structuredClone(row)), await run(offsetRow)], context);

    const places = [];
    for (const part of util.flattenAssembly(both)) {
      expect(part.geometry).not.toBe(util.geometryProvider.EMPTY_SHAPE_SENTINEL);
      const { min } = await measure(part, context);
      places.push(`${Math.round(min[0])},${Math.round(min[1])}`);
    }
    expect(places).toHaveLength(18);
    expect(new Set(places).size).toBe(18);
  });

  it("lets an Assembly leave alone parts that a move took apart", async () => {
    const context = newContext();
    const touching = await assembly(
      [await box(10, context), await move(await box(10, context), 5, 0, 0, context)],
      context,
    );
    const [first, second] = util.flattenAssembly(touching);
    // The first part was cut; put through a later assembly with the second
    // moved clear of it, it isn't cut again.
    const cut = vi.spyOn(util.geometryProvider, "cut");
    try {
      const clear = await move(structuredClone(second), 100, 0, 0, context);
      const result = await assembly([structuredClone(first), clear], context);
      expect(cut).not.toHaveBeenCalled();
      expect(util.flattenAssembly(result)[0].geometry).toBe(first.geometry);
    } finally {
      cut.mockRestore();
    }
  });
});
