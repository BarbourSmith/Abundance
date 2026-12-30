/**
 * The sizes on the parts list: how big each part to cut or print came out in
 * the finished design, whichever way it is turned there.
 */
import * as replicad from "replicad";
import type { Drawing, Shape3D } from "replicad";
import { RequestContext } from "./geometryProvider";
import { releaseShape } from "./occtWorkarounds";
import * as util from "./util";
import type { AbundanceLeaf, AbundanceObject, SimplePlane } from "./util";

type Vec = [number, number, number];
type Point2 = [number, number];

export type PartMeasure = {
  /** Side lengths, longest first. Two for a flat sketch. */
  size: number[];
  volume: number;
};

const AXES: Vec[] = [
  [0, 0, 1],
  [0, 1, 0],
  [1, 0, 0],
];
/** A part's largest flat faces settle how it lies; more only cost time. */
const MAX_DIRECTIONS = 12;
const MAX_REMEMBERED = 1000;

/** Measurements by project and geometry, so a change only measures what it changed. */
const remembered = new Map<string, PartMeasure>();

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: Vec): Vec => {
  const length = Math.hypot(...v);
  return [v[0] / length, v[1] / length, v[2] / length];
};

/** Where a point drawn on one plane is on another, seen square on. */
function onPlane([x, y]: Point2, from: SimplePlane, to: SimplePlane): Point2 {
  const up = cross(from.normal as Vec, from.xDir as Vec);
  const point = [0, 1, 2].map(
    (i) => from.origin[i] + x * from.xDir[i] + y * up[i] - to.origin[i],
  ) as Vec;
  const xDir = to.xDir as Vec;
  return [dot(point, xDir), dot(point, cross(to.normal as Vec, xDir))];
}

/** The corners of the outline around some points, in order. */
function convexHull(points: Point2[]): Point2[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: Point2[]) => {
    const hull: Point2[] = [];
    for (const p of list) {
      while (hull.length > 1) {
        const [a, b] = hull.slice(-2);
        const turn =
          (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
        if (turn > 0) break;
        hull.pop();
      }
      hull.push(p);
    }
    return hull.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** The smallest rectangle around some points has a side along their outline. */
function smallestRectangle(points: Point2[]): Point2 {
  const hull = convexHull(points);
  let best: Point2 = [0, 0];
  let bestArea = Infinity;
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) return;
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    let [minU, maxU, minV, maxV] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, y] of hull) {
      const u = x * ux + y * uy;
      const v = y * ux - x * uy;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      best = [maxU - minU, maxV - minV];
    }
  });
  return best;
}

/**
 * The sides of the smallest box that holds the points with one of its faces
 * square to one of `directions`, longest first.
 */
export function tightSize(points: Vec[], directions: Vec[]): number[] {
  let best: number[] = [0, 0, 0];
  let bestVolume = Infinity;
  for (const up of directions) {
    const across = unit(
      cross(Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], up),
    );
    const along = cross(up, across);
    let [low, high] = [Infinity, -Infinity];
    const flat = points.map((p): Point2 => {
      const height = dot(p, up);
      low = Math.min(low, height);
      high = Math.max(high, height);
      return [dot(p, across), dot(p, along)];
    });
    const sides = [...smallestRectangle(flat), high - low];
    const volume = sides[0] * sides[1] * sides[2];
    if (volume < bestVolume) {
      bestVolume = volume;
      best = sides;
    }
  }
  return best.sort((a, b) => b - a);
}

/** Measure one part, which a cut may have left in several pieces. */
async function measure(
  leaves: AbundanceLeaf[],
  context: RequestContext,
): Promise<PartMeasure | null> {
  const points: Vec[] = [];
  // Corners of each sketch, on the plane of the first one
  const flat: Point2[] = [];
  const faces: { normal: Vec; area: number }[] = [];
  let volume = 0;

  for (const leaf of leaves) {
    const shape = await util.geometryProvider!.get(leaf.geometry, context);
    try {
      if (util.is2D(leaf)) {
        const { bounds } = (shape as Drawing).boundingBox;
        for (const [x] of bounds) {
          for (const [, y] of bounds) {
            flat.push(onPlane([x, y], leaf.plane, leaves[0].plane));
          }
        }
        continue;
      }
      const solid = shape as Shape3D;
      volume += replicad.measureVolume(solid);
      const { vertices } = solid.mesh({
        tolerance: 0.1,
        angularTolerance: 0.05,
      });
      for (let i = 0; i < vertices.length; i += 3) {
        points.push([vertices[i], vertices[i + 1], vertices[i + 2]]);
      }
      for (const face of solid.faces) {
        if (face.geomType === "PLANE") {
          const normal = face.normalAt();
          faces.push({
            normal: unit(normal.toTuple()),
            area: replicad.measureArea(face),
          });
          normal.delete();
        }
        face.delete();
      }
    } finally {
      releaseShape(shape);
    }
  }
  if (!points.length) {
    if (!flat.length) return null;
    const size = smallestRectangle(flat).sort((a, b) => b - a);
    return { size, volume: 0 };
  }

  const directions: Vec[] = [];
  faces.sort((a, b) => b.area - a.area);
  for (const { normal } of faces) {
    if (directions.length === MAX_DIRECTIONS) break;
    if (!directions.some((other) => Math.abs(dot(other, normal)) > 0.99999)) {
      directions.push(normal);
    }
  }
  return {
    size: tightSize(points, directions.length ? directions : AXES),
    volume,
  };
}

/**
 * Measure the parts to cut or print in a design. Returns one result for each
 * entry extractBomList finds in it, in the same order: null for things to buy,
 * and for anything that can't be measured.
 */
export async function measureParts(
  assembly: AbundanceObject,
  context: RequestContext,
): Promise<(PartMeasure | null)[]> {
  await util.init();
  const nodes: AbundanceObject[] = [];
  util.walkAssembly(assembly, (node) => nodes.push(node));

  const results: (PartMeasure | null)[] = [];
  for (const node of nodes) {
    const entries = (Array.isArray(node.bom) ? node.bom : []) as any[];
    let found: PartMeasure | null = null;
    if (entries.some((entry) => entry?.madeBy)) {
      const solid = util.extractKeepOut(node);
      const leaves = solid
        ? util
            .flattenAssembly(solid)
            .filter((leaf) => util.is2D(leaf) || util.is3D(leaf))
            .filter((leaf) => !util.isReferenceLeaf(leaf))
        : [];
      const key = [context.project, ...leaves.map((l) => l.geometry)].join("|");
      found = remembered.get(key) ?? null;
      if (!found && leaves.length) {
        try {
          found = await measure(leaves, context);
        } catch (error) {
          console.warn("Couldn't measure a part for the parts list:", error);
        }
        if (found) {
          if (remembered.size >= MAX_REMEMBERED) remembered.clear();
          remembered.set(key, found);
        }
      }
    }
    results.push(...entries.map((entry) => (entry?.madeBy ? found : null)));
  }
  return results;
}
