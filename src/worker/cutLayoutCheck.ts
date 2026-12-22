/**
 * Checks a Cut Layout for parts that overlap, sit too close together or reach
 * off their sheet, and moves parts that overlap onto further sheets.
 *
 * The nesting engine can return a layout with one part on top of others and
 * still count every part as placed, and a layout arranged by hand can overlap
 * too. Nothing here trusts where a layout came from: it works from the parts'
 * flat outlines and their placements alone.
 *
 * Keep this file free of imports, so it can run anywhere and be tested
 * without the CAD kernel.
 */

export type OutlinePoint = { x: number; y: number };

/** Where a part sits on its sheet: turned about its centre, then moved. */
export type PartPlacement = {
  id: number | string;
  rotate: number;
  translate: OutlinePoint;
};

export type SheetSize = { width: number; height: number };

export type LayoutProblems = {
  /** Pairs of parts on one sheet that overlap or are closer than allowed. */
  conflicts: { sheet: number; a: number; b: number }[];
  /**
   * Parts lying wholly within another part's outline. Outlines leave out
   * holes, so this is a part on top of another, or a part sitting in a hole.
   */
  inside: { sheet: number; inner: number; outer: number }[];
  /** Parts that reach past the edge of their sheet. */
  offSheet: { sheet: number; id: number }[];
  /** Parts with no placement on any sheet. */
  unplaced: number[];
};

type Box = { minX: number; minY: number; maxX: number; maxY: number };

type PlacedPart = { id: number; outline: OutlinePoint[]; box: Box };

/**
 * A part's outline where a placement puts it. The outline is centred on the
 * part's bounding box, as prepShapesForLayout makes it, and the transform is
 * the one applyLayout gives the part itself.
 */
export function placedOutline(
  outline: OutlinePoint[],
  placement: PartPlacement,
): OutlinePoint[] {
  const radians = (placement.rotate * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const { x: dx, y: dy } = placement.translate;
  return outline.map(({ x, y }) => ({
    x: x * cos - y * sin + dx,
    y: x * sin + y * cos + dy,
  }));
}

function boxOf(points: OutlinePoint[]): Box {
  const box = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
  for (const { x, y } of points) {
    if (x < box.minX) box.minX = x;
    if (y < box.minY) box.minY = y;
    if (x > box.maxX) box.maxX = x;
    if (y > box.maxY) box.maxY = y;
  }
  return box;
}

/** Whether two boxes come within `gap` of each other. */
function boxesWithin(a: Box, b: Box, gap: number): boolean {
  return (
    a.minX - b.maxX < gap &&
    b.minX - a.maxX < gap &&
    a.minY - b.maxY < gap &&
    b.minY - a.maxY < gap
  );
}

/** How far `p` is to the left of the line from `a` to `b` (negative: right). */
function sideOf(a: OutlinePoint, b: OutlinePoint, p: OutlinePoint): number {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length === 0) return 0;
  return ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / length;
}

/**
 * Whether two segments cross at a point inside both of them. Segments that
 * only touch, or lie along each other, do not count.
 */
function segmentsCross(
  a1: OutlinePoint,
  a2: OutlinePoint,
  b1: OutlinePoint,
  b2: OutlinePoint,
  tolerance: number,
): boolean {
  const s1 = sideOf(a1, a2, b1);
  const s2 = sideOf(a1, a2, b2);
  if (!(
    (s1 > tolerance && s2 < -tolerance) ||
    (s1 < -tolerance && s2 > tolerance)
  )) {
    return false;
  }
  const s3 = sideOf(b1, b2, a1);
  const s4 = sideOf(b1, b2, a2);
  return (
    (s3 > tolerance && s4 < -tolerance) || (s3 < -tolerance && s4 > tolerance)
  );
}

function pointToSegment(
  p: OutlinePoint,
  a: OutlinePoint,
  b: OutlinePoint,
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  let t =
    lengthSquared === 0
      ? 0
      : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The distance between two segments that do not cross. */
function segmentDistance(
  a1: OutlinePoint,
  a2: OutlinePoint,
  b1: OutlinePoint,
  b2: OutlinePoint,
): number {
  return Math.min(
    pointToSegment(a1, b1, b2),
    pointToSegment(a2, b1, b2),
    pointToSegment(b1, a1, a2),
    pointToSegment(b2, a1, a2),
  );
}

function isInside(polygon: OutlinePoint[], point: OutlinePoint): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function distanceToOutline(
  polygon: OutlinePoint[],
  point: OutlinePoint,
): number {
  let nearest = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    nearest = Math.min(nearest, pointToSegment(point, polygon[j], polygon[i]));
  }
  return nearest;
}

/** Inside the outline and not on its edge. */
function isWellInside(
  polygon: OutlinePoint[],
  point: OutlinePoint,
  tolerance: number,
): boolean {
  return (
    isInside(polygon, point) && distanceToOutline(polygon, point) > tolerance
  );
}

/**
 * A point inside an outline: the middle of the widest stretch of a horizontal
 * line through it. The line is put between two vertex heights so that it
 * crosses edges rather than touching corners.
 */
function interiorPoint(polygon: OutlinePoint[]): OutlinePoint | undefined {
  const heights = [...new Set(polygon.map((p) => p.y))].sort((a, b) => a - b);
  if (heights.length < 2) return undefined;
  // The pair of neighbouring heights furthest apart gives the most room.
  let y = (heights[0] + heights[1]) / 2;
  let room = heights[1] - heights[0];
  for (let i = 1; i + 1 < heights.length; i++) {
    if (heights[i + 1] - heights[i] > room) {
      room = heights[i + 1] - heights[i];
      y = (heights[i] + heights[i + 1]) / 2;
    }
  }
  const crossings: number[] = [];
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > y !== b.y > y) {
      crossings.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
    }
  }
  crossings.sort((a, b) => a - b);
  let best: OutlinePoint | undefined;
  let widest = 0;
  for (let i = 0; i + 1 < crossings.length; i += 2) {
    const width = crossings[i + 1] - crossings[i];
    if (width > widest) {
      widest = width;
      best = { x: (crossings[i] + crossings[i + 1]) / 2, y };
    }
  }
  return best;
}

/**
 * Whether any of the points that show one outline reaching into another lie
 * well inside `other`: its corners, the middles of its edges and a point from
 * its inside. Corners catch one part poking into another, edge middles catch
 * parts that overlap along shared edges, and the inside point catches a part
 * lying wholly within another or exactly on top of it.
 */
function reachesInto(
  part: OutlinePoint[],
  other: PlacedPart,
  tolerance: number,
): boolean {
  const within = (p: OutlinePoint) =>
    p.x > other.box.minX &&
    p.x < other.box.maxX &&
    p.y > other.box.minY &&
    p.y < other.box.maxY &&
    isWellInside(other.outline, p, tolerance);
  for (let i = 0, j = part.length - 1; i < part.length; j = i++) {
    if (within(part[i])) return true;
    const middle = {
      x: (part[i].x + part[j].x) / 2,
      y: (part[i].y + part[j].y) / 2,
    };
    if (within(middle)) return true;
  }
  const inner = interiorPoint(part);
  return inner !== undefined && within(inner);
}

/** The edges of `part` that come within `gap` of `box`. */
function edgesNear(part: PlacedPart, box: Box, gap: number) {
  const edges: [OutlinePoint, OutlinePoint][] = [];
  const points = part.outline;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j];
    const b = points[i];
    if (
      Math.min(a.x, b.x) - box.maxX < gap &&
      box.minX - Math.max(a.x, b.x) < gap &&
      Math.min(a.y, b.y) - box.maxY < gap &&
      box.minY - Math.max(a.y, b.y) < gap
    ) {
      edges.push([a, b]);
    }
  }
  return edges;
}

/** Whether every corner of `part` is inside `other` or on its edge. */
function liesWithin(
  part: OutlinePoint[],
  other: PlacedPart,
  tolerance: number,
): boolean {
  return part.every(
    (p) =>
      isInside(other.outline, p) ||
      distanceToOutline(other.outline, p) <= tolerance,
  );
}

/** How two placed parts are in each other's way. */
type Conflict = "overlap" | "firstInside" | "secondInside";

/**
 * How two placed parts are in each other's way, if they are: they overlap or
 * come closer than `minGap`, or one lies wholly within the other's outline.
 * With a `minGap` of zero, parts that only touch are fine.
 */
function conflictBetween(
  a: PlacedPart,
  b: PlacedPart,
  minGap: number,
  tolerance: number,
): Conflict | undefined {
  if (!boxesWithin(a.box, b.box, Math.max(minGap, 0))) {
    return undefined;
  }
  const edgesA = edgesNear(a, b.box, minGap);
  const edgesB = edgesNear(b, a.box, minGap);
  for (const [a1, a2] of edgesA) {
    for (const [b1, b2] of edgesB) {
      if (segmentsCross(a1, a2, b1, b2, tolerance)) return "overlap";
      if (minGap > 0 && segmentDistance(a1, a2, b1, b2) < minGap) {
        return "overlap";
      }
    }
  }
  const firstReaches = reachesInto(a.outline, b, tolerance);
  const secondReaches = reachesInto(b.outline, a, tolerance);
  if (!firstReaches && !secondReaches) {
    return undefined;
  }
  // No edges cross, so a part that reaches into the other lies wholly within
  // it, unless the two overlap along edges they share.
  const firstWithin = firstReaches && liesWithin(a.outline, b, tolerance);
  const secondWithin = secondReaches && liesWithin(b.outline, a, tolerance);
  if (firstWithin && !secondWithin) return "firstInside";
  if (secondWithin && !firstWithin) return "secondInside";
  return "overlap";
}

/** Lengths below this count as zero for a sheet of the given size. */
function toleranceFor(sheet: SheetSize): number {
  return 1e-6 * Math.max(sheet.width, sheet.height, 1);
}

function placeSheet(
  outlines: OutlinePoint[][],
  sheet: PartPlacement[],
): PlacedPart[] {
  const placed: PlacedPart[] = [];
  for (const placement of sheet) {
    const id = Number(placement.id);
    const outline = outlines[id];
    // A placement for a part that isn't there has nothing to check.
    if (!outline || outline.length < 3) continue;
    const moved = placedOutline(outline, placement);
    placed.push({ id, outline: moved, box: boxOf(moved) });
  }
  return placed;
}

function conflictsOn(
  parts: PlacedPart[],
  minGap: number,
  tolerance: number,
): [number, number, Conflict][] {
  const pairs: [number, number, Conflict][] = [];
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const conflict = conflictBetween(parts[i], parts[j], minGap, tolerance);
      if (conflict) {
        pairs.push([i, j, conflict]);
      }
    }
  }
  return pairs;
}

/**
 * Everything wrong with a layout: parts on one sheet that overlap or come
 * closer than `minGap`, parts lying within another part's outline, parts
 * reaching off their sheet, and parts with no placement.
 *
 * `outlines[n]` is the flat outline of part `n`, centred on its bounding box;
 * placements name parts by that index. Placements are relative to the sheet's
 * corner, so every sheet spans 0 to its width and height.
 */
export function checkLayout(
  outlines: OutlinePoint[][],
  placements: PartPlacement[][],
  sheet: SheetSize,
  minGap = 0,
): LayoutProblems {
  const tolerance = toleranceFor(sheet);
  const problems: LayoutProblems = {
    conflicts: [],
    inside: [],
    offSheet: [],
    unplaced: [],
  };
  const seen = new Set<number>();
  placements.forEach((sheetPlacements, sheetIndex) => {
    const parts = placeSheet(outlines, sheetPlacements);
    for (const part of parts) {
      seen.add(part.id);
      if (
        part.box.minX < -tolerance ||
        part.box.minY < -tolerance ||
        part.box.maxX > sheet.width + tolerance ||
        part.box.maxY > sheet.height + tolerance
      ) {
        problems.offSheet.push({ sheet: sheetIndex, id: part.id });
      }
    }
    for (const [i, j, conflict] of conflictsOn(parts, minGap, tolerance)) {
      if (conflict === "overlap") {
        problems.conflicts.push({
          sheet: sheetIndex,
          a: parts[i].id,
          b: parts[j].id,
        });
      } else {
        const [inner, outer] = conflict === "firstInside" ? [i, j] : [j, i];
        problems.inside.push({
          sheet: sheetIndex,
          inner: parts[inner].id,
          outer: parts[outer].id,
        });
      }
    }
  });
  for (let id = 0; id < outlines.length; id++) {
    if (!seen.has(id)) problems.unplaced.push(id);
  }
  return problems;
}

/**
 * Make a layout free of overlaps by moving parts onto further sheets. A part
 * lying within another part's outline counts as overlapping it: nesting never
 * puts a part in another part's hole.
 *
 * On each sheet the part in conflict with the most others is taken off,
 * until none are left in conflict; of two parts equally at fault the one
 * placed later goes. Each part taken off keeps its position and rotation and
 * goes onto the first added sheet where it conflicts with nothing, so parts
 * that never touched each other share a sheet.
 *
 * Returns the new placements and the ids of the parts moved. A layout with no
 * conflicts comes back as it was given.
 */
export function separateConflicts(
  outlines: OutlinePoint[][],
  placements: PartPlacement[][],
  sheet: SheetSize,
  minGap = 0,
): { placements: PartPlacement[][]; moved: number[] } {
  const tolerance = toleranceFor(sheet);
  const kept: PartPlacement[][] = [];
  const removed: { placement: PartPlacement; part: PlacedPart }[] = [];
  for (const sheetPlacements of placements) {
    const parts = placeSheet(outlines, sheetPlacements);
    const pairs = conflictsOn(parts, minGap, tolerance);
    if (pairs.length === 0) {
      kept.push(sheetPlacements);
      continue;
    }
    const gone = new Set<number>();
    for (;;) {
      const counts = new Array(parts.length).fill(0);
      for (const [i, j] of pairs) {
        if (gone.has(i) || gone.has(j)) continue;
        counts[i]++;
        counts[j]++;
      }
      let worst = -1;
      for (let i = 0; i < parts.length; i++) {
        if (counts[i] > 0 && (worst === -1 || counts[i] >= counts[worst])) {
          worst = i;
        }
      }
      if (worst === -1) break;
      gone.add(worst);
    }
    const byId = new Map(sheetPlacements.map((p) => [Number(p.id), p]));
    kept.push(
      sheetPlacements.filter(
        (placement) =>
          !parts.some(
            (part, i) => gone.has(i) && part.id === Number(placement.id),
          ),
      ),
    );
    for (const i of [...gone].sort((a, b) => a - b)) {
      removed.push({ placement: byId.get(parts[i].id)!, part: parts[i] });
    }
  }
  if (removed.length === 0) {
    return { placements, moved: [] };
  }
  const added: { placement: PartPlacement; part: PlacedPart }[][] = [];
  for (const entry of removed) {
    const home = added.find((others) =>
      others.every(
        (other) => !conflictBetween(entry.part, other.part, minGap, tolerance),
      ),
    );
    if (home) {
      home.push(entry);
    } else {
      added.push([entry]);
    }
  }
  return {
    placements: [
      ...kept,
      ...added.map((entries) => entries.map((entry) => entry.placement)),
    ],
    moved: removed.map((entry) => entry.part.id),
  };
}

function countOf(count: number, noun: string): string {
  return count + " " + noun + (count === 1 ? "" : "s");
}

function sheetList(sheets: number[]): string {
  const numbers = [...new Set(sheets)].sort((a, b) => a - b).map((s) => s + 1);
  return (numbers.length === 1 ? "sheet " : "sheets ") + numbers.join(", ");
}

/**
 * What to tell the user about a layout's problems, or undefined when there
 * are none. Sheets are counted from 1, as the atom's panel counts them.
 */
export function describeProblems(problems: LayoutProblems): string | undefined {
  const messages: string[] = [];
  if (problems.conflicts.length > 0) {
    const parts = new Set<number>();
    for (const { a, b } of problems.conflicts) {
      parts.add(a);
      parts.add(b);
    }
    messages.push(
      countOf(parts.size, "part") +
        " overlap on " +
        sheetList(problems.conflicts.map((c) => c.sheet)) +
        ": move them apart or press Compute Layout.",
    );
  }
  if (problems.inside.length > 0) {
    const parts = new Set(problems.inside.map((p) => p.inner));
    const one = parts.size === 1;
    messages.push(
      countOf(parts.size, "part") +
        (one ? " lies" : " lie") +
        " within another part's outline on " +
        sheetList(problems.inside.map((p) => p.sheet)) +
        ": that is fine in a hole, otherwise move " +
        (one ? "it." : "them."),
    );
  }
  if (problems.offSheet.length > 0) {
    const one = problems.offSheet.length === 1;
    messages.push(
      countOf(problems.offSheet.length, "part") +
        (one ? " reaches" : " reach") +
        " past the edge of " +
        sheetList(problems.offSheet.map((p) => p.sheet)) +
        ": move " +
        (one ? "it" : "them") +
        " back on or use a bigger sheet.",
    );
  }
  if (problems.unplaced.length > 0) {
    const one = problems.unplaced.length === 1;
    messages.push(
      countOf(problems.unplaced.length, "part") +
        (one ? " has" : " have") +
        " no place on a sheet: press Compute Layout.",
    );
  }
  return messages.length > 0 ? messages.join(" ") : undefined;
}
