/**
 * An SVG Export draws each part as an outline: a drawing as it is, a 3D part
 * as seen from below (projectionOutline.ts). Parts that overlap are fused into
 * one outline, as they always were, but parts that don't touch are left as
 * they are instead of being fused.
 *
 * Fusing every part was what made a plan with a lot of text fail to export (a
 * cut plan of three sheets with about 1,500 letters as labels). replicad's 2D
 * fuse compares each new part with everything fused so far, and the curves it
 * makes along the way aren't freed until it returns: one at a time, 80 of the
 * plan's 1,515 drawings took two minutes and filled OpenCascade's 4 GB of
 * memory, which then crashed ("index out of bounds"). Drawn 1 mm thick, the
 * plan's 3D fuse ran past the worker's five-minute limit, and projecting the
 * result would have taken another six. Outlining parts one at a time and
 * fusing only those that overlap keeps the work in proportion to the number
 * of parts.
 */
import * as replicad from "replicad";
import { heartbeat } from "./progress";

type Point = [number, number];
type Shape2D = replicad.Blueprint | replicad.CompoundBlueprint;

/** The shapes of a drawing, each an outline or an outline with holes. */
export function shapesOf(drawing: replicad.Drawing): Shape2D[] {
  //@ts-expect-error - ignore access of private innerShape field
  const inner = drawing.innerShape;
  if (!inner) return [];
  if (inner instanceof replicad.Blueprints) {
    return inner.blueprints.flatMap((shape: any) =>
      shape instanceof replicad.Blueprints ? shape.blueprints : [shape],
    );
  }
  return [inner];
}

/** The loops of a shape: an outline, then its holes. */
const loopsOf = (shape: Shape2D): replicad.Blueprint[] =>
  shape instanceof replicad.CompoundBlueprint ? shape.blueprints : [shape];

/** [xMin, yMin, xMax, yMax] */
type Box = [number, number, number, number];

const boxOf = (shape: { boundingBox: replicad.BoundingBox2d }): Box => {
  const [[x0, y0], [x1, y1]] = shape.boundingBox.bounds;
  return [x0, y0, x1, y1];
};

const boxesApart = (a: Box, b: Box) =>
  a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1];

const boxHas = (box: Box, [x, y]: Point) =>
  x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];

/** A drawing with the boxes the overlap test looks at worked out once. */
interface Part {
  box: Box;
  shapes: { box: Box; loops: { loop: replicad.Blueprint; box: Box }[] }[];
}

function partOf(drawing: replicad.Drawing): Part | undefined {
  const shapes = shapesOf(drawing).map((shape) => ({
    box: boxOf(shape),
    loops: loopsOf(shape).map((loop) => ({ loop, box: boxOf(loop) })),
  }));
  if (!shapes.length) return undefined;
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const shape of shapes) {
    box[0] = Math.min(box[0], shape.box[0]);
    box[1] = Math.min(box[1], shape.box[1]);
    box[2] = Math.max(box[2], shape.box[2]);
    box[3] = Math.max(box[3], shape.box[3]);
  }
  return { box, shapes };
}

/** Whether two loops cross or touch anywhere. */
function loopsMeet(a: replicad.Blueprint, b: replicad.Blueprint): boolean {
  const oc = replicad.getOC() as any;
  let intersector: any;
  try {
    for (const curveA of a.curves) {
      const boxA = boxOf(curveA);
      for (const curveB of b.curves) {
        if (boxesApart(boxA, boxOf(curveB))) continue;
        intersector ??= new oc.Geom2dAPI_InterCurveCurve();
        intersector.Init(curveA.wrapped, curveB.wrapped, 1e-9);
        if (intersector.NbPoints() > 0 || intersector.NbSegments() > 0) {
          return true;
        }
      }
    }
    return false;
  } finally {
    intersector?.delete();
  }
}

/** Whether a point is inside a part's material (not in one of its holes). */
function hasMaterialAt(part: Part, point: Point): boolean {
  if (!boxHas(part.box, point)) return false;
  return part.shapes.some(({ box, loops: [outline, ...holes] }) => {
    if (!boxHas(box, point)) return false;
    if (!outline.loop.isClosed() || !outline.loop.isInside(point)) return false;
    return !holes.some(
      (hole) => boxHas(hole.box, point) && hole.loop.isInside(point),
    );
  });
}

/**
 * Whether two drawings share any area or touch. Loops that don't meet are
 * either apart or one inside the other, so beyond that one point of each loop
 * is enough to tell.
 */
function partsOverlap(a: Part, b: Part): boolean {
  if (boxesApart(a.box, b.box)) return false;
  const loopsA = a.shapes.flatMap((shape) => shape.loops);
  const loopsB = b.shapes.flatMap((shape) => shape.loops);
  for (const loopA of loopsA) {
    if (boxesApart(loopA.box, b.box)) continue;
    for (const loopB of loopsB) {
      if (boxesApart(loopA.box, loopB.box)) continue;
      if (loopsMeet(loopA.loop, loopB.loop)) return true;
    }
  }
  return (
    loopsA.some(({ loop }) => hasMaterialAt(b, loop.firstPoint)) ||
    loopsB.some(({ loop }) => hasMaterialAt(a, loop.firstPoint))
  );
}

/**
 * The drawings sorted into groups that overlap or touch, directly or through
 * others in the group, as lists of their indexes. A drawing that overlaps no
 * other is a group of its own. Groups come in the order of their first
 * drawing.
 *
 * Only drawings whose boxes overlap are compared: a sweep along x finds them
 * without comparing every pair.
 */
export function overlappingGroups(drawings: replicad.Drawing[]): number[][] {
  const parts = drawings.map(partOf);
  const parent = drawings.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const order = parts
    .map((_, i) => i)
    .filter((i) => parts[i])
    .sort((i, j) => parts[i]!.box[0] - parts[j]!.box[0]);
  for (let k = 0; k < order.length; k++) {
    const a = parts[order[k]]!;
    for (let l = k + 1; l < order.length; l++) {
      const b = parts[order[l]]!;
      if (b.box[0] > a.box[2]) break;
      if (b.box[1] > a.box[3] || a.box[1] > b.box[3]) continue;
      const [rootA, rootB] = [root(order[k]), root(order[l])];
      if (rootA === rootB) continue;
      heartbeat("finding parts that overlap");
      if (partsOverlap(a, b)) {
        parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
      }
    }
  }
  const groups = new Map<number, number[]>();
  drawings.forEach((_, i) => {
    const group = root(i);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(i);
  });
  return [...groups.values()];
}

/** The drawings as one, side by side, without fusing them. */
export function combineDrawings(
  drawings: replicad.Drawing[],
): replicad.Drawing {
  const shapes = drawings.flatMap(shapesOf);
  if (shapes.length === 0) return new replicad.Drawing();
  if (shapes.length === 1) return new replicad.Drawing(shapes[0]);
  return new replicad.Drawing(new replicad.Blueprints(shapes));
}
