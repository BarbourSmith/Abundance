/**
 * Finds the copies of a part that came out identical, so a print file can
 * hold one of them. A part's id changes with where it is and what cut it, so
 * the shapes are compared: one copy is turned until its corners land on the
 * other's. It is never flipped, so a left and a right-hand part differ.
 */
import * as replicad from "replicad";
import type { Shape3D } from "replicad";
import { RequestContext } from "./geometryProvider";
import { storedId } from "./lazyTransform";
import { releaseShape } from "./occtWorkarounds";
import * as util from "./util";
import type { AbundanceLeaf, AbundanceObject } from "./util";

type Vec = [number, number, number];
type Corner = { at: Vec; distance: number };

type Outline = {
  faces: number;
  volume: number;
  area: number;
  /**
   * The ends and middles of the edges, from the center of mass, nearest first
   */
  corners: Corner[];
};

const MAX_REMEMBERED = 200;
const remembered = new Map<string, Outline>();

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (v: Vec) => Math.hypot(...v);
const unit = (v: Vec): Vec => {
  const l = length(v);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const isClose = (a: number, b: number, tolerance: number) =>
  Math.abs(a - b) <= tolerance;

/** The solids of a part, or none if it has anything else in it. */
function solidsOf(part: AbundanceObject): AbundanceLeaf[] {
  const solid = util.extractKeepOut(part);
  if (!solid) return [];
  const leaves = util
    .flattenAssembly(solid)
    .filter((leaf) => !util.isReferenceLeaf(leaf));
  return leaves.every((leaf) => util.is3D(leaf)) ? leaves : [];
}

async function outline(
  leaves: AbundanceLeaf[],
  context: RequestContext,
): Promise<Outline> {
  const points: Vec[] = [];
  const center: Vec = [0, 0, 0];
  let [faces, volume, area] = [0, 0, 0];
  for (const leaf of leaves) {
    const shape = (await util.geometryProvider!.get(
      leaf.geometry,
      context,
    )) as Shape3D;
    try {
      const properties = replicad.measureShapeVolumeProperties(shape);
      const own = properties.volume;
      properties.centerOfMass.forEach((c, i) => (center[i] += c * own));
      properties.delete();
      volume += own;
      area += replicad.measureArea(shape);
      for (const face of shape.faces) {
        faces++;
        face.delete();
      }
      for (const edge of shape.edges) {
        for (const position of [0, 0.5, 1]) {
          const point = edge.pointAt(position);
          points.push(point.toTuple() as Vec);
          point.delete();
        }
        edge.delete();
      }
    } finally {
      releaseShape(shape);
    }
  }
  const middle = center.map((c) => c / volume) as Vec;
  const corners = points
    .map((point) => {
      const at = minus(point, middle);
      return { at, distance: length(at) };
    })
    .sort((a, b) => a.distance - b.distance);
  return { faces, volume, area, corners };
}

/** The corners about as far from the center as `distance`. */
function cornersAt(corners: Corner[], distance: number, tolerance: number) {
  let [low, high] = [0, corners.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (corners[middle].distance < distance - tolerance) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (
    end < corners.length &&
    corners[end].distance <= distance + tolerance
  ) {
    end++;
  }
  return corners.slice(low, end);
}

/** Three directions at right angles that turn with two corners. */
function axes(a: Vec, b: Vec): Vec[] {
  const first = unit(a);
  const third = unit(cross(first, b));
  return [first, cross(third, first), third];
}

/** Whether some turn puts every corner of `a` on one of `b`, and back. */
function sameOutline(a: Outline, b: Outline): boolean {
  if (
    a.faces !== b.faces ||
    a.corners.length !== b.corners.length ||
    !a.corners.length ||
    !(a.volume > 0) ||
    !isClose(a.volume, b.volume, a.volume * 1e-6) ||
    !isClose(a.area, b.area, a.area * 1e-6)
  ) {
    return false;
  }
  const farthest = a.corners[a.corners.length - 1];
  const tolerance = farthest.distance * 2e-5;
  if (
    !a.corners.every(({ distance }, i) =>
      isClose(distance, b.corners[i].distance, tolerance),
    )
  ) {
    return false;
  }

  let aside = farthest;
  let most = 0;
  for (const corner of a.corners) {
    const far = length(cross(farthest.at, corner.at));
    if (far > most) [aside, most] = [corner, far];
  }
  // All in one line, which doesn't tell how the part is turned
  if (most < farthest.distance ** 2 * 1e-3) return false;

  const apart = length(minus(farthest.at, aside.at));
  const from = axes(farthest.at, aside.at);
  const lands = (corners: Corner[], on: Corner[], old: Vec[], turned: Vec[]) =>
    corners.every(({ at, distance }) => {
      const along = old.map((axis) => dot(at, axis));
      const moved = [0, 1, 2].map(
        (i) =>
          along[0] * turned[0][i] +
          along[1] * turned[1][i] +
          along[2] * turned[2][i],
      ) as Vec;
      return cornersAt(on, distance, tolerance).some(
        (other) => length(minus(other.at, moved)) <= tolerance * 5,
      );
    });
  for (const one of cornersAt(b.corners, farthest.distance, tolerance)) {
    for (const two of cornersAt(b.corners, aside.distance, tolerance)) {
      if (!isClose(length(minus(one.at, two.at)), apart, tolerance * 2))
        continue;
      const to = axes(one.at, two.at);
      if (
        lands(a.corners, b.corners, from, to) &&
        lands(b.corners, a.corners, to, from)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * For each part, the index of the first one with its name and shape: its own
 * if it is the first. A part that can't be compared counts as its own.
 */
export async function findCopies(
  parts: AbundanceObject[],
  names: string[],
  context: RequestContext,
): Promise<number[]> {
  await util.init();
  const solids = parts.map(solidsOf);
  const outlineOf = async (i: number) => {
    const key = [context.project, ...solids[i].map((l) => l.geometry)].join(
      "|",
    );
    let found = remembered.get(key);
    if (!found) {
      found = await outline(solids[i], context);
      if (remembered.size >= MAX_REMEMBERED) remembered.clear();
      remembered.set(key, found);
    }
    return found;
  };
  const onlyMoved = (i: number, j: number) =>
    solids[i].length === 1 &&
    solids[j].length === 1 &&
    storedId(solids[i][0].geometry) === storedId(solids[j][0].geometry);

  const firsts: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    let first = i;
    const others = firsts.filter(
      (j, at) => j === at && names[j] === names[i] && solids[j].length,
    );
    if (solids[i].length && others.length) {
      try {
        first = others.find((j) => onlyMoved(i, j)) ?? i;
        for (const j of first === i ? others : []) {
          if (sameOutline(await outlineOf(i), await outlineOf(j))) {
            first = j;
            break;
          }
        }
      } catch (error) {
        console.warn("Couldn't compare the copies of a part:", error);
      }
    }
    firsts.push(first);
  }
  return firsts;
}
