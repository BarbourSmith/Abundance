/**
 * An SVG Export draws each part as an outline: a drawing as it is, a 3D part
 * as seen from below (projectionOutline.ts). Parts that overlap are fused into
 * one outline, as they always were, but parts that don't touch are left as
 * they are instead of being fused. Flat shapes that lie wholly on a piece, such
 * as labels and notches, are marks: fused, they would vanish into it, so they
 * are kept apart (cutAndMarks).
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

/** An outline then its holes, as points close enough together to measure by. */
type Polygon = { loops: Point[][]; box: Box; area: number };

/** How far the points of a polygon may stray from the curve they follow. */
const STRAY = 0.005;
/** How close to an edge counts as on it. More than two polygons can stray. */
const ON_EDGE = 0.012;

function pointsAlong(curve: replicad.Curve2D): Point[] {
  if (curve.geomType === "LINE") return [curve.lastPoint as Point];
  const points: Point[] = [];
  const add = (t0: number, a: Point, t1: number, b: Point, depth: number) => {
    const t = (t0 + t1) / 2;
    const middle = curve.value(t) as Point;
    if (depth < 12 && distanceTo(middle, a, b) > STRAY) {
      add(t0, a, t, middle, depth + 1);
      add(t, middle, t1, b, depth + 1);
    } else {
      points.push(b);
    }
  };
  // An S or a whole circle can have its middle on the line between its ends,
  // so start with a few stretches
  const [first, last] = [curve.firstParameter, curve.lastParameter];
  let [t0, a] = [first, curve.value(first) as Point];
  for (let i = 1; i <= 5; i++) {
    const t1 = first + ((last - first) * i) / 5;
    const b = curve.value(t1) as Point;
    add(t0, a, t1, b, 0);
    [t0, a] = [t1, b];
  }
  return points;
}

function distanceTo([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const [dx, dy] = [bx - ax, by - ay];
  const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
  const t = Math.min(1, Math.max(0, along));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t);
}

function polygonOf(shape: Shape2D): Polygon {
  const loops = loopsOf(shape).map((loop) => [
    loop.firstPoint as Point,
    ...loop.curves.flatMap(pointsAlong),
  ]);
  const areas = loopsOf(shape).map((loop, i) => {
    if (!loop.isClosed()) return 0;
    const points = loops[i];
    let twice = 0;
    for (let k = 1; k < points.length; k++) {
      twice +=
        points[k - 1][0] * points[k][1] - points[k][0] * points[k - 1][1];
    }
    return Math.abs(twice) / 2;
  });
  return {
    loops,
    box: boxOf(shape),
    area: areas.slice(1).reduce((left, hole) => left - hole, areas[0]),
  };
}

/**
 * How deep a point is in a piece's material: its distance from the nearest
 * edge, negative off the material, and -Infinity for more than `reach` off it.
 */
function depthIn(piece: Polygon[], point: Point, reach: number): number {
  const [x, y] = point;
  let depth = -Infinity;
  for (const { loops, box } of piece) {
    if (
      x < box[0] - reach ||
      x > box[2] + reach ||
      y < box[1] - reach ||
      y > box[3] + reach
    ) {
      continue;
    }
    let inside = false;
    let nearest = Infinity;
    for (const points of loops) {
      for (let k = 1; k < points.length; k++) {
        const [a, b] = [points[k - 1], points[k]];
        nearest = Math.min(nearest, distanceTo(point, a, b));
        if (
          a[1] > y !== b[1] > y &&
          x < a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1])
        ) {
          inside = !inside;
        }
      }
    }
    depth = Math.max(depth, inside ? nearest : -nearest);
  }
  return depth;
}

const sizeOf = ([x0, y0, x1, y1]: Box) => Math.hypot(x1 - x0, y1 - y0);

/**
 * Whether all of a shape's lines lie on the material of a piece. They may run
 * along its edge, as a cutting line does, but not only there: a shape that
 * fills a hole in a piece, or is the same as the piece, isn't a mark on it.
 *
 * A straight line between two points of the piece may also pass a little outside
 * it. The base of a notch does where the edge curves or turns inward.
 */
function liesOn(mark: Polygon, piece: Polygon[]): boolean {
  const around = piece.filter(({ box }) => !boxesApart(mark.box, box));
  if (!around.length) return false;
  const past = Math.max(
    ON_EDGE,
    Math.min(
      0.15 * sizeOf(mark.box),
      0.01 * Math.max(...around.map(({ box }) => sizeOf(box))),
    ),
  );
  let inside = false;
  for (const points of mark.loops) {
    for (let k = 1; k < points.length; k++) {
      const [a, b] = [points[k - 1], points[k]];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      // Between the places where it crosses an edge, a line is all on the
      // material or all off it
      const cuts = [0, 1];
      for (const { loops } of around) {
        for (const edge of loops) {
          for (let l = 1; l < edge.length; l++) {
            const [c, d] = [edge[l - 1], edge[l]];
            const [ex, ey] = [d[0] - c[0], d[1] - c[1]];
            const cross = dx * ey - dy * ex;
            if (cross === 0) continue;
            const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / cross;
            const u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / cross;
            if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
          }
        }
      }
      cuts.sort((p, q) => p - q);
      const at = (t: number) =>
        depthIn(around, [a[0] + dx * t, a[1] + dy * t], past);
      if (at(0) < -ON_EDGE || at(1) < -ON_EDGE) return false;
      for (let i = 1; i < cuts.length; i++) {
        const depth = at((cuts[i - 1] + cuts[i]) / 2);
        if (depth < -past) return false;
        if (depth > ON_EDGE) inside = true;
      }
    }
  }
  return inside;
}

/**
 * What to cut and what to draw of parts that overlap. The largest shape is
 * the start of a piece. Each smaller one is a mark if it lies wholly on the
 * piece, and otherwise is fused into it: shapes that cross or touch are one
 * outline.
 *
 * Shapes are taken one at a time rather than a drawing at a time, so a drawing
 * can hold marks for several pieces, and one mark that reaches past the edge
 * doesn't take the rest with it.
 * @param solids - The outline of the 3D parts among them, which are never marks
 */
export function cutAndMarks(
  drawings: replicad.Drawing[],
  solids?: replicad.Drawing,
): { cut: replicad.Drawing; marks: Shape2D[] } {
  const marks: Shape2D[] = [];
  let cut = solids;
  let piece = solids && shapesOf(solids).map(polygonOf);
  const shapes = drawings
    .flatMap(shapesOf)
    .map((shape) => ({ shape, polygon: polygonOf(shape) }))
    .sort((a, b) => b.polygon.area - a.polygon.area);
  for (const { shape, polygon } of shapes) {
    heartbeat("sorting marks from the pieces they lie on");
    if (piece && liesOn(polygon, piece)) {
      marks.push(shape);
      continue;
    }
    const drawing = new replicad.Drawing(shape);
    cut = cut ? cut.fuse(drawing) : drawing;
    piece = shapesOf(cut).map(polygonOf);
  }
  return { cut: cut!, marks };
}

const CUT_COLOR = "#000000";
export const MARK_COLOR = "#0000FF";

/**
 * The SVG file: what to cut in black and, if there are marks, those in blue,
 * each in a layer of its own. Laser software goes by the color, Inkscape by the
 * layer. The marks come first, to be drawn before the piece is cut free.
 */
export function svgFile(
  cut: replicad.Drawing,
  marks: replicad.Drawing,
  scaling: number,
): string {
  // Both have to grow from the same point to stay in place
  const center = cut.boundingBox.center;
  const svg = cut.scale(scaling, center).toSVG(scaling);
  if (shapesOf(marks).length === 0) return svg;
  // Thinner than replicad's lines, which would run small letters together
  const layer = (name: string, color: string, body: string) =>
    `<g id="${name}" inkscape:groupmode="layer" inkscape:label="${name}" stroke="${color}" stroke-width="0.03%">${body}</g>`;
  const drawn = shapesOf(marks.scale(scaling, center)).map((shape) =>
    shape instanceof replicad.CompoundBlueprint
      ? shape.toSVGGroup()
      : (shape as replicad.Blueprint).toSVGPath(),
  );
  const [, open, body] = svg.match(/^(<svg [^>]*)>([\s\S]*)<\/svg>\s*$/)!;
  return [
    `${open} xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape">`,
    layer("Marks", MARK_COLOR, drawn.join("")),
    layer("Cut", CUT_COLOR, body.trim()),
    "</svg>",
  ].join("\n");
}
