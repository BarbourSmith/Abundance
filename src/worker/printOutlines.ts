/**
 * What a PDF Export prints: the pieces of a flat pattern, each with the lines
 * and labels drawn on it, as lines and Bézier curves that keep their exact
 * size. src/js/patternPdf.js lays them out on pages.
 *
 * Unlike an SVG Export, drawings that overlap are not fused: fusing a label
 * with the piece under it would leave only the piece's edge.
 */
import * as replicad from "replicad";
// @ts-ignore: plain JS module shared with the main thread
import { madeByOf } from "../js/BOM.js";
import { overlappingGroups, shapesOf } from "./exportOutline";
import type { RequestContext } from "./geometryProvider";
import { heartbeat } from "./progress";
import * as util from "./util";
import type { AbundanceLeaf, AbundanceObject } from "./util";

type Point = [number, number];
/** [x, y] is a straight line, [x1, y1, x2, y2, x, y] a Bézier curve. */
type Step = number[];
export type Loop = { start: Point; steps: Step[]; closed: boolean };
/** An outline, then its holes. */
export type PrintShape = Loop[];
/** [xMin, yMin, xMax, yMax] */
export type Box = [number, number, number, number];

export interface PrintLayer {
  /** The color to fill a mark with. The outline of a piece has none. */
  color: string | null;
  shapes: PrintShape[];
}

export interface PrintPiece {
  /** From the Part atom, if the piece has one */
  name: string;
  material: string;
  /** How many to cut */
  count: number;
  box: Box;
  layers: PrintLayer[];
}

/** How far a Bézier may be from the curve it stands for, in project units. */
const TOLERANCE = 0.002;

const mix = (a: Point, b: Point, t: number): Point => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];

export const pointOnBezier = (from: Point, step: Step, t: number): Point => {
  const [x1, y1, x2, y2, x, y] = step;
  const [a, b, c]: Point[] = [
    mix(from, [x1, y1], t),
    mix([x1, y1], [x2, y2], t),
    mix([x2, y2], [x, y], t),
  ];
  return mix(mix(a, b, t), mix(b, c, t), t);
};

/** A curve of any kind as Bézier curves, split until they fit it. */
function stepsOf(curve: replicad.Curve2D): Step[] {
  if (curve.geomType === "LINE") return [[...curve.lastPoint]];
  const [first, last] = [curve.firstParameter, curve.lastParameter];
  const small = (last - first) * 1e-5;
  const slope = (t: number): Point => {
    const [a, b] = [Math.max(first, t - small), Math.min(last, t + small)];
    const [p, q] = [curve.value(a), curve.value(b)];
    return [(q[0] - p[0]) / (b - a), (q[1] - p[1]) / (b - a)];
  };
  const steps: Step[] = [];
  const fit = (t0: number, t1: number, depth: number) => {
    const [from, to] = [curve.value(t0), curve.value(t1)];
    const third = (t1 - t0) / 3;
    // Just inside the ends, so a corner at one doesn't bend the handle
    const [d0, d1] = [slope(t0 + small), slope(t1 - small)];
    const step = [
      from[0] + d0[0] * third,
      from[1] + d0[1] * third,
      to[0] - d1[0] * third,
      to[1] - d1[1] * third,
      ...to,
    ];
    const fits = [0.25, 0.5, 0.75].every((t) => {
      const [x, y] = pointOnBezier(from, step, t);
      const [u, v] = curve.value(t0 + (t1 - t0) * t);
      return Math.hypot(x - u, y - v) < TOLERANCE;
    });
    if (fits || depth === 10) {
      steps.push(step);
      return;
    }
    const middle = (t0 + t1) / 2;
    fit(t0, middle, depth + 1);
    fit(middle, t1, depth + 1);
  };
  // A whole circle ends where it starts, so check more than one stretch of it
  for (let i = 0; i < 4; i++) {
    fit(
      first + ((last - first) * i) / 4,
      first + ((last - first) * (i + 1)) / 4,
      0,
    );
  }
  return steps;
}

const loopOf = (blueprint: replicad.Blueprint): Loop => ({
  start: [...blueprint.firstPoint] as Point,
  steps: blueprint.curves.flatMap(stepsOf),
  closed: blueprint.isClosed(),
});

const printShapes = (drawing: replicad.Drawing): PrintShape[] =>
  shapesOf(drawing).map((shape) => {
    heartbeat("reading outlines");
    return shape instanceof replicad.CompoundBlueprint
      ? shape.blueprints.map(loopOf)
      : [loopOf(shape as replicad.Blueprint)];
  });

/** A loop as points close enough together to measure with. */
export function pointsOf({ start, steps }: Loop): Point[] {
  const points: Point[] = [start];
  for (const step of steps) {
    const from = points[points.length - 1];
    if (step.length === 2) {
      points.push(step as Point);
    } else {
      for (let i = 1; i <= 8; i++)
        points.push(pointOnBezier(from, step, i / 8));
    }
  }
  return points;
}

function boxOf(shapes: PrintShape[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of shapes.flat().flatMap(pointsOf)) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

const joined = (boxes: Box[]): Box => [
  Math.min(...boxes.map((b) => b[0])),
  Math.min(...boxes.map((b) => b[1])),
  Math.max(...boxes.map((b) => b[2])),
  Math.max(...boxes.map((b) => b[3])),
];

const areaOf = ([x0, y0, x1, y1]: Box) => (x1 - x0) * (y1 - y0);

/** Whether a drawing lies on the material of a piece, as a label does. */
function liesOn(mark: PrintShape[], piece: PrintShape[]): boolean {
  const [m, p] = [boxOf(mark), boxOf(piece)];
  const slack = 0.01;
  if (m[0] < p[0] - slack || m[1] < p[1] - slack) return false;
  if (m[2] > p[2] + slack || m[3] > p[3] + slack) return false;
  const edges = piece.flat().flatMap((loop) => {
    const points = pointsOf(loop);
    return points.map((a, i) => [a, points[(i + 1) % points.length]]);
  });
  // A piece that fills a hole in another only touches its material, so a
  // point on the edge doesn't count
  return mark
    .flat()
    .flatMap(pointsOf)
    .some(([x, y]) => {
      let inside = false;
      for (const [[ax, ay], [bx, by]] of edges) {
        const length = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
        const along = ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length;
        const t = Math.min(1, Math.max(0, along));
        const [nearX, nearY] = mix([ax, ay], [bx, by], t);
        if (Math.hypot(x - nearX, y - nearY) < slack) return false;
        if (ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) {
          inside = !inside;
        }
      }
      return inside;
    });
}

type PartInfo = { name: string; material: string; needed: number };
type Tagged = { info: PartInfo | null; leaves: AbundanceLeaf[] };

/** The leaves of each tagged part, and of whatever has no tag together. */
function taggedParts(geometry: AbundanceObject): Tagged[] {
  const loose: Tagged = { info: null, leaves: [] };
  const parts: Tagged[] = [loose];
  const visit = (node: AbundanceObject, owner: Tagged) => {
    const entry = Array.isArray(node.bom)
      ? (node.bom as any[]).find((item) => madeByOf(item) !== "Buy")
      : undefined;
    if (entry) {
      owner = {
        info: {
          name: String(entry.BOMitemName ?? "").trim(),
          material: String(entry.material ?? "").trim(),
          needed: Math.max(1, Math.round(Number(entry.numberNeeded)) || 1),
        },
        leaves: [],
      };
      parts.push(owner);
    }
    if (Array.isArray(node.geometry)) {
      (node.geometry as AbundanceObject[]).forEach((c) => visit(c, owner));
    } else {
      owner.leaves.push(node as AbundanceLeaf);
    }
  };
  visit(geometry, loose);
  // Fabricate repeats a part it needs several of in the same place, while its
  // tag also says how many are needed
  const seen = new Set<string>();
  return parts.filter(({ info, leaves }) => {
    if (!leaves.length) return false;
    const key = JSON.stringify([info, leaves.map((leaf) => leaf.geometry)]);
    return !seen.has(key) && seen.add(key);
  });
}

/**
 * The same for pieces that are the same shape in different places. The small
 * offset keeps sizes such as 12.345 from rounding up in one and down in the
 * other.
 */
function sameness({ name, material, box: [x0, y0], layers }: PrintPiece) {
  const move = (step: number[]) =>
    step.map((v, i) => Math.round((v - (i % 2 ? y0 : x0) + 0.00123) * 100));
  return JSON.stringify([
    name,
    material,
    layers.map(({ color, shapes }) => [
      color,
      shapes.map((loops) =>
        loops.map(({ start, steps }) => [move(start), steps.map(move)]),
      ),
    ]),
  ]);
}

/**
 * The pieces to print. A drawing is a piece, along with what is drawn on it;
 * a solid is printed as its outline seen from below, as in an SVG Export.
 */
export async function printPieces(
  geometry: AbundanceObject,
  context: RequestContext,
): Promise<PrintPiece[]> {
  const provider = util.geometryProvider!;
  const found = new Map<string, PrintPiece>();
  for (const { info, leaves } of taggedParts(geometry)) {
    const add = (layers: PrintLayer[]) => {
      const piece: PrintPiece = {
        name: info?.name ?? "",
        material: info?.material ?? "",
        count: info?.needed ?? 1,
        box: joined(layers.map(({ shapes }) => boxOf(shapes))),
        layers,
      };
      const key = sameness(piece);
      const same = found.get(key);
      if (same) same.count += piece.count;
      else found.set(key, piece);
    };

    const flat = leaves.filter(
      (leaf) => leaf.geometryType === "replicad.Drawing",
    );
    const drawings: replicad.Drawing[] = [];
    for (const leaf of flat) {
      drawings.push(
        (await provider.get(leaf.geometry, context)) as replicad.Drawing,
      );
    }
    for (const group of overlappingGroups(drawings)) {
      const drawn = group
        .map((i) => ({
          color: flat[i].color,
          shapes: printShapes(drawings[i]),
        }))
        .filter(({ shapes }) => shapes.length);
      if (!drawn.length) continue;
      const largest = drawn.reduce((a, b) =>
        areaOf(boxOf(b.shapes)) > areaOf(boxOf(a.shapes)) ? b : a,
      );
      const layers = drawn.map(({ color, shapes }) => ({
        color:
          shapes !== largest.shapes && liesOn(shapes, largest.shapes)
            ? String(color)
            : null,
        shapes,
      }));
      // The marks go over the outlines
      add([
        ...layers.filter(({ color }) => color === null),
        ...layers.filter(({ color }) => color !== null),
      ]);
    }

    const solids = leaves
      .filter((leaf) => leaf.geometryType === "replicad.Shape3D")
      .map((leaf) => leaf.geometry);
    if (solids.length) {
      const id = await provider.svgOutline(solids, context);
      const outline = (await provider.get(id, context)) as replicad.Drawing;
      printShapes(outline).forEach((shape) =>
        add([{ color: null, shapes: [shape] }]),
      );
    }
  }
  if (!found.size) {
    throw new Error("There is nothing to print: PDF export needs a shape");
  }
  return [...found.values()];
}
