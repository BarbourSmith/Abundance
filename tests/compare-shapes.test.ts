// Comparing two versions of a model: what was removed, added and kept.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/compare-shapes.test.ts
import * as replicad from "replicad";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { compareShapes, stopComparing } from "../src/worker/compare";
import { extrude, move } from "../src/worker/actions";
import { difference } from "../src/worker/interaction";
import { putBinary } from "../src/worker/indexeddbUtils";
import { circle, rectangle } from "../src/worker/shapes";
import * as util from "../src/worker/util";
import type { RequestContext } from "../src/worker/geometryProvider";

type AbundanceObject = util.AbundanceObject;
type AbundanceLeaf = util.AbundanceLeaf;

const context: RequestContext = { project: "compare-shapes-test" };

async function box(
  width: number,
  depth: number,
  height: number,
  at: [number, number, number] = [0, 0, 0],
): Promise<AbundanceLeaf> {
  const solid = await extrude(
    await rectangle(width, depth, context),
    height,
    context,
  );
  return (await move(solid, ...at, context)) as AbundanceLeaf;
}

/** Total volume of solids, or area of sketches (their volume 1 mm thick). */
async function sizeOf(leaves: AbundanceLeaf[]): Promise<number> {
  let total = 0;
  for (const leaf of leaves) {
    const solid =
      leaf.geometryType === "replicad.Drawing"
        ? ((await extrude(leaf, 1, context)) as AbundanceLeaf)
        : leaf;
    total += replicad.measureVolume(
      (await util.geometryProvider!.get(
        solid.geometry,
        context,
      )) as replicad.Shape3D,
    );
  }
  return total;
}

describe("compareShapes", () => {
  beforeAll(async () => {
    await util.init();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    util.geometryProvider!.setBadCuts([]);
  });

  it("splits a changed part into what was removed, added and kept", async () => {
    // A 10 mm cube that moved 4 mm along X
    const before = await box(10, 10, 10);
    const after = await box(10, 10, 10, [4, 0, 0]);

    const { removed, added, unchanged } = await compareShapes(
      before,
      after,
      context,
    );
    expect(await sizeOf(removed)).toBeCloseTo(400, 3);
    expect(await sizeOf(added)).toBeCloseTo(400, 3);
    expect(await sizeOf(unchanged)).toBeCloseTo(600, 3);
  });

  it("shows a hole that was added as removed material only", async () => {
    const plate = await box(40, 40, 5);
    const hole = await move(
      await extrude(await circle(10, context), 20, context),
      0,
      0,
      -5,
      context,
    );
    const drilled = await difference(plate, hole, context);

    const result = await compareShapes(plate, drilled, context);
    const holeVolume = Math.PI * 25 * 5;
    expect(await sizeOf(result.removed)).toBeCloseTo(holeVolume, 2);
    expect(result.added).toEqual([]);
    expect(await sizeOf(result.unchanged)).toBeCloseTo(8000 - holeVolume, 2);
  });

  it("doesn't cut the parts that are the same in both versions", async () => {
    const kept = [];
    for (let i = 0; i < 6; i++)
      kept.push(await box(10, 10, 10, [i * 10, 0, 0]));
    const oldArm = await box(10, 10, 10, [200, 0, 0]);
    const newArm = await box(10, 10, 20, [200, 0, 0]);
    const before = util.assemblyOf([...kept, oldArm]);
    // The parts are in another order and nested differently
    const after = util.assemblyOf([
      newArm,
      util.assemblyOf([...kept].reverse()),
    ]);

    const provider = util.geometryProvider!;
    const cut = vi.spyOn(provider, "cut");
    const cutMany = vi.spyOn(provider, "cutMany");
    const result = await compareShapes(before, after, context);

    expect(await sizeOf(result.added)).toBeCloseTo(1000, 3);
    expect(result.removed).toEqual([]);
    expect(result.unchanged).toHaveLength(7);
    const keptIds = new Set(kept.map((leaf) => leaf.geometry));
    for (const [toCut] of [...cut.mock.calls, ...cutMany.mock.calls]) {
      expect(keptIds.has(toCut)).toBe(false);
    }
  });

  it("finds nothing changed when only the way a part was made is different", async () => {
    // The same cube, made by one move and by two
    const once = await box(10, 10, 10, [6, 0, 0]);
    const tall = await extrude(await rectangle(10, 10, context), 5, context);
    const twice = await difference(
      await box(10, 10, 15, [6, 0, 0]),
      await move(tall, 6, 0, 10, context),
      context,
    );
    expect((twice as AbundanceLeaf).geometry).not.toBe(once.geometry);

    const result = await compareShapes(once, twice, context);
    expect(result.removed).toEqual([]);
    expect(result.added).toEqual([]);
    expect(await sizeOf(result.unchanged)).toBeCloseTo(1000, 3);
  });

  it("counts a part used twice in one version and once in the other", async () => {
    const part = await box(10, 10, 10);
    const result = await compareShapes(
      util.assemblyOf([part, part]),
      part,
      context,
    );
    // The second copy has nothing left in the newer version to cut it
    expect(result.removed).toHaveLength(1);
    expect(result.added).toEqual([]);
    expect(result.unchanged).toHaveLength(1);
  });

  it("shows everything as added or removed when one version is empty", async () => {
    const part = await box(10, 10, 10);
    const empty = { ...util.EMPTY_ASSEMBLY } as AbundanceObject;

    for (const nothing of [null, empty]) {
      const started = await compareShapes(nothing, part, context);
      expect(started.added).toHaveLength(1);
      expect([...started.removed, ...started.unchanged]).toEqual([]);

      const cleared = await compareShapes(part, nothing, context);
      expect(cleared.removed).toHaveLength(1);
      expect([...cleared.added, ...cleared.unchanged]).toEqual([]);
    }
    expect(await compareShapes(null, null, context)).toEqual({
      removed: [],
      added: [],
      unchanged: [],
      uncut: 0,
    });
  });

  it("compares sketches, and tells planes apart", async () => {
    const before = (await rectangle(10, 10, context)) as AbundanceLeaf;
    const after = (await rectangle(10, 16, context)) as AbundanceLeaf;
    const grown = await compareShapes(before, after, context);
    expect(await sizeOf(grown.added)).toBeCloseTo(60, 3);
    expect(grown.removed).toEqual([]);
    expect(await sizeOf(grown.unchanged)).toBeCloseTo(100, 3);

    const raised = {
      ...before,
      plane: { ...before.plane, origin: [0, 0, 25] },
    } as AbundanceLeaf;
    const moved = await compareShapes(before, raised, context);
    expect(moved.removed).toHaveLength(1);
    expect(moved.added).toHaveLength(1);
    expect(moved.unchanged).toEqual([]);
  });

  it("shows a solid that replaced a sketch as both removed and added", async () => {
    const sketch = (await rectangle(10, 10, context)) as AbundanceLeaf;
    const solid = await box(10, 10, 10);
    const result = await compareShapes(sketch, solid, context);
    expect(result.removed.map((leaf) => leaf.geometry)).toEqual([
      sketch.geometry,
    ]);
    expect(result.added.map((leaf) => leaf.geometry)).toEqual([solid.geometry]);
    expect(result.unchanged).toEqual([]);
  });

  it("keeps keep outs apart from parts", async () => {
    const keepOut = (leaf: AbundanceLeaf) =>
      ({ ...leaf, tags: ["keepout", "Clearance"] }) as AbundanceLeaf;
    const clearance = keepOut(await box(20, 20, 20));
    const widened = keepOut(await box(30, 20, 20));
    const oldPart = await box(10, 10, 10);
    const newPart = await box(10, 10, 14);

    // The part grew inside a clearance that stayed the same
    const grown = await compareShapes(
      util.assemblyOf([oldPart, clearance]),
      util.assemblyOf([newPart, clearance]),
      context,
    );
    expect(await sizeOf(grown.added)).toBeCloseTo(400, 3);
    expect(grown.removed).toEqual([]);
    expect(grown.unchanged.map((leaf) => leaf.tags)).toEqual([["keepout"], []]);

    // ... and one that changed too: neither is cut by the other
    const both = await compareShapes(
      util.assemblyOf([oldPart, clearance]),
      util.assemblyOf([newPart, widened]),
      context,
    );
    const isKeepOut = (leaf: AbundanceLeaf) => leaf.tags.includes("keepout");
    expect(await sizeOf(both.added.filter(isKeepOut))).toBeCloseTo(4000, 2);
    expect(
      await sizeOf(both.added.filter((leaf) => !isKeepOut(leaf))),
    ).toBeCloseTo(400, 3);

    // A branch's keep out tag covers the parts in it
    const branch = { ...util.assemblyOf([oldPart]), tags: ["keepout"] };
    const turned = await compareShapes(oldPart, branch, context);
    expect(turned.removed.map((leaf) => leaf.tags)).toEqual([[]]);
    expect(turned.added.map((leaf) => leaf.tags)).toEqual([["keepout"]]);
  });

  it("pairs reference images by id and never cuts them", async () => {
    const image = (id: string) =>
      ({
        geometry: `ref|1|${id}`,
        geometryType: "image",
        tags: [],
        bom: [],
        color: "#ffffff",
        plane: util.XYPlane,
      }) as unknown as AbundanceLeaf;
    for (const id of ["plan", "old", "new"]) {
      await putBinary(context.project, id, new Blob([id]));
    }
    const part = await box(10, 10, 10);
    const result = await compareShapes(
      util.assemblyOf([part, image("plan"), image("old")]),
      util.assemblyOf([part, image("plan"), image("new")]),
      context,
    );
    expect(result.removed.map((leaf) => leaf.geometry)).toEqual(["ref|1|old"]);
    expect(result.added.map((leaf) => leaf.geometry)).toEqual(["ref|1|new"]);
    expect(result.unchanged).toHaveLength(2);
  });

  it("shows a part whole when it can't be cut, or there's no time to", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const whole = (
      result: Awaited<ReturnType<typeof compareShapes>>,
      before: AbundanceLeaf,
      after: AbundanceLeaf,
    ) => {
      expect(result.removed.map((leaf) => leaf.geometry)).toEqual([
        before.geometry,
      ]);
      expect(result.added.map((leaf) => leaf.geometry)).toEqual([
        after.geometry,
      ]);
      expect(result.unchanged).toEqual([]);
      expect(result.uncut).toBe(2);
    };

    const before = await box(10, 10, 10);
    const taller = await box(10, 10, 12);
    const cut = vi
      .spyOn(util.geometryProvider!, "cut")
      .mockRejectedValue(new Error("OpenCascade failed"));
    whole(await compareShapes(before, taller, context), before, taller);
    cut.mockRestore();

    const tallest = await box(10, 10, 13);
    whole(await compareShapes(before, tallest, context, -1), before, tallest);
  });

  it("pairs a part by its shape when something that didn't touch it changed", async () => {
    // The panel's id names the post it's cut by, and the post moved
    const panel = await box(100, 100, 6);
    const hole = await box(10, 10, 30, [20, 0, -5]);
    const cutBy = async (post: AbundanceLeaf) =>
      (await difference(
        (await difference(panel, hole, context)) as AbundanceLeaf,
        post,
        context,
      )) as AbundanceLeaf;
    // Two ways of cutting the same second hole
    const before = await cutBy(await box(8, 8, 30, [-20, 0, -5]));
    const after = await cutBy(await box(8, 8, 50, [-20, 0, -15]));
    expect(after.geometry).not.toBe(before.geometry);

    const provider = util.geometryProvider!;
    const cuts = [vi.spyOn(provider, "cut"), vi.spyOn(provider, "cutMany")];
    const result = await compareShapes(before, after, context);
    expect(result).toMatchObject({ removed: [], added: [], uncut: 0 });
    expect(result.unchanged.map((leaf) => leaf.geometry)).toEqual([
      after.geometry,
    ]);
    for (const spy of cuts) expect(spy).not.toHaveBeenCalled();
  });

  it("notices a ring of holes that was turned", async () => {
    // Volume, area, center of mass and moments of inertia all stay the same
    const ring = async (degrees: number) => {
      const holes = [];
      for (let i = 0; i < 6; i++) {
        const angle = ((degrees + i * 60) * Math.PI) / 180;
        holes.push(
          await move(
            await extrude(await circle(5, context), 20, context),
            30 * Math.cos(angle),
            30 * Math.sin(angle),
            -5,
            context,
          ),
        );
      }
      const plate = await extrude(await circle(90, context), 6, context);
      return (await difference(
        plate,
        util.assemblyOf(holes),
        context,
      )) as AbundanceLeaf;
    };
    const holeVolume = Math.PI * 2.5 ** 2 * 6;
    const result = await compareShapes(await ring(0), await ring(30), context);
    expect(await sizeOf(result.removed)).toBeCloseTo(6 * holeVolume, 1);
    expect(await sizeOf(result.added)).toBeCloseTo(6 * holeVolume, 1);

    // ... even by a tenth of a degree, which moves a hole 0.05 mm
    const nudged = await compareShapes(await ring(0), await ring(0.1), context);
    expect(nudged.added.length + nudged.removed.length).toBeGreaterThan(0);
  });

  it("can be stopped, and started again", async () => {
    const before = await box(10, 10, 10, [0, 80, 0]);
    const after = await box(10, 10, 17, [0, 80, 0]);
    const unwanted = compareShapes(before, after, context);
    stopComparing();
    await expect(unwanted).rejects.toThrow("stopped");
    const wanted = await compareShapes(before, after, context);
    expect(await sizeOf(wanted.added)).toBeCloseTo(700, 3);
  });

  it("keeps the result for the next time, shapes included", async () => {
    const before = await box(10, 10, 10, [0, 50, 0]);
    const after = await box(10, 10, 25, [0, 50, 0]);
    const first = await compareShapes(before, after, context);
    expect(await sizeOf(first.added)).toBeCloseTo(1500, 3);

    const cut = vi.spyOn(util.geometryProvider!, "cut");
    const second = await compareShapes(before, after, context);
    expect(cut).not.toHaveBeenCalled();
    expect(second.added.map((leaf) => leaf.geometry)).toEqual(
      first.added.map((leaf) => leaf.geometry),
    );
    expect(await sizeOf(second.added)).toBeCloseTo(1500, 3);
  });
});
