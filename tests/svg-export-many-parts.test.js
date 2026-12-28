// An SVG Export draws its input as closed outlines: drawings as they are, 3D
// parts as seen from below. It used to fuse every part first, which on a cut
// plan with a lot of text (sheet outlines with hundreds of letters as labels)
// took minutes or ran OpenCascade out of memory. Now only parts that overlap
// are fused (src/worker/exportOutline.ts), and 3D parts with straight sides
// are outlined from their bottom faces instead of projected
// (src/worker/projectionOutline.ts). The last test is a benchmark: a plan of
// three sheets with about 1,500 letters.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/svg-export-many-parts.test.js

import { beforeAll, describe, expect, it, vi } from "vitest";
import * as replicad from "replicad";
import * as worker from "../src/worker/worker.ts";
import { rectangle, text } from "../src/worker/shapes.ts";
import { extrude, move } from "../src/worker/actions.ts";
import { difference } from "../src/worker/interaction.ts";
import {
  assemblyOf,
  flattenAssembly,
  geometryProvider,
  init,
} from "../src/worker/util.ts";
import { shapesOf } from "../src/worker/exportOutline.ts";
import { loadFont } from "../src/worker/fonts.ts";
import {
  bottomOutline,
  footprint,
  outlineProjection,
} from "../src/worker/projectionOutline.ts";

vi.mock("file-saver", () => ({ saveAs: vi.fn() }));

const context = { project: `svg-export-many-parts-${Date.now()}` };

beforeAll(async () => {
  await init(false);
  // For the letters drawn with replicad's drawText below
  await loadFont("ROBOTO");
});

/** A rectangular outline 6 wide, w by h overall, centred on (x, y). */
async function frame(w, h, x, y) {
  const outer = await rectangle(w, h, context);
  const inner = await rectangle(w - 12, h - 12, context);
  return move(await difference(outer, inner, context), x, y, 0, context);
}

const at = async (part, x, y, z = 0) => move(part, x, y, z, context);

/** The drawing an SVG Export of `geometry` shows, and the file it saves. */
async function exportSvg(geometry) {
  const shown = await worker.visExport(geometry, "SVG", context);
  const drawing = await geometryProvider.get(shown.geometry, context);
  // 25.4 dots an inch: one SVG unit is a millimetre
  const blob = await worker.downExport(geometry, "SVG", 25.4, "MM", context);
  return { drawing, svg: await blob.text() };
}

const pathsOf = (svg) =>
  [...svg.matchAll(/<path d="([^"]*)"/g)].map((m) => m[1]);

/** Whether every loop of an SVG path closes. */
const closed = (d) =>
  d
    .split("M")
    .filter((loop) => loop.trim())
    .every((loop) => loop.trim().endsWith("Z"));

/** Area of a drawing: extruded by 1, its volume. */
const area = (drawing) =>
  replicad.measureVolume(drawing.sketchOnPlane("XY").extrude(1));

/** The shapes of a drawing with their areas and centres, sorted by area. */
const shapesWithAreas = (drawing) =>
  shapesOf(drawing)
    .map((shape) => ({
      area: area(new replicad.Drawing(shape)),
      center: shape.boundingBox.center,
    }))
    .sort((a, b) => a.area - b.area);

/**
 * A frame with a label in it, two bars that cross, two that meet end to end,
 * and a square inside a block: six outlines once what overlaps is fused.
 */
async function samplePlan() {
  return assemblyOf([
    await frame(400, 200, 0, 0),
    await at(await text("Ag", 30, "ROBOTO", context), -150, 0),
    await at(await rectangle(80, 20, context), 100, 0),
    await at(await rectangle(20, 80, context), 100, 0),
    await at(await rectangle(50, 20, context), -200, 300),
    await at(await rectangle(50, 20, context), -150, 300),
    await at(await rectangle(100, 60, context), 100, 300),
    await at(await rectangle(10, 10, context), 100, 300),
  ]);
}

describe("SVG export of parts that do and don't overlap", () => {
  it("keeps a label apart from the frame around it and fuses what overlaps", async () => {
    const { drawing, svg } = await exportSvg(await samplePlan());

    // The frame, "A", "g", the cross, the two bars as one, the block
    expect(shapesOf(drawing)).toHaveLength(6);
    // Each loop is a path, and an outline with holes is a group of them
    expect(pathsOf(svg)).toHaveLength(9);
    expect(svg.match(/<g>/g)).toHaveLength(3);
    expect(pathsOf(svg).every(closed)).toBe(true);

    const shapes = shapesWithAreas(drawing);
    const near = (x, y) =>
      shapes.find(
        ({ center: [cx, cy] }) => Math.hypot(cx - x, cy - y) < 1,
      );
    expect(near(100, 0).area).toBeCloseTo(80 * 20 + 20 * 80 - 20 * 20, 3);
    expect(near(-175, 300).area).toBeCloseTo(100 * 20, 3);
    // The square inside the block is part of it
    expect(near(100, 300).area).toBeCloseTo(100 * 60, 3);
    expect(near(0, 0).area).toBeCloseTo(400 * 200 - 388 * 188, 3);
  });

  it("draws 3D parts as seen from below, the same as their drawings", async () => {
    const plan = await samplePlan();
    const flat = shapesWithAreas((await exportSvg(plan)).drawing);
    const { drawing, svg } = await exportSvg(await extrude(plan, 1, context));
    expect(shapesOf(drawing)).toHaveLength(6);
    expect(pathsOf(svg)).toHaveLength(9);
    expect(pathsOf(svg).every(closed)).toBe(true);
    const solid = shapesWithAreas(drawing);
    solid.forEach((shape, i) => {
      expect(shape.area).toBeCloseTo(flat[i].area, 3);
      expect(shape.center[0]).toBeCloseTo(flat[i].center[0], 3);
      expect(shape.center[1]).toBeCloseTo(flat[i].center[1], 3);
    });
  });

  it("outlines parts that overlap seen from below, though they don't touch", async () => {
    const box = async (x, z) =>
      at(await extrude(await rectangle(40, 40, context), 1, context), x, 0, z);
    // One above the other, with a gap between them
    const { svg, drawing } = await exportSvg(
      assemblyOf([await box(0, 0), await box(20, 5)]),
    );
    expect(pathsOf(svg)).toHaveLength(1);
    expect(area(drawing)).toBeCloseTo(40 * 40 * 2 - 20 * 40, 3);
  });
});

describe("the outline of a 3D part seen from below", () => {
  const projected = (shape) =>
    outlineProjection(replicad.drawProjection(shape, "bottom").visible, shape);

  const loops = (drawing) =>
    shapesOf(drawing).reduce(
      (count, shape) => count + (shape.blueprints?.length ?? 1),
      0,
    );

  it("is read off the bottom faces of a part with straight sides, as projecting it gives", async () => {
    const parts = [
      // A frame: a hole
      replicad
        .drawRectangle(100, 60)
        .cut(replicad.drawRectangle(80, 40))
        .sketchOnPlane("XY")
        .extrude(1),
      // Letters: curves and holes
      replicad
        .drawText("Ag8", { fontSize: 30, fontFamily: "ROBOTO" })
        .sketchOnPlane("XY", 3)
        .extrude(2),
      // A pocket cut from above, a round hole through
      replicad
        .makeBaseBox(60, 40, 10)
        .cut(replicad.makeBaseBox(20, 20, 5).translateZ(5))
        .cut(replicad.makeCylinder(5, 10).translateX(20)),
    ];
    for (const shape of parts) {
      const outline = bottomOutline(shape);
      expect(outline).toBeDefined();
      const expected = projected(shape);
      expect(area(outline)).toBeCloseTo(area(expected), 3);
      expect(loops(outline)).toBe(loops(expected));
    }
  });

  it("is projected for a part with slopes, curves or overhangs", async () => {
    const parts = [
      // Lying on its side
      replicad.makeCylinder(10, 50, [0, 0, 10], [1, 0, 0]),
      // A T standing on its stem: the arms overhang
      replicad
        .makeBaseBox(10, 20, 20)
        .fuse(replicad.makeBaseBox(50, 20, 5).translateZ(20)),
      replicad.makeBaseBox(30, 30, 10).chamfer(3),
    ];
    for (const shape of parts) {
      expect(bottomOutline(shape)).toBeUndefined();
      expect(area(footprint(shape))).toBeCloseTo(area(projected(shape)), 3);
    }
    expect(area(footprint(parts[1]))).toBeCloseTo(50 * 20, 3);
  });
});

/** A cut-plan style label about `length` characters long. */
function label(seed, length) {
  const words = ["PANEL", "SIDE", "rip", "crosscut", "at", "mm", "in", "kerf"];
  let s = seed * 7919 + 13;
  const random = () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
  const parts = [];
  while (parts.join("  ").length < length) {
    const r = random();
    if (r < 0.35) parts.push((random() * 2400).toFixed(1));
    else if (r < 0.45)
      parts.push(
        `(${Math.floor(random() * 96)}-${Math.floor(random() * 31) + 1}/32 in)`,
      );
    else parts.push(words[Math.floor(random() * words.length)]);
  }
  return parts.join("  ").slice(0, length).trim();
}

/**
 * Three sheets 2438 x 1219 with two parts on each, all drawn as outlines 6
 * wide, and five labels of 40 to 100 characters in each part.
 */
async function cutPlan() {
  const sheets = [];
  let glyphs = 0;
  let seed = 1;
  for (let k = 0; k < 3; k++) {
    const y = k * 1550;
    const parts = [
      await frame(2438, 1219, 0, y),
      await frame(2400, 560, 0, y + 300),
      await frame(2400, 520, 0, y - 310),
    ];
    for (const row of [480, 380, 280, 180, 80, -140, -240, -340, -440, -540]) {
      const words = label(seed, 40 + ((seed * 37) % 60));
      seed++;
      glyphs += words.replace(/ /g, "").length;
      // Small enough to fit across the part
      const size = Math.min(60, Math.floor(2300 / (0.6 * words.length)));
      parts.push(
        await at(await text(words, size, "ROBOTO", context), -1180, y + row),
      );
    }
    sheets.push(assemblyOf(parts));
  }
  return { plan: assemblyOf(sheets), glyphs };
}

describe("benchmark: a cut plan with about 1,500 letters", () => {
  const seconds = (start) => (performance.now() - start) / 1000;

  it("exports in seconds, as drawings and drawn 1 mm thick", async () => {
    let start = performance.now();
    const { plan, glyphs } = await cutPlan();
    const leaves = flattenAssembly(plan);
    console.log(
      `[benchmark] ${glyphs} letters in ${leaves.length} parts built in ${seconds(start).toFixed(1)} s`,
    );
    expect(glyphs).toBeGreaterThan(1400);

    // Nothing overlaps, so each letter and frame stays as it was drawn
    let shapes = 0;
    let loops = 0;
    for (const leaf of leaves) {
      const drawing = await geometryProvider.get(leaf.geometry, context);
      for (const shape of shapesOf(drawing)) {
        shapes++;
        loops += shape.blueprints?.length ?? 1;
      }
    }

    start = performance.now();
    const flat = await exportSvg(plan);
    const flatTime = seconds(start);
    console.log(`[benchmark] SVG of the drawings in ${flatTime.toFixed(1)} s`);
    expect(shapesOf(flat.drawing)).toHaveLength(shapes);
    expect(pathsOf(flat.svg)).toHaveLength(loops);
    expect(pathsOf(flat.svg).every(closed)).toBe(true);

    const solid = await extrude(plan, 1, context);
    start = performance.now();
    const thick = await exportSvg(solid);
    const thickTime = seconds(start);
    console.log(
      `[benchmark] SVG of the parts 1 mm thick in ${thickTime.toFixed(1)} s`,
    );
    expect(shapesOf(thick.drawing)).toHaveLength(shapes);
    expect(pathsOf(thick.svg)).toHaveLength(loops);

    // Fusing it all took minutes or ran out of memory
    expect(flatTime).toBeLessThan(60);
    expect(thickTime).toBeLessThan(60);
  }, 300000);
});
