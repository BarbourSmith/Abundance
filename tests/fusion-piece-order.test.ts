// A Fusion whose inputs don't touch gives one shape in several pieces, and
// parts are picked by their place in it: Explode Disjoint splits the shape
// into its solids in order, and a part-select input saves the numbers of the
// picked ones. tristan-huber/sitting_person_for_scale fuses the six blocks of
// BarbourSmith/Person-For-Scale this way and picks parts 4 and 5, the legs,
// to bend them. Fusing every input in one OpenCascade call (#2008) put the
// pieces in another order, so it bent a leg and an arm instead. These check
// that the pieces come out in the order of the one-pair-at-a-time fuse that
// those picks were saved against, while a result in one piece still comes
// from the single call.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/fusion-piece-order.test.ts
import * as replicad from "replicad";
import { beforeAll, describe, expect, it } from "vitest";
import { extrude, move } from "../src/worker/actions";
import { fuseAssembly, fusion } from "../src/worker/interaction";
import { runBooleanMany } from "../src/worker/occtWorkarounds";
import { rectangle } from "../src/worker/shapes";
import * as util from "../src/worker/util";
import { RequestContext } from "../src/worker/geometryProvider";

type AbundanceObject = util.AbundanceObject;

const context: RequestContext = { project: "fusion-piece-order-test" };
const provider = () => util.geometryProvider!;
const idOf = (part: AbundanceObject) => util.flattenAssembly(part)[0].geometry;
const shapeOf = async (id: string) =>
  (await provider().get(id, context)) as replicad.Shape3D;

/** Person-For-Scale's blocks, in the order they are wired into its Fusion. */
const PERSON: [string, number, number, number, number][] = [
  // name, width, height, x, y of the center
  ["left leg", 178, 813, -114, 406.5],
  ["right leg", 178, 813, 114, 406.5],
  ["torso", 456, 635, 0, 1131],
  ["right arm", 100, 690, 300, 1100],
  ["left arm", 100, 690, -300, 1100],
  ["head", 203, 254, 0, 1700],
];

/** The order sitting_person_for_scale's picks of parts 4 and 5 expect. */
const SAVED_ORDER = [
  "head",
  "left arm",
  "right arm",
  "torso",
  "left leg",
  "right leg",
];

/** The blocks of the person a solid is, found by its center. */
function blockAt(solid: replicad.AnyShape): string {
  const [[x0, y0], [x1, y1]] = solid.boundingBox.bounds;
  const block = PERSON.find(
    ([, , , x, y]) =>
      Math.abs((x0 + x1) / 2 - x) < 1 && Math.abs((y0 + y1) / 2 - y) < 1,
  );
  return block ? block[0] : `? at ${(x0 + x1) / 2}, ${(y0 + y1) / 2}`;
}

/** The solids of a shape, in the order Explode Disjoint gives them. */
async function solidsOf(id: string): Promise<replicad.AnyShape[]> {
  const shape = await shapeOf(id);
  return [...replicad.iterTopo(shape.wrapped, "solid")].map((solid) =>
    replicad.cast(solid),
  );
}

/** Where along x each solid of a shape starts, in the shape's order. */
async function startsOf(id: string): Promise<number[]> {
  return (await solidsOf(id)).map((solid) =>
    Math.round(solid.boundingBox.bounds[0][0]),
  );
}

async function personSketches(): Promise<AbundanceObject[]> {
  const blocks = [];
  for (const [, width, height, x, y] of PERSON) {
    blocks.push(await move(await rectangle(width, height, context), x, y, 0, context));
  }
  return blocks;
}

async function box(
  width: number,
  at: [number, number, number],
  depth = width,
  height = width,
): Promise<AbundanceObject> {
  const solid = await extrude(
    await rectangle(width, depth, context),
    height,
    context,
  );
  return move(solid, at[0], at[1], at[2], context);
}

/** The shapes fused one pair at a time by `fuse`, as Fusion did before. */
async function chainOf(parts: AbundanceObject[]): Promise<string> {
  let soFar = provider().EMPTY_SHAPE_SENTINEL;
  for (const part of parts) {
    soFar = await provider().fuse(soFar, idOf(part), context);
  }
  return soFar;
}

/** Each edge by its two ends, in the shape's order. */
function edgesOf(shape: replicad.Shape3D): string[] {
  return shape.edges.map((edge) =>
    [...edge.startPoint.toTuple(), ...edge.endPoint.toTuple()]
      .map((n) => Math.round(n * 1000) / 1000)
      .join(","),
  );
}

describe("the pieces of a Fusion", () => {
  beforeAll(async () => {
    await util.init();
  });

  it("come out of a sketch in the order saved part picks expect", async () => {
    const blocks = await personSketches();

    const fused = await fusion(blocks, true, context);
    const person = await extrude(fused, 228.6, context);

    expect((await solidsOf(idOf(person))).map(blockAt)).toEqual(SAVED_ORDER);
    const before = await extrude(
      { ...fused, geometry: await chainOf(blocks) },
      228.6,
      context,
    );
    expect((await solidsOf(idOf(person))).map(blockAt)).toEqual(
      (await solidsOf(idOf(before))).map(blockAt),
    );
  });

  it("come out of solids in the order saved part picks expect", async () => {
    const blocks = [];
    for (const sketch of await personSketches()) {
      blocks.push(await extrude(sketch, 228.6, context));
    }

    const person = await fusion(blocks, false, context);

    expect((await solidsOf(idOf(person))).map(blockAt)).toEqual(SAVED_ORDER);
    expect((await solidsOf(idOf(person))).map(blockAt)).toEqual(
      (await solidsOf(await chainOf(blocks))).map(blockAt),
    );
  });

  it("are the shape fusing one pair at a time gives, edges and all", async () => {
    // The small box shares a corner with the big one, so fusing the two
    // splits the big box's faces, but the fuse gives back the big box
    // unsplit because nothing was added to it. The others are apart.
    const parts = [
      await box(20, [0, 0, 0]),
      await box(10, [30, 0, 0]),
      await box(5, [-7.5, -7.5, 0]),
      await box(10, [-40, 0, 0]),
      await box(10, [60, 0, 0]),
    ];

    const fused = await fusion(parts, false, context);
    const before = await shapeOf(await chainOf(parts));

    const after = await shapeOf(idOf(fused));
    expect(await startsOf(idOf(fused))).toEqual(
      [...replicad.iterTopo(before.wrapped, "solid")].map((solid) =>
        Math.round(replicad.cast(solid).boundingBox.bounds[0][0]),
      ),
    );
    expect(after.faces).toHaveLength(before.faces.length);
    expect(edgesOf(after)).toEqual(edgesOf(before));
  });

  it("come out of a fused assembly in the order they used to", async () => {
    const parts = [
      await box(10, [0, 0, 0]),
      await box(10, [30, 0, 0]),
      await box(10, [-30, 0, 0]),
      await box(10, [60, 0, 0]),
      await box(10, [-60, 0, 0]),
    ];
    // Before #2008 the parts were fused one after another in id order.
    const inIdOrder = await Promise.all(
      parts.map(idOf).sort().map((id) => shapeOf(id)),
    );
    const before = inIdOrder.reduce((soFar, shape) => soFar.fuse(shape));

    const fused = await fusion([util.assemblyOf(parts)], false, context);

    expect(await startsOf(idOf(fused))).toEqual(
      [...replicad.iterTopo(before.wrapped, "solid")].map((solid) =>
        Math.round(replicad.cast(solid).boundingBox.bounds[0][0]),
      ),
    );
    expect(await startsOf(idOf(fused))).toEqual([55, 25, -65, -5, -35]);

    // Exports don't pick parts, so they still fuse the parts in one boolean.
    const forExport = await fuseAssembly(util.assemblyOf(parts), context);
    expect(forExport.geometry.startsWith("fuseAll-")).toBe(true);
    expect(await startsOf(forExport.geometry)).toEqual([-5, -35, -65, 25, 55]);
  });

  it("is still one boolean for a result in one piece", async () => {
    // Each box overlaps the next, so the result is one solid.
    const parts = [];
    for (let i = 0; i < 5; i++) {
      parts.push(await box(30, [i * 20, (i % 2) * 10, (i % 3) * 5]));
    }

    const fused = await fusion(parts, false, context);

    expect(idOf(fused).startsWith("fuseList-")).toBe(true);
    expect(await solidsOf(idOf(fused))).toHaveLength(1);
    // The same edges, in the same order, as one call with every shape:
    // picks saved since #2008 on a result like this keep their edges.
    const inIdOrder = await Promise.all(
      parts.map(idOf).sort().map((id) => shapeOf(id)),
    );
    const oneCall = runBooleanMany(
      "fuse",
      inIdOrder[0],
      inIdOrder.slice(1),
    ) as replicad.Shape3D;
    expect(edgesOf(await shapeOf(idOf(fused)))).toEqual(edgesOf(oneCall));
  });
});
