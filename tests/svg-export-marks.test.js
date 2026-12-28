/**
 * An SVG Export of a flat pattern: what is drawn on a piece stays in the file,
 * apart from the lines to cut, and at its real size.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/svg-export-marks.test.js
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as replicad from "replicad";
import * as worker from "../src/worker/worker.ts";
import { rectangle, text } from "../src/worker/shapes.ts";
import { extrude, move } from "../src/worker/actions.ts";
import { difference } from "../src/worker/interaction.ts";
import {
  XYPlane,
  assemblyOf,
  flattenAssembly,
  geometryProvider,
  init,
} from "../src/worker/util.ts";
import { combineDrawings, shapesOf } from "../src/worker/exportOutline.ts";

vi.mock("file-saver", () => ({ saveAs: vi.fn() }));

const context = { project: `svg-export-marks-${Date.now()}` };

beforeAll(() => init(false));

const at = (part, x, y, z = 0) => move(part, x, y, z, context);
const rect = (w, h) => rectangle(w, h, context);

/** Drawings made with replicad as one part, as a Code atom makes them. */
let made = 0;
const partOf = async (...drawings) => ({
  geometry: await geometryProvider.addSingularToCache(
    combineDrawings(drawings),
    context,
    "svg-export-marks",
    [made++],
  ),
  geometryType: "replicad.Drawing",
  plane: XYPlane,
  color: "#2A3F7A",
  tags: [],
  bom: [],
});

const polygon = ([first, ...rest]) =>
  rest.reduce((pen, p) => pen.lineTo(p), replicad.draw(first)).close();

/** The box around the points of a path, with y up as in the project. */
function boxOf(d) {
  const numbers = d.match(/-?\d+(\.\d+)?(e-?\d+)?/g).map(Number);
  const xs = numbers.filter((_, i) => i % 2 === 0);
  const ys = numbers.filter((_, i) => i % 2 === 1).map((y) => -y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The paths of the file by layer. 25.4 dots an inch: units are millimeters. */
async function exportSvg(geometry, { dpi = 25.4, units = "MM" } = {}) {
  const blob = await worker.downExport(geometry, "SVG", dpi, units, context);
  const svg = await blob.text();
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  expect(doc.querySelector("parsererror")).toBeNull();
  const paths = (root) =>
    [...root.querySelectorAll("path")].map((path) => path.getAttribute("d"));
  const layer = (name) => doc.querySelector(`#${name}`);
  return {
    svg,
    cut: paths(layer("Cut") ?? doc),
    marks: layer("Marks") ? paths(layer("Marks")) : [],
    colors: ["Cut", "Marks"].map((n) => layer(n)?.getAttribute("stroke")),
  };
}

const expectBox = (d, box) =>
  boxOf(d).forEach((v, i) => expect(v).toBeCloseTo(box[i], 2));

/** The size of a path, wherever it is on the page. */
const expectSize = (d, width, height) => {
  const [x0, y0, x1, y1] = boxOf(d);
  expect(x1 - x0).toBeCloseTo(width, 2);
  expect(y1 - y0).toBeCloseTo(height, 2);
};

/**
 * A piece like those of a sofa cover (the project this once failed on): paper
 * whose bottom edge turns inward, and one drawing on it with a cutting line
 * along the edge, a notch over the turn, another on a side, crossing quilting
 * lines and a label.
 */
async function patternPiece(x = 0) {
  const edge = [
    [0, 0],
    [200, 6],
    [400, 0],
    [400, 300],
    [0, 300],
  ].map(([u, v]) => [u + x, v]);
  const inner = [
    [3, 3.1],
    [200, 9],
    [397, 3.1],
    [397, 297],
    [3, 297],
  ].map(([u, v]) => [u + x, v]);
  // Text is a part for each letter
  const label = await Promise.all(
    flattenAssembly(await text("SEAT 8", 30, "ROBOTO", context)).map((leaf) =>
      geometryProvider.get(leaf.geometry, context),
    ),
  );
  const ink = [
    polygon(edge).cut(polygon(inner)),
    polygon([
      [150 + x, 4.5],
      [250 + x, 4.5],
      [200 + x, 20],
    ]),
    polygon([
      [x, 100],
      [x, 115],
      [12 + x, 107.5],
    ]),
    replicad.drawRectangle(1, 280).translate(300 + x, 150),
    replicad.drawRectangle(380, 1).translate(200 + x, 200),
    ...label.map((letter) => letter.translate(100 + x, 100)),
  ];
  return { paper: await partOf(polygon(edge)), ink };
}
/** The cutting line's two loops, 2 notches, 2 lines, S E A T 8 with 3 holes */
const INK_PATHS = 2 + 2 + 2 + 5 + 3;

describe("SVG export of a flat pattern", () => {
  it("keeps the cutting line, notches, lines and text on a piece", async () => {
    const { paper, ink } = await patternPiece();
    const { cut, marks, colors } = await exportSvg(
      assemblyOf([paper, await partOf(...ink)]),
    );
    expect(cut).toHaveLength(1);
    expectSize(cut[0], 400, 300);
    expect(marks).toHaveLength(INK_PATHS);
    expect(colors).toEqual(["#000000", "#0000FF"]);
    // Nothing moved between the layers
    const [left, bottom] = boxOf(cut[0]);
    const placed = (box) =>
      marks.some((d) =>
        boxOf(d).every(
          (v, i) => Math.abs(v - (i % 2 ? bottom : left) - box[i]) < 0.01,
        ),
      );
    expect(placed([0, 0, 400, 300])).toBe(true);
    expect(placed([150, 4.5, 250, 20])).toBe(true);
    expect(placed([0, 100, 12, 115])).toBe(true);
    expect(placed([299.5, 10, 300.5, 290])).toBe(true);
  });

  it("sorts one drawing with the marks of several pieces", async () => {
    const [a, b] = [await patternPiece(), await patternPiece(500)];
    const { cut, marks } = await exportSvg(
      assemblyOf([a.paper, b.paper, await partOf(...a.ink, ...b.ink)]),
    );
    expect(cut).toHaveLength(2);
    expect(marks).toHaveLength(2 * INK_PATHS);
  });

  it("is the right size at the resolution chosen, in mm and inches", async () => {
    const plan = assemblyOf([
      await rect(100, 60),
      await at(await rect(20, 5), 30, 10),
    ]);
    const mm = await exportSvg(plan, { dpi: 96 });
    const k = 96 / 25.4;
    expectBox(mm.cut[0], [-50 * k, -30 * k, 50 * k, 30 * k]);
    expectBox(mm.marks[0], [20 * k, 7.5 * k, 40 * k, 12.5 * k]);
    const inches = await exportSvg(plan, { dpi: 96, units: "Inches" });
    expectBox(inches.marks[0], [20 * 96, 7.5 * 96, 40 * 96, 12.5 * 96]);
  });

  it("shows the marks over the pieces in the 3D view", async () => {
    const plan = assemblyOf([
      await rect(100, 60),
      await at(await rect(20, 5), 0, 0),
    ]);
    const shown = await worker.visExport(plan, "SVG", context);
    expect(shown.geometry.map(({ color }) => color)).toEqual([
      "#fefffa",
      "#0000FF",
    ]);
    expect(shown.geometry[1].plane.origin[2]).toBeGreaterThan(0);
    for (const { geometry } of shown.geometry) {
      expect(
        shapesOf(await geometryProvider.get(geometry, context)),
      ).toHaveLength(1);
    }
  });
});

describe("what is a mark", () => {
  it("isn't a shape that crosses or touches: those are joined", async () => {
    const { svg, cut } = await exportSvg(
      assemblyOf([
        await rect(80, 20),
        await at(await rect(20, 80), 0, 0),
        await at(await rect(80, 20), 80, 0),
      ]),
    );
    expect(cut).toHaveLength(1);
    expectSize(cut[0], 160, 80);
    // The file is as it was before there were marks
    expect(svg).not.toContain("<g");
  });

  it("leaves the other marks of a drawing when one reaches past the edge", async () => {
    const ink = await partOf(
      replicad.drawRectangle(20, 5),
      replicad.drawRectangle(20, 5).translate(50, 0),
    );
    const { cut, marks } = await exportSvg(
      assemblyOf([await rect(100, 60), ink]),
    );
    expect(marks).toHaveLength(1);
    expect(cut).toHaveLength(1);
    expectSize(cut[0], 110, 60);
  });

  it("includes a label across the seam of two pieces that join", async () => {
    const { cut, marks } = await exportSvg(
      assemblyOf([
        await rect(100, 60),
        await at(await rect(100, 60), 100, 0),
        await at(await rect(40, 10), 50, 0),
      ]),
    );
    expect(cut).toHaveLength(1);
    expect(marks).toHaveLength(1);
  });

  it("isn't a shape in a hole", async () => {
    const ring = await difference(
      await rect(100, 60),
      await rect(60, 30),
      context,
    );
    const apart = await exportSvg(assemblyOf([ring, await rect(20, 10)]));
    expect(apart.cut).toHaveLength(3);
    expect(apart.marks).toHaveLength(0);
  });

  it("includes a drawing on a solid, but never a solid", async () => {
    const block = await extrude(await rect(100, 60), 5, context);
    const boss = await extrude(await rect(10, 10), 20, context);
    const label = await at(await rect(20, 5), 30, 0, 5);
    const { cut, marks } = await exportSvg(assemblyOf([block, boss, label]));
    expect(cut).toHaveLength(1);
    expectSize(cut[0], 100, 60);
    expect(marks).toHaveLength(1);
    expectSize(marks[0], 20, 5);
  });
});
