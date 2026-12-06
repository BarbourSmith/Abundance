// An Intersection with a sketch that has more than one hole kept only one of
// the holes. replicad's intersect2D cuts just the first hole out of a sketch
// with holes (a CompoundBlueprint) and drops the others, so board strips
// intersected with a wall outline that had a door and a window cut out kept
// the window but ran straight through the door. Drawing.intersect is patched
// to cut every hole (src/worker/drawingWorkarounds.ts).
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/intersect-keeps-all-holes.test.ts

import * as replicad from "replicad";
import { beforeAll, describe, expect, it } from "vitest";
import { extrude, move } from "../src/worker/actions";
import { difference, intersect } from "../src/worker/interaction";
import { circle, rectangle } from "../src/worker/shapes";
import { putShape } from "../src/worker/indexeddbUtils";
import * as util from "../src/worker/util";
import { RequestContext } from "../src/worker/geometryProvider";

type AbundanceObject = util.AbundanceObject;
type Point = [number, number];

// The end wall the bug was found on, in mm: 2394.4 wide, 2416.4 tall, with a
// 1500 x 350 opening and a 300 diameter window, planked with 23 boards.
const WALL_WIDTH = 2394.4;
const WALL_HEIGHT = 2416.4;
const OPENING = { width: 1500, height: 350, at: [0, 1325] as Point };
const WINDOW = { diameter: 300, at: [0, 1750] as Point };
const BOARD_WIDTH = 107.47;
const BOARD_COUNT = 23;

const WALL_AREA = WALL_WIDTH * WALL_HEIGHT;
const OPENING_AREA = OPENING.width * OPENING.height;
const WINDOW_AREA = Math.PI * (WINDOW.diameter / 2) ** 2;

let testCount = 0;
function newContext(): RequestContext {
  return { project: `intersect-keeps-all-holes-${Date.now()}-${testCount++}` };
}

/** Whether a 2D shape covers a point: inside an outline and not in its holes. */
function covers(shape: replicad.Shape2D, point: Point): boolean {
  if (shape === null) return false;
  if (shape instanceof replicad.Blueprint) return shape.isInside(point);
  if (shape instanceof replicad.CompoundBlueprint) {
    const [outline, ...holes] = shape.blueprints;
    return outline.isInside(point) && !holes.some((h) => h.isInside(point));
  }
  return shape.blueprints.some((bp) => covers(bp, point));
}

function innerShape(drawing: replicad.Drawing): replicad.Shape2D {
  return (drawing as unknown as { innerShape: replicad.Shape2D }).innerShape;
}

async function drawingsOf(
  sketch: AbundanceObject,
  context: RequestContext,
): Promise<replicad.Drawing[]> {
  const drawings = [];
  for (const leaf of util.flattenAssembly(sketch)) {
    drawings.push(
      (await util.geometryProvider!.get(
        leaf.geometry,
        context,
      )) as replicad.Drawing,
    );
  }
  return drawings;
}

async function sketchCovers(
  sketch: AbundanceObject,
  point: Point,
  context: RequestContext,
): Promise<boolean> {
  const drawings = await drawingsOf(sketch, context);
  return drawings.some((drawing) => covers(innerShape(drawing), point));
}

/** Area of a sketch, measured as the volume of a 1 mm extrusion of it. */
async function areaOf(
  sketch: AbundanceObject,
  context: RequestContext,
): Promise<number> {
  const solid = await extrude(sketch, 1, context);
  let total = 0;
  for (const leaf of util.flattenAssembly(solid)) {
    total += replicad.measureVolume(
      (await util.geometryProvider!.get(
        leaf.geometry,
        context,
      )) as replicad.Shape3D,
    );
  }
  return total;
}

async function wallOutline(context: RequestContext): Promise<AbundanceObject> {
  return move(
    await rectangle(WALL_WIDTH, WALL_HEIGHT, context),
    0,
    WALL_HEIGHT / 2,
    0,
    context,
  );
}

async function openings(context: RequestContext): Promise<AbundanceObject> {
  return util.assemblyOf([
    await move(
      await rectangle(OPENING.width, OPENING.height, context),
      OPENING.at[0],
      OPENING.at[1],
      0,
      context,
    ),
    await move(
      await circle(WINDOW.diameter, context),
      WINDOW.at[0],
      WINDOW.at[1],
      0,
      context,
    ),
  ]);
}

/** Horizontal boards, wider than the wall, stacked from y = 0 past its top. */
async function boards(context: RequestContext): Promise<AbundanceObject> {
  const strips = [];
  for (let i = 0; i < BOARD_COUNT; i++) {
    strips.push(
      await move(
        await rectangle(2600, BOARD_WIDTH, context),
        0,
        BOARD_WIDTH / 2 + i * BOARD_WIDTH,
        0,
        context,
      ),
    );
  }
  return util.assemblyOf(strips);
}

describe("Intersection keeps every hole of a sketch", () => {
  beforeAll(async () => {
    await util.init();
  });

  it("boards intersected with a wall keep both the opening and the window", async () => {
    const context = newContext();
    const wall = await difference(
      await wallOutline(context),
      await openings(context),
      context,
    );
    // The wall on its own has both holes.
    expect(await sketchCovers(wall, OPENING.at, context)).toBe(false);
    expect(await sketchCovers(wall, WINDOW.at, context)).toBe(false);

    const planked = await intersect(await boards(context), wall, context);

    expect(util.flattenAssembly(planked)).toHaveLength(BOARD_COUNT);
    expect(await sketchCovers(planked, OPENING.at, context)).toBe(false);
    expect(await sketchCovers(planked, WINDOW.at, context)).toBe(false);
    expect(await sketchCovers(planked, [1000, OPENING.at[1]], context)).toBe(
      true,
    );
    expect(await areaOf(planked, context)).toBeCloseTo(
      WALL_AREA - OPENING_AREA - WINDOW_AREA,
      0,
    );
  });

  it("gives the same boards as cutting the openings out after intersecting", async () => {
    const context = newContext();
    const wall = await difference(
      await wallOutline(context),
      await openings(context),
      context,
    );
    const planked = await intersect(await boards(context), wall, context);
    const cutAfter = await difference(
      await intersect(
        await boards(context),
        await wallOutline(context),
        context,
      ),
      await openings(context),
      context,
    );

    expect(await areaOf(planked, context)).toBeCloseTo(
      await areaOf(cutAfter, context),
      0,
    );
  });

  it("keeps every hole whichever input has them", () => {
    const holes: Point[] = [
      [250, 250],
      [-250, -250],
      [250, -250],
    ];
    const wall = replicad
      .drawRectangle(1000, 1000)
      .cut(replicad.drawCircle(50).translate(...holes[0]))
      .cut(replicad.drawRectangle(200, 100).translate(...holes[1]))
      .cut(replicad.drawRectangle(100, 100).translate(...holes[2]));
    for (const hole of holes) {
      expect(covers(innerShape(wall), hole)).toBe(false);
    }
    // Two boards, one across the top hole and one across the bottom two.
    const boards = replicad
      .drawRectangle(1200, 200)
      .translate(0, -250)
      .fuse(replicad.drawRectangle(1200, 200).translate(0, 250));

    for (const result of [boards.intersect(wall), wall.intersect(boards)]) {
      for (const hole of holes) {
        expect(covers(innerShape(result), hole)).toBe(false);
      }
      expect(covers(innerShape(result), [0, 250])).toBe(true);
      expect(covers(innerShape(result), [0, -250])).toBe(true);
      expect(covers(innerShape(result), [0, 0])).toBe(false);
    }
  });

  it("keeps the holes of both inputs when both have holes", () => {
    const first = replicad
      .drawRectangle(1000, 1000)
      .cut(replicad.drawCircle(50).translate(250, 250))
      .cut(replicad.drawCircle(50).translate(-250, 250));
    const second = replicad
      .drawRectangle(1000, 1000)
      .translate(0, 100)
      .cut(replicad.drawCircle(50).translate(250, -250))
      .cut(replicad.drawCircle(50).translate(-250, -250));

    for (const result of [first.intersect(second), second.intersect(first)]) {
      for (const hole of [
        [250, 250],
        [-250, 250],
        [250, -250],
        [-250, -250],
      ] as Point[]) {
        expect(covers(innerShape(result), hole)).toBe(false);
      }
      expect(covers(innerShape(result), [0, 0])).toBe(true);
      // Outside the second outline, which is shifted up by 100.
      expect(covers(innerShape(result), [0, -450])).toBe(false);
    }
  });

  it("doesn't reuse an intersection cached before the fix", async () => {
    const context = newContext();
    const wall = await difference(
      await wallOutline(context),
      await openings(context),
      context,
    );
    const [wallLeaf] = util.flattenAssembly(wall);
    const board = await move(
      await rectangle(2600, BOARD_WIDTH, context),
      0,
      OPENING.at[1],
      0,
      context,
    );
    const [boardLeaf] = util.flattenAssembly(board);
    // What the unpatched intersection stored: the board cut to the wall's
    // outline, straight through the opening.
    const stale = replicad
      .drawRectangle(WALL_WIDTH, BOARD_WIDTH)
      .translate(0, OPENING.at[1]);
    await putShape(
      context.project,
      util.geometryProvider!._makeId(
        "intersect",
        boardLeaf.geometry,
        wallLeaf.geometry,
      ),
      stale.serialize(),
    );

    const result = await intersect(board, wall, context);

    expect(await sketchCovers(result, OPENING.at, context)).toBe(false);
    expect(await sketchCovers(result, [1000, OPENING.at[1]], context)).toBe(
      true,
    );
  });

  // Documents the upstream bug the patch works around. When a replicad
  // upgrade fixes intersect2D this fails: remove the patch in
  // src/worker/drawingWorkarounds.ts and this test then.
  it("replicad's own intersect2D still loses all but one hole", () => {
    const holes: Point[] = [
      [250, 250],
      [-250, -250],
    ];
    const wall = replicad
      .drawRectangle(1000, 1000)
      .cut(replicad.drawCircle(50).translate(...holes[0]))
      .cut(replicad.drawRectangle(200, 100).translate(...holes[1]));
    const sheet = replicad.drawRectangle(1200, 1200);
    expect(covers(innerShape(wall), holes[0])).toBe(false);
    expect(covers(innerShape(wall), holes[1])).toBe(false);

    for (const result of [
      replicad.intersect2D(innerShape(sheet), innerShape(wall)),
      replicad.intersect2D(innerShape(wall), innerShape(sheet)),
    ]) {
      expect(holes.filter((hole) => !covers(result, hole))).toHaveLength(1);
    }
  });
});
