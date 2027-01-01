import { proxy } from "comlink";
import { PolygonPacker, type PlacementJudge } from "polygon-packer";
import type PlacementWrapper from "polygon-packer/src/placement-wrapper";
import type { DisplayCallback } from "polygon-packer/src/types";
import { Drawing, Face, Shape3D } from "replicad";
import { RequestContext } from "./geometryProvider";
import {
  checkLayout,
  describeProblems,
  placedOutline,
  separateConflicts,
} from "./cutLayoutCheck";
import { sheetCenter, type CutLayoutSheetInfo } from "./cutLayoutSheets";
import { releaseShape } from "./occtWorkarounds";
import { reportCadProgress } from "./progress";
import type { AbundanceLeaf, AbundanceObject } from "./util";
import * as util from "./util";
import shrinkWrap from "replicad-shrink-wrap";
import * as replicad from "replicad";

type SimpleXY = { x: number; y: number };

type OrientationConfig = {
  units: "MM" | "inches";
};

type Orientation = {
  downwardFaceIndex: number;
  // The part's face count and the chosen face's outward normal when this
  // orientation was picked. If either no longer matches, the part has changed
  // shape and the face index points at a different face.
  faceCount?: number;
  faceNormal?: [number, number, number];
};

function normalOf(face: Face): [number, number, number] {
  const n = face.normalAt();
  return [n.x, n.y, n.z];
}

/** Thrown when saved orientations belong to parts that have since changed. */
const STALE_ORIENTATIONS = "Saved orientations no longer match the parts";

type LayoutConfig = {
  width: number;
  height: number;
  partPadding: number;
  units?: string;
  rotations: number;
  searchMinutes?: number;
};

type Placement = {
  id: number | string;
  rotate: number;
  translate: SimpleXY;
};

type ShapeForLayout = {
  // Index of this shape in the shapesForLayout array. This is the same id space
  // that the nesting engine reports placements in, and the same one applyLayout
  // uses to match a placement back to a leaf, so it must stay a sequential index.
  id: number;
  shape: any; // Replace 'any' with the actual face type if available
};

type OrientationCandidate = {
  face: Face;
  offset: number;
  faceIndex: number;
  thickness: number;
  innerWires: number;
};

const rotateMemoCache = new Map<
  string,
  [AbundanceObject, ShapeForLayout[], string]
>();

/**
 * Explicitly clear the rotate memoization cache to free up memory in worker
 * Called periodically to prevent memory accumulation with multiple CutLayout computations
 */
function clearRotateCache() {
  // Dispose of any Three.js resources if they exist
  rotateMemoCache.forEach((value) => {
    // The cache stores [AbundanceObject, ShapeForLayout[], string]
    // No explicit disposal needed here as the objects will be garbage collected
  });
  rotateMemoCache.clear();
}

async function orient(
  assembly: AbundanceObject,
  orientationConfig: OrientationConfig,
  context: RequestContext,
): Promise<[AbundanceObject, Orientation[]]> {
  console.log("orient called.");
  const orientations: Orientation[] = await rotateForLayout(assembly, context);
  console.log("picked orientations: ", orientations);
  const orientedAssembly = await displayOrientation(
    assembly,
    orientations,
    orientationConfig,
    context,
  );
  return [orientedAssembly, orientations];
}

async function displayOrientation(
  assembly: AbundanceObject,
  orientations: Orientation[],
  orientationConfig: OrientationConfig,
  context: RequestContext,
): Promise<AbundanceObject> {
  console.log("displayOrientation called.");
  const getCacheId = (geom: string, index: number, xOffset: number) => {
    return `faceToXY-v2-${index}-${geom}-${xOffset}`;
  };
  const padding = 1; //orientationConfig.units === "MM" ? 25 : 1;

  const bottomLeftTarget = { x: 0, y: 0 };
  let index = 0;
  const result = util.actOnLeafs(assembly, async (leaf: AbundanceLeaf) => {
    if (util.is2D(leaf)) {
      leaf.plane = util.XYPlane;
      const geom = (await util.geometryProvider!.get(
        leaf.geometry,
        context,
      )) as Drawing;
      const bbox = geom.boundingBox;
      leaf.geometry = await util.geometryProvider!.move(
        leaf.geometry,
        bottomLeftTarget.x - bbox.bounds[0][0],
        bottomLeftTarget.y - bbox.bounds[0][1],
        0,
        context,
      );
      // A box the sketch came with is for where it was. Later moves keep a
      // part's box, so one left here would be taken for where it is now.
      delete leaf.boundingBox;
      bottomLeftTarget.x += bbox.width + padding;
      return leaf;
    }
    if (!util.is3D(leaf)) {
      // Wire or point3d get passed through.
      return leaf;
    }
    if (leaf.tags.includes("unorientable")) {
      // rotateForLayout never pushed an orientation entry for this leaf (it has
      // no faces to orient on), so don't consume one here either.
      return leaf;
    }
    // Peek at the geometry before consuming an orientations[] slot: a leaf whose
    // tags weren't refreshed since rotateForLayout (e.g. cached orientations reused
    // via saveAndDisplayOrientations) may still lack a face to orient on.
    const geomForFaceCheck = (await util.geometryProvider!.get(
      leaf.geometry,
      context,
    )) as Shape3D;
    if (geomForFaceCheck.faces.length === 0) {
      leaf.tags.push("unorientable");
      return leaf;
    }
    let targetFaceIndex = orientations[index].downwardFaceIndex;
    const { faceCount: savedFaceCount, faceNormal: savedNormal } =
      orientations[index];
    index++;
    // Check before the cache below: a changed part can have been displayed
    // (and cached) earlier, and a cache hit would skip any later check.
    if (savedFaceCount !== undefined || savedNormal !== undefined) {
      const part = (await util.geometryProvider!.get(
        leaf.geometry,
        context,
      )) as Shape3D;
      if (
        savedFaceCount !== undefined &&
        part.faces.length !== savedFaceCount
      ) {
        throw new Error(STALE_ORIENTATIONS);
      }
      if (savedNormal !== undefined) {
        const [x, y, z] = normalOf(
          part.faces[targetFaceIndex % part.faces.length],
        );
        const dot =
          x * savedNormal[0] + y * savedNormal[1] + z * savedNormal[2];
        if (dot < 0.999) {
          throw new Error(STALE_ORIENTATIONS);
        }
      }
    }
    const batchId = getCacheId(
      leaf.geometry,
      targetFaceIndex,
      bottomLeftTarget.x,
    );

    // Extra batching logic to ensure that we can get cache hits on the "addSingular" operation below.
    const cachedResultOrContext: AbundanceObject | RequestContext =
      await util.geometryProvider!.startBatchOperation(context, batchId);
    if (util.isAbundanceObject(cachedResultOrContext)) {
      bottomLeftTarget.x =
        (cachedResultOrContext.boundingBox?.max[0] || 0) + padding; // Update bottomLeftTarget for next leaf
      return cachedResultOrContext as AbundanceLeaf; // Return cached result if available
    }
    const geom = (await util.geometryProvider!.get(
      leaf.geometry,
      cachedResultOrContext,
    )) as Shape3D;
    // `faces` re-traverses the shape's topology on every access, so read it once
    // instead of calling it twice for the length check and the lookup.
    const faces = geom.faces;
    targetFaceIndex = targetFaceIndex % faces.length; // Ensure the index is within bounds

    let result = moveFaceToCuttingPlane(geom, faces[targetFaceIndex]);

    // Translate and rotate so we accumulate a nonoverlapping stack
    const angle = minWidthRotation(result);
    if (angle !== 0) {
      result = result.rotate(angle, [0, 0, 0], [0, 0, 1]);
    }
    let bbox = result.boundingBox;
    result = result.translate(
      bottomLeftTarget.x - bbox.bounds[0][0],
      bottomLeftTarget.y - bbox.bounds[0][1],
      0,
    );
    bbox = result.boundingBox;
    bottomLeftTarget.x += bbox.width + padding;

    leaf.boundingBox = { min: bbox.bounds[0], max: bbox.bounds[1] };
    leaf.geometry = await util.geometryProvider!.addSingularToCache(
      result,
      cachedResultOrContext,
      batchId,
      [], // args are already integrated into batchId.
    );
    await util.geometryProvider!.endBatchOperation(cachedResultOrContext, leaf);

    return leaf as AbundanceLeaf;
  });
  return result;
}

function convexHull(points: SimpleXY[]): SimpleXY[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross = (o: SimpleXY, a: SimpleXY, b: SimpleXY) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: SimpleXY[] = [];
  for (const p of pts) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0
    ) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: SimpleXY[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0
    ) {
      upper.pop();
    }
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Degrees to rotate a flat part about Z so its narrowest direction lies along X,
 * chosen from the part's geometry alone so identical parts get identical results.
 */
function minWidthRotation(shape: Shape3D): number {
  const lines = shape.meshEdges({ tolerance: 0.2, angularTolerance: 0.5 })
    .lines as number[];
  const points: SimpleXY[] = [];
  for (let i = 0; i < lines.length; i += 3) {
    points.push({ x: lines[i], y: lines[i + 1] });
  }
  const hull = convexHull(points);
  if (hull.length < 3) return 0;

  // Hull area centroid, used to pick between a rotation and its 180° flip.
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const c = a.x * b.y - b.x * a.y;
    area += c;
    cx += (a.x + b.x) * c;
    cy += (a.y + b.y) * c;
  }
  cx /= 3 * area;
  cy /= 3 * area;

  const measure = (deg: number) => {
    const r = (deg * Math.PI) / 180;
    const cos = Math.cos(r);
    const sin = Math.sin(r);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of hull) {
      const x = p.x * cos - p.y * sin;
      const y = p.x * sin + p.y * cos;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    return {
      deg,
      width: maxX - minX,
      height: maxY - minY,
      // Centroid offset from the box centre: negative means mass sits low/left.
      dy: cx * sin + cy * cos - (minY + maxY) / 2,
      dx: cx * cos - cy * sin - (minX + maxX) / 2,
    };
  };

  // The minimum-width direction always lies along a hull edge.
  let best: ReturnType<typeof measure> | undefined;
  const first = measure(0);
  const tol = 1e-4 * Math.hypot(first.width, first.height);
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const edgeDeg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    for (const deg of [90 - edgeDeg, 270 - edgeDeg]) {
      const m = measure(deg);
      const better =
        best === undefined ||
        m.width < best.width - tol ||
        (m.width < best.width + tol &&
          (m.height > best.height + tol ||
            (m.height > best.height - tol &&
              (m.dy < best.dy - tol ||
                (m.dy < best.dy + tol && m.dx < best.dx - tol)))));
      if (better) best = m;
    }
  }
  const deg = ((best!.deg % 360) + 360) % 360;
  return Math.abs(deg) < 1e-9 ? 0 : deg;
}

/**
 * Remove parts cut away to nothing (e.g. by a disjoint Assembly). Every layout
 * entry point must call this first so placement ids index the same leaves.
 */
function dropEmptyShapes(assembly: AbundanceObject): Promise<AbundanceObject> {
  return util.actOnLeafs(assembly, async (leaf: AbundanceLeaf) =>
    leaf.geometry === util.geometryProvider!.EMPTY_SHAPE_SENTINEL
      ? undefined
      : leaf,
  );
}

function isEmptyAssembly(assembly: AbundanceObject): boolean {
  return Array.isArray(assembly.geometry) && assembly.geometry.length === 0;
}

async function layout(
  assembly: AbundanceObject,
  progressCallback: (progress: number, cancelCallback: () => void) => void,
  warningCallback: (msg: string) => void,
  placementsCallback: (placements: Placement[][]) => void,
  layoutConfig: LayoutConfig,
  context: RequestContext,
  previousPlacements: Placement[][] | undefined = undefined,
): Promise<[AbundanceObject, Placement[][]]> {
  checkConfig(layoutConfig);
  assembly = await dropEmptyShapes(assembly);
  if (isEmptyAssembly(assembly)) {
    return [assembly, []];
  }
  const [assemblyWithMetadata, shapesForLayout] = await prepShapesForLayout(
    assembly,
    context,
  );

  const nested = await nestShapes(
    shapesForLayout,
    progressCallback,
    placementsCallback,
    layoutConfig,
  );
  if (nested == undefined) {
    // The nesting engine never placed a single part. Fail loudly instead of
    // returning a layout that stacks every part in the middle of the sheet:
    // that looks like a successful layout, silently replaces whatever
    // placements the user already had, and gives them nothing to go on.
    throw new Error(
      "The nesting engine could not place any parts within " +
        (layoutConfig.searchMinutes ?? 2) +
        " minutes. Your current placements have been left alone. Try " +
        "raising Search Time (minutes). Parts must also " +
        "lie flat on the XY plane to be nested - try feeding this atom " +
        "through an Orient atom first, or check that the sheet is big enough " +
        "for the largest part.",
    );
  }
  const positions = [...nested.placements];
  if (positions.length == 0) {
    // This should not happen anymore since we provide default placements,
    // but keep this as a safety check
    console.warn("Unexpected: received empty positions array");
    return [assembly, []];
  }

  const warnings: string[] = [];
  if (nested.separated > 0) {
    warnings.push(
      "Nesting left " +
        partCount(nested.separated) +
        " on top of or too close to other parts, so " +
        (nested.separated === 1 ? "it was" : "they were") +
        " moved to another sheet. A longer Search Time may fit " +
        (nested.separated === 1 ? "it" : "them") +
        " in.",
    );
  }
  // A part the engine could not place gets a sheet to itself, where it is in
  // nobody's way. Left without a placement it would stay where it came in,
  // across the parts of the first sheet.
  const placed = new Set(positions.flat().map((placement) => placement.id));
  const unplaced = shapesForLayout.filter((shape) => !placed.has(shape.id));
  for (const shape of unplaced) {
    positions.push([placementAlone(shape, layoutConfig)]);
  }
  if (unplaced.length > 0) {
    warnings.push(
      partCount(unplaced.length) +
        " could not be placed on a sheet this size at any of the " +
        layoutConfig.rotations +
        " orientations, and " +
        (unplaced.length === 1 ? "is" : "are each") +
        " shown alone on a sheet of " +
        (unplaced.length === 1 ? "its" : "their") +
        " own. Try a bigger sheet or more Orientations.",
    );
  }

  //This does the actual layout of the parts.
  const layedOutAssembly = await applyLayout(
    assemblyWithMetadata,
    positions,
    layoutConfig,
    context,
  );
  if (warnings.length > 0) {
    await warningCallback(warnings.join(" "));
  }
  return [layedOutAssembly, positions];
}

function partCount(count: number): string {
  return count + (count === 1 ? " part" : " parts");
}

/** A part's width, height and the area inside its outline, seen from above. */
type Footprint = [number, number, number];

/** Footprints by project and geometry, so a change only measures what it changed. */
const footprints = new Map<string, Footprint>();
const MAX_FOOTPRINTS = 1000;

function polygonArea(points: SimpleXY[]): number {
  const twice = points.reduce((sum, p, i) => {
    const next = points[(i + 1) % points.length];
    return sum + p.x * next.y - next.x * p.y;
  }, 0);
  return Math.abs(twice) / 2;
}

/**
 * How much of the sheet each part takes up, in the order placements count
 * them. A saved layout is only good for parts with the same footprints. Holes
 * don't count, and the area is 0 where the outline isn't a single flat face.
 */
async function partFootprints(
  assembly: AbundanceObject,
  context: RequestContext,
): Promise<Footprint[]> {
  await util.init();
  const leaves = util
    .flattenAssembly(await dropEmptyShapes(assembly))
    .filter((leaf) => util.is2D(leaf) || util.is3D(leaf))
    .filter((leaf) => !util.isReferenceLeaf(leaf));
  const results: Footprint[] = [];
  for (const leaf of leaves) {
    const key = `${context.project}|${leaf.geometry}`;
    let found = footprints.get(key);
    if (!found) {
      const shape = (await util.geometryProvider!.get(
        leaf.geometry,
        context,
      )) as Shape3D | Drawing;
      try {
        const [[x0, y0], [x1, y1]] = shape.boundingBox.bounds;
        let area = 0;
        try {
          if (util.is2D(leaf)) {
            const sketched = (shape as Drawing).sketchOnPlane();
            if (!(sketched instanceof replicad.Sketches)) {
              area = polygonArea(faceToPolygon(sketched.face()));
            }
          } else {
            const faces = new replicad.FaceFinder()
              .inPlane("XY")
              .find(shape as Shape3D);
            if (faces.length === 1) area = polygonArea(faceToPolygon(faces[0]));
          }
        } catch (err) {
          console.warn("Couldn't measure a part's outline:", err);
        }
        found = [x1 - x0, y1 - y0, area].map((n) =>
          Number(n.toFixed(4)),
        ) as Footprint; // saved with the project, so kept short
      } finally {
        releaseShape(shape);
      }
      if (footprints.size >= MAX_FOOTPRINTS) footprints.clear();
      footprints.set(key, found);
    }
    results.push(found);
  }
  return results;
}

/**
 * The gap the nesting engine is asked to keep between parts. It keeps half
 * of it between a part and the sheet's edge.
 */
function engineSpacing(layoutConfig: LayoutConfig): number {
  // Outlines are meshed to within this, on each of two parts.
  const tolerance = 0.2;
  // The engine packs spacing into 5 bits, so it must be a whole number from 0 to 31.
  return Math.min(31, Math.ceil(layoutConfig.partPadding + tolerance * 2));
}

/**
 * Where to put a part alone on a sheet when the engine could not place it,
 * most often because it is bigger than the sheet: in the sheet's corner,
 * turned whichever allowed way leaves the least of it past the sheet's top
 * edge, and then the least past its side. Sheets are shown one above the
 * other, so a part that sticks out sideways stays clear of the next sheet.
 */
function placementAlone(
  shape: ShapeForLayout,
  layoutConfig: LayoutConfig,
): Placement {
  const margin = Math.max(0, engineSpacing(layoutConfig)) / 2;
  let best:
    | { rotate: number; x: number; y: number; over: [number, number] }
    | undefined;
  for (let i = 0; i < layoutConfig.rotations; i++) {
    // Whole degrees, as the engine turns parts.
    const rotate = Math.round((i * 360) / layoutConfig.rotations);
    const turned = placedOutline(shape.shape, {
      id: shape.id,
      rotate,
      translate: { x: 0, y: 0 },
    });
    const xs = turned.map((point) => point.x);
    const ys = turned.map((point) => point.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const over: [number, number] = [
      Math.max(0, Math.max(...ys) - minY + 2 * margin - layoutConfig.height),
      Math.max(0, Math.max(...xs) - minX + 2 * margin - layoutConfig.width),
    ];
    if (
      best === undefined ||
      over[0] < best.over[0] - 1e-9 ||
      (over[0] <= best.over[0] + 1e-9 && over[1] < best.over[1] - 1e-9)
    ) {
      best = { rotate, x: margin - minX, y: margin - minY, over };
    }
  }
  return {
    id: shape.id,
    rotate: best?.rotate ?? 0,
    translate: {
      x: best?.x ?? layoutConfig.width / 2,
      y: best?.y ?? layoutConfig.height / 2,
    },
  };
}

/**
 * Lay the input geometry flat and apply the transformations to display it.
 *
 * With a `warningCallback` the layout is checked as well, and the callback is
 * told if parts overlap, reach off their sheet or have no placement.
 */
async function displayLayout(
  assembly: AbundanceObject,
  positions: Placement[][],
  warningCallback: ((msg: string) => void) | null | undefined,
  layoutConfig: LayoutConfig,
  context: RequestContext,
): Promise<AbundanceObject> {
  assembly = await dropEmptyShapes(assembly);
  if (isEmptyAssembly(assembly)) {
    return assembly;
  }
  if (!warningCallback) {
    // A layout shown while nesting is still running: the next one replaces it.
    return applyLayout(
      await onlyPlaceable(assembly),
      positions,
      layoutConfig,
      context,
    );
  }
  const [placeable, shapesForLayout] = await prepShapesForLayout(
    assembly,
    context,
  );
  const result = await applyLayout(placeable, positions, layoutConfig, context);
  // Whatever made these placements (nesting, the user's own numbers, an
  // older save), say so if parts overlap or miss their sheet.
  const warning = describeProblems(
    checkLayout(
      shapesForLayout.map((shape) => shape.shape),
      positions,
      layoutConfig,
    ),
  );
  if (warning) {
    await warningCallback(warning);
  }
  return result;
}

/**
 * Creates default placements for all parts in the assembly and displays them.
 * All parts are placed at (0, 0) with 0° rotation.
 * Returns both the displayed layout and the default placements.
 * @param assembly - The assembly to create default placements for
 * @param warningCallback - Callback for warnings
 * @param layoutConfig - Layout configuration
 * @param context - Request context
 * @returns Promise resolving to [displayedLayout, defaultPlacements]
 */
async function createAndDisplayDefaultLayout(
  assembly: AbundanceObject,
  warningCallback: (msg: string) => void,
  layoutConfig: LayoutConfig,
  context: RequestContext,
): Promise<[AbundanceObject, Placement[][]]> {
  assembly = await dropEmptyShapes(assembly);
  if (isEmptyAssembly(assembly)) {
    return [assembly, []];
  }
  const [assemblyWithMetadata, shapesForLayout] = await prepShapesForLayout(
    assembly,
    context,
  );
  const defaultPlacements = createDefaultPlacements(
    shapesForLayout,
    layoutConfig,
  );
  const displayedLayout = await applyLayout(
    assemblyWithMetadata,
    defaultPlacements,
    layoutConfig,
    context,
  );
  return [displayedLayout, defaultPlacements];
}

function shrinkWrapForBoundary(drawing: Drawing): SimpleXY[] {
  const wrapped = shrinkWrap(drawing, 50).sketchOnPlane();
  if (wrapped instanceof replicad.Sketches) {
    throw Error(
      "Disjoint parts not always supported. Failed to shrinkwrap a disjoint input",
    );
  }
  return faceToPolygon(wrapped.face());
}

function faceToPolygon(face: Face) {
  const mesh = face
    .clone()
    .outerWire()
    .meshEdges({ tolerance: 0.2, angularTolerance: 0.5 }); //The tolerance here is described in the conversation here https://github.com/BarbourSmith/Abundance/pull/173

  return preparePoints(mesh, 0.2 / 100);
}

function projectAndWrapBoundary(shape: Shape3D): SimpleXY[] | undefined {
  let projection;
  try {
    projection = replicad.drawProjection(shape, "XY");
  } catch (err) {
    console.error("Failed to generate projection", err);
    return undefined;
  }
  try {
    return shrinkWrapForBoundary(projection.visible);
  } catch (err) {
    console.error("Failed to shrinkwrap projection: ", err);
    return undefined;
  }
}

function boundingBoxAsBoundary(shape: Shape3D | Drawing): SimpleXY[] {
  const bounds = shape.boundingBox.bounds;
  return [
    { x: bounds[0][0], y: bounds[0][1] },
    { x: bounds[0][0], y: bounds[1][1] },
    { x: bounds[1][0], y: bounds[1][1] },
    { x: bounds[1][0], y: bounds[0][1] },
  ];
}

/** XY centre of a part's bounding box: the point placements rotate about. */
function boundsCenter(bounds: number[][]): SimpleXY {
  return {
    x: (bounds[0][0] + bounds[1][0]) / 2,
    y: (bounds[0][1] + bounds[1][1]) / 2,
  };
}

// Also keeps the engine's f32 coordinates small; parts far from the origin
// break its no-fit polygons.
function centerOnOrigin(boundary: SimpleXY[], bounds: number[][]) {
  const c = boundsCenter(bounds);
  return boundary.map((p) => ({ x: p.x - c.x, y: p.y - c.y }));
}

/**
 * The faces of a part that lie on the XY plane: for a part Cut Orient has laid
 * flat, the face it was laid on.
 *
 * replicad's FaceFinder.inPlane("XY") is not used for this. It takes the
 * arccosine of the face normal's Z, and after Cut Orient's rotations that Z is
 * often a rounding error past 1 (-1.0000000000000009), which makes the angle
 * NaN and the finder reject the very face the part lies on. Every part then
 * fell back to a shrink-wrapped projection, an approximate outline that also
 * differs between identical parts.
 */
function facesOnXYPlane(shape: Shape3D): Face[] {
  return shape.faces.filter((face) => {
    if (face.geomType !== "PLANE") {
      return false;
    }
    // A level plane is at one height, so any point of it tells whether it is
    // the XY plane. (The face's centre would too, but working that out takes
    // tens of milliseconds for a face with many holes.)
    if (!(Math.abs(face.pointOnSurface(0.5, 0.5).z) <= 1e-4)) {
      return false;
    }
    // Level to within a millionth of a radian, as FaceFinder asks, measured
    // in a way that rounding can't turn into NaN.
    const normal = face.normalAt();
    return (
      Math.hypot(normal.x, normal.y) <=
      1e-6 * Math.hypot(normal.x, normal.y, normal.z)
    );
  });
}

/**
 * The assembly without the leafs that can't be laid out: anything that is
 * neither 2D nor 3D, such as a point or a wire. Placements number the parts
 * that are left, in order, so every function that makes or applies placements
 * has to drop the same leafs.
 */
function onlyPlaceable(assembly: AbundanceObject): Promise<AbundanceObject> {
  return util.actOnLeafs(assembly, async (leaf: AbundanceLeaf) =>
    util.is2D(leaf) || util.is3D(leaf) ? leaf : undefined,
  );
}

/**
 * Collect the flat boundary of every placeable leaf in the assembly.
 *
 * Leafs which are neither 2D nor 3D are dropped from the returned assembly
 * (see onlyPlaceable), so the nth entry of the returned shape list always
 * corresponds to the nth leaf of the returned assembly. applyLayout relies on
 * that correspondence to match placements back to leafs.
 */
async function prepShapesForLayout(
  assembly: AbundanceObject,
  context: RequestContext,
): Promise<[AbundanceObject, ShapeForLayout[]]> {
  const result = [] as ShapeForLayout[];
  assembly = await util.actOnLeafs(assembly, async (leaf: AbundanceLeaf) => {
    if (util.is2D(leaf)) {
      const geom = (await util.geometryProvider!.get(
        leaf.geometry,
        context,
      )) as Drawing;
      let boundary;
      try {
        const sketched = geom.sketchOnPlane();
        boundary =
          sketched instanceof replicad.Sketches
            ? shrinkWrapForBoundary(geom) // if disjoint shapes, shrinkwrap them all
            : faceToPolygon(sketched.face());
      } catch (err) {
        // The part keeps its number and its place in the layout either way.
        console.error(
          "Failed to get boundary of 2D part, using its bounding box",
          err,
        );
        boundary = boundingBoxAsBoundary(geom);
      }
      result.push({
        id: result.length,
        shape: centerOnOrigin(boundary, geom.boundingBox.bounds),
      });
      return leaf;
    } else if (util.is3D(leaf)) {
      const geom = (await util.geometryProvider!.get(
        leaf.geometry,
        context,
      )) as Shape3D;
      let boundary;
      try {
        const faces = facesOnXYPlane(geom);
        if (faces.length === 1) {
          // Happy case, a single face on the XY plane. Use it's boundary.
          boundary = faceToPolygon(faces[0]);
        } else {
          // Either too many faces or none at all. In either case fall back to the
          // projected boundary of this part.
          boundary = projectAndWrapBoundary(geom);
        }
      } catch (err) {
        console.error("Failed to get boundary of 3D part", err);
      }
      if (boundary === undefined) {
        // Fall back further to a bounding box rectangle
        try {
          boundary = boundingBoxAsBoundary(geom);
          console.error(`devolving to bounding box: ${boundary}`);
        } catch (err) {
          console.error("Failed to get bounding box of part, skipping it", err);
          return undefined;
        }
      }
      result.push({
        id: result.length,
        shape: centerOnOrigin(boundary, geom.boundingBox.bounds),
      });
      return leaf;
    }
  });
  return [assembly, result];
}

/** A flat face a part can lie on, and the part's size when it does. */
type RestingFace = {
  index: number;
  faceCount: number;
  normal: [number, number, number];
  // The longer and shorter side of its outline, then its height
  size: [number, number, number];
};

const MAX_RESTING_FACES = 12;

/**
 * The flat faces a part can lie on, the largest first and one for each
 * direction. Those with something of the part below them aren't included.
 */
async function restingFaces(
  part: AbundanceObject,
  context: RequestContext,
): Promise<RestingFace[]> {
  await util.init();
  if (!util.isLeaf(part) || !util.is3D(part)) return [];
  const geom = (await util.geometryProvider!.get(
    part.geometry,
    context,
  )) as Shape3D;
  const faces = geom.faces;
  const found: RestingFace[] = [];
  const flat = faces
    .map((face, index) => ({ face, index }))
    .filter(({ face }) => face.geomType === "PLANE")
    .map((entry) => ({ ...entry, area: replicad.measureArea(entry.face) }))
    .sort((a, b) => b.area - a.area)
    // Small ones are steps and grooves, and there can be hundreds
    .slice(0, MAX_RESTING_FACES * 4);
  for (const { face, index } of flat) {
    if (found.length >= MAX_RESTING_FACES) break;
    const normal = normalOf(face);
    const isKnown = found.some(
      (other) =>
        other.normal.reduce((sum, n, i) => sum + n * normal[i], 0) > 0.999,
    );
    if (isKnown) continue;
    let laid = moveFaceToCuttingPlane(geom, face);
    const { bounds, depth } = laid.boundingBox;
    if (bounds[0][2] < -0.01 * Math.max(1, depth)) continue;
    const angle = minWidthRotation(laid);
    if (angle !== 0) laid = laid.rotate(angle, [0, 0, 0], [0, 0, 1]);
    const { width, height } = laid.boundingBox;
    found.push({
      index,
      faceCount: faces.length,
      normal,
      size: [Math.max(width, height), Math.min(width, height), depth],
    });
  }
  return found;
}

/**
 * Pick orientations for each part in the assembly. Return the index of the face which should
 * be down on the XY plane.
 */
async function rotateForLayout(
  assembly: AbundanceObject,
  context: RequestContext,
): Promise<Orientation[]> {
  // Filter out keepout geometry before any processing
  const filteredAssembly = util.extractKeepOut(assembly);
  if (!filteredAssembly) {
    throw new Error("No geometry to layout after keepout geometry is excluded");
  }

  // Compute rotated positions for this layout.
  const THICKNESS_TOLLERANCE = 0.001;

  const orientations: Orientation[] = [];
  await util.actOnLeafs(filteredAssembly, async (leaf: AbundanceLeaf) => {
    if (util.is2D(leaf)) {
      // no-op for 2d shapes. They get arranged in displayOrientation later.
      return leaf;
    }
    if (!util.is3D(leaf)) {
      leaf.tags.push("unorientable");
      return leaf;
    }
    // Now just dealing with 3d shapes.
    let geom = await util.geometryProvider!.get(leaf.geometry, context);
    geom = geom as Shape3D;

    // Go through largest faces first. They're usually going to be the best candidates.
    const orderedFaces = geom.faces
      .slice()
      .map((face, index) => ({
        f: face,
        i: index,
        area: replicad.measureArea(face),
      }))
      .sort((a, b) => b.area - a.area);
    if (orderedFaces.length == 0) {
      leaf.tags.push("unorientable");
      return leaf;
    }
    const filtered = orderedFaces.filter(
      ({ f: face }) => face.geomType == "PLANE",
    );
    if (filtered.length == 0) {
      // No planar faces... just take a wild guess using the largest face.
      orientations.push({
        downwardFaceIndex: orderedFaces[0].i,
        faceCount: geom.faces.length,
      });
      return leaf;
    }

    let prefilter: ((otherFace: Face) => boolean) | undefined = undefined;
    let bestCandidate: OrientationCandidate | undefined = undefined;

    filtered.forEach(({ f: face, i: originalIndex }) => {
      if (prefilter != undefined && !prefilter(face)) {
        return;
      }

      const prospectiveGoem = moveFaceToCuttingPlane(geom, face);

      // For first few largest faces we might generate a prefilter.
      const thickness = prospectiveGoem.boundingBox.depth;
      if (
        prefilter == undefined &&
        prospectiveGoem.boundingBox.width > thickness * 2 &&
        prospectiveGoem.boundingBox.height > thickness * 2
      ) {
        console.log(
          "creating prefilter for face " +
            originalIndex +
            " normal to: " +
            face.normalAt().toString(),
        );
        const norm = face.normalAt();
        prefilter = (otherFace: Face) => {
          // Only consider faces that are nearly parallel to the current face
          return Math.abs(otherFace.clone().normalAt().dot(norm)) > 0.99;
        };
      }

      const faceProps: OrientationCandidate = {
        face: face,
        faceIndex: originalIndex,
        offset: -1 * prospectiveGoem.boundingBox.bounds[0][2],
        thickness: prospectiveGoem.boundingBox.depth,
        innerWires: face.innerWires().length,
      };

      const inTollerance = (a: number, b: number) => {
        return Math.abs(a - b) < THICKNESS_TOLLERANCE;
      };

      // compare faceProps to the best we've found so far
      if (bestCandidate == undefined) {
        bestCandidate = faceProps;
        console.log("best candidate set to ", faceProps);
      } else {
        if (!inTollerance(bestCandidate.offset, faceProps.offset)) {
          if (faceProps.offset < bestCandidate.offset) {
            console.log("best candidate update due to offset ", faceProps);
            bestCandidate = faceProps;
          }
          return;
        }

        if (!inTollerance(bestCandidate.thickness, faceProps.thickness)) {
          if (faceProps.thickness < bestCandidate.thickness) {
            console.log("best candidate update due to thickness ", faceProps);
            bestCandidate = faceProps;
          }
          return;
        }

        if (faceProps.innerWires < bestCandidate.innerWires) {
          console.log("best candidate update due to inner wires ", faceProps);
          bestCandidate = faceProps;
          return;
        }

        // else no change.
      }
    });

    if (bestCandidate == undefined) {
      // This should be impossible.
      throw new Error("Failed to find a suitable face for layout");
    }

    orientations.push({
      downwardFaceIndex: bestCandidate.faceIndex,
      faceCount: geom.faces.length,
      faceNormal: normalOf(geom.faces[bestCandidate.faceIndex]),
    });
    return leaf;
  });

  return orientations;
}

/**
 * Apply the transformations to the geometry to apply the layout
 */
async function applyLayout(
  rotatedAssembly: AbundanceObject,
  positions: Placement[][],
  layoutConfig: LayoutConfig,
  context: RequestContext,
): Promise<AbundanceObject> {
  let index = 0;
  const result = util.actOnLeafs(
    rotatedAssembly,
    async (leaf: AbundanceLeaf) => {
      let transform;
      let sheetNumber = 0;
      const leafID = index;
      index++;
      for (let sheet = 0; sheet < positions.length; sheet++) {
        const candidates = positions[sheet].filter(
          (transform) => transform.id == leafID,
        );
        if (candidates.length == 1) {
          transform = candidates[0];
          sheetNumber = sheet;
          break;
        } else if (candidates.length > 1) {
          console.warn("Found more than one transformation for same id");
        }
      }
      if (transform == undefined) {
        console.warn("did not find transform for id: " + leafID);
        return leaf;
      }
      // Placements are relative to the part's bounding-box centre: centre it on
      // the origin, rotate about the origin, then translate. Sheets after the
      // first are shifted in +y so they don't overlap.
      const part = (await util.geometryProvider!.get(
        leaf.geometry,
        context,
      )) as Shape3D | Drawing;
      const c = boundsCenter(part.boundingBox.bounds);
      let newGeom = await util.geometryProvider!.move(
        leaf.geometry,
        -c.x,
        -c.y,
        0,
        context,
      );
      newGeom = await util.geometryProvider!.rotate(
        newGeom,
        0,
        0,
        transform.rotate,
        context,
      );
      // Placements are relative to the sheet's corner; move the part so its
      // sheet sits where sheetCenter puts it (sheet 0 centred on the origin,
      // later sheets above it in +y, only so they don't overlap on screen).
      const center = sheetCenter(sheetNumber, layoutConfig.height);
      newGeom = await util.geometryProvider!.move(
        newGeom,
        transform.translate.x - layoutConfig.width / 2 + center[0],
        transform.translate.y - layoutConfig.height / 2 + center[1],
        0,
        context,
      );

      // Record the sheet so the Gcode atom can make one file per sheet,
      // each with its sheet's centre as the origin.
      const cutLayoutSheet: CutLayoutSheetInfo = {
        index: sheetNumber,
        center,
        width: layoutConfig.width,
        height: layoutConfig.height,
      };
      const placed = {
        ...leaf,
        geometry: newGeom,
        referencePoint: undefined,
        tags: [...(leaf.tags || []), `sheet:${sheetNumber}`],
        metadata: { ...leaf.metadata, cutLayoutSheet },
      };
      // The part's box, if it came with one, is for where it was before it
      // was placed on its sheet.
      delete placed.boundingBox;
      return placed;
    },
  );

  return result;
}

const MAX_ROTATIONS = 16;

function checkConfig(layoutConfig: LayoutConfig) {
  if (layoutConfig.width <= 0 || layoutConfig.height <= 0) {
    throw new Error("Sheet width and height must be greater than zero.");
  }
  // The nesting engine keys its no-fit polygon cache on a 4-bit rotation index,
  // so above 16 orientations different rotations share cache entries and parts
  // get placed using another rotation's outline.
  if (
    layoutConfig.rotations < 1 ||
    layoutConfig.rotations > MAX_ROTATIONS ||
    !Number.isInteger(layoutConfig.rotations)
  ) {
    throw new Error(
      "Orientations must be a whole number from 1 to " + MAX_ROTATIONS + ".",
    );
  }
  if (
    layoutConfig.searchMinutes !== undefined &&
    !(layoutConfig.searchMinutes > 0)
  ) {
    throw new Error("Search Time (minutes) must be greater than zero.");
  }
}

/**
 * Converts a shape array of {x, y} points to a Float32Array format for polygon packing.
 * @param {Array} shape - Array of point objects with x and y properties
 * @returns {Float32Array} Float32Array containing points as [x1, y1, x2, y2, ...] with the polygon closed
 * @throws {Error} Throws an error if any points contain NaN values
 */
function asFloat32(shape: SimpleXY[]): Float32Array {
  const points = new Float32Array(shape.length * 2 + 2);
  let i = 0;
  shape.forEach((point) => {
    points[i] = point.x;
    points[i + 1] = point.y;
    i += 2;
  });
  points[i] = shape[0].x;
  points[i + 1] = shape[0].y; // close the polygon

  if (points.filter((c) => !Number.isFinite(c)).length > 0) {
    throw new Error(
      "NaN points in Float32Array from: " + JSON.stringify(shape),
    );
  }

  return points;
}

/**
 * Creates a default placement for all parts at position (0,0) with 0° rotation.
 * This is used as a fallback when the packing algorithm fails to find any placement.
 * @param {Array} shapesForLayout - Array of shapes to create default placements for
 * @returns {Array} Default placements with all parts at origin
 */
function createDefaultPlacements(
  shapesForLayout: ShapeForLayout[],
  layoutConfig: LayoutConfig,
): Placement[][] {
  // Center default placements in the middle of the sheet
  const centerX = layoutConfig.width / 2;
  const centerY = layoutConfig.height / 2;
  const defaultSheet = shapesForLayout.map((shape) => ({
    id: shape.id,
    rotate: 0,
    translate: { x: centerX, y: centerY },
  }));
  return [defaultSheet]; // Return as a single sheet
}

/** What nesting found: the placements, and how many parts had to be moved. */
type NestResult = {
  placements: Placement[][];
  /** Parts the engine left on top of others, moved to further sheets. */
  separated: number;
};

/**
 * Use the packing engine, this is potentially time consuming step.
 *
 * Resolves with the best layout found, or undefined when no part was placed.
 * Parts the engine could not place at all are missing from it.
 */
async function computePositions(
  shapesForLayout: ShapeForLayout[],
  progressCallback: (progress: number, cancel: () => void) => void,
  placementsCallback: (placements: Placement[][]) => void,
  layoutConfig: LayoutConfig,
): Promise<Placement[][] | undefined> {
  const nested = await nestShapes(
    shapesForLayout,
    progressCallback,
    placementsCallback,
    layoutConfig,
  );
  return nested?.placements;
}

/**
 * Runs the packing engine and keeps the best layout it finds in which no two
 * parts overlap.
 *
 * The engine itself can't be trusted on that. For some sets of outlines it
 * puts a part straight on top of others, and because such a layout is the
 * most compact one it scores best: the engine then reports it as its result
 * and breeds its next attempts from it. So every layout it tries is checked
 * here against the outlines it was given. One with overlaps is scored as if
 * the offending parts had not been placed, which keeps the engine searching
 * for layouts without any, and if it still comes out best its offending parts
 * are moved to further sheets before anyone sees it.
 */
async function nestShapes(
  shapesForLayout: ShapeForLayout[],
  progressCallback: (progress: number, cancel: () => void) => void,
  placementsCallback: (placements: Placement[][]) => void,
  layoutConfig: LayoutConfig,
): Promise<NestResult | undefined> {
  const runtimeMs = (layoutConfig.searchMinutes ?? 2) * 60000;
  const config = {
    curveTolerance: 0.1,
    spacing: engineSpacing(layoutConfig),
    rotations: layoutConfig.rotations,
    populationSize: 8,
    mutationRate: 50,
    useHoles: false,
  };
  // from the mesh format of [x1, y1, z1, x2, y2, z2, ...] to FloatPolygon friendly format of
  // [{x: x1, y: y1}, {x: x2, y: y2}...]
  console.trace("shapesForLayout: ", shapesForLayout);
  const polygons = shapesForLayout.map((shape) => {
    return asFloat32(shape.shape);
  });

  // Clockwise winding direction appears to matter here for the current packing algo.
  const bin = asFloat32([
    { x: 0, y: 0 },
    { x: 0, y: layoutConfig.height },
    { x: layoutConfig.width, y: layoutConfig.height },
    { x: layoutConfig.width, y: 0 },
  ]);

  const outlines = shapesForLayout.map((shape) => shape.shape as SimpleXY[]);
  const sheet = { width: layoutConfig.width, height: layoutConfig.height };
  // The engine keeps parts `spacing` apart. Parts closer than half of that
  // are as wrong as parts that overlap: the cut between them would take a
  // bite out of both.
  const minGap = Math.max(0, config.spacing) / 2;
  const withoutConflicts = (placements: Placement[][]) =>
    separateConflicts(outlines, placements, sheet, minGap);

  // Each part the engine fails to place costs it 2, so a layout costs the
  // same for a part placed on top of others as for one left out.
  const judge: PlacementJudge = (sheets) =>
    2 *
    withoutConflicts(
      sheets.map((parts) =>
        parts.map((part) => ({
          id: part.id,
          rotate: part.rotation,
          translate: { x: part.x, y: part.y },
        })),
      ),
    ).moved.length;

  const packer = new PolygonPacker();
  await packer.ready;

  let progressCallbackCounter = 0;
  const nestingStartedAt = Date.now();
  let lastBeaconAt = 0;
  const callbackFunction = (num: any) => {
    // Forward to the UI thread along with a cancelation handle.
    // Expect a call every 0.1 seconds for this method.
    // Unclear what the num argument is supposed to represent
    progressCallbackCounter++;
    // Nesting can legitimately run for minutes, which is longer than
    // CadWorkerManager's inactivity watchdog. These beacons reset that watchdog
    // (see src/worker/progress.ts) so a slow layout isn't mistaken for a hung
    // worker and killed mid-run.
    const elapsed = Date.now() - nestingStartedAt;
    if (elapsed - lastBeaconAt >= 2000) {
      lastBeaconAt = elapsed;
      reportCadProgress(
        "nesting " +
          polygons.length +
          " parts (" +
          Math.round(elapsed / 1000) +
          "s)",
      );
    }
    progressCallback(
      // Cap just short of 1 so that a run which is still waiting for its first
      // placement past the soft budget doesn't report itself as finished.
      Math.min(0.99, 0.1 + 0.9 * ((progressCallbackCounter * 100) / runtimeMs)),
      proxy(() => {
        packer.stop(true);
      }),
    );
  };

  const result = new Promise((resolve, reject) => {
    // See https://github.com/yuriilychak/SVGnest/blob/6ed19cf44cb458b11d7ae4abf1868a513c53420a/packages/polygon-packer/src/types.ts#L31
    let best: (NestResult & { cost: number }) | undefined = undefined;
    const displayCallback: DisplayCallback = (placementWrapper) => {
      if (placementWrapper.numPlacedParts > 0) {
        const reported = translatePlacements(
          placementWrapper as unknown as PlacementWrapper,
        );
        const { placements, moved } = withoutConflicts(reported);
        // The engine's own measure, sheets plus 2 for each part not placed,
        // taken after any parts were moved: moving them can add sheets, and
        // a layout that then needs more than an earlier one is no gain.
        const cost =
          placements.length +
          2 * (shapesForLayout.length - placements.flat().length);
        if (
          best === undefined ||
          cost < best.cost ||
          (cost === best.cost && moved.length <= best.separated)
        ) {
          best = { placements, separated: moved.length, cost };
          placementsCallback(placements);
        }
      }
    };

    // When the search time is up, take the best layout found so far, if any.
    const finishWhenReady = () => {
      packer.stop(true);
      resolve(
        best && { placements: best.placements, separated: best.separated },
      );
    };

    try {
      packer.start(
        config,
        polygons,
        bin,
        callbackFunction,
        displayCallback,
        judge,
      );

      setTimeout(finishWhenReady, runtimeMs);
    } catch (err) {
      console.error("error in nesting engine: " + err);
      packer.stop(true);
      resolve(undefined);
    }
  });
  // TODO: I'm not sure why this cast is required.
  return result as Promise<NestResult | undefined>;
}

/**
 *
 * @param {} placement
 * @returns List of placements as expected by applyLayout
 *  ie. a list of list of transforms, where each entry in the outer list is for 1 sheet's worth of placement
 *  Each transform follows the structure: {id: "part_id", rotate: degrees, translate: {x: x, y: y}}
 */

function translatePlacements(placements: PlacementWrapper): Placement[][] {
  const result = [];
  for (let i = 0; i < placements.placementCount; i++) {
    const sheet = [];
    placements.bindPlacement(i);
    for (let j = 0; j < placements.size; j++) {
      // bindData returns the index into the input polygons; `id` is the engine's internal node id.
      const sourceId = placements.bindData(j) as unknown as number;
      sheet.push({
        id: sourceId,
        rotate: placements.rotation,
        translate: { x: placements.x, y: placements.y },
      });
    }
    result.push(sheet);
  }

  return result;
}

/**
 * Converts mesh edge data to a polygon-friendly format with proper winding order.
 * @param {Object} mesh - The mesh object containing edge groups and line data
 * @param {number} tolerance - The tolerance for determining if points are equal
 * @returns {Array} Array of {x, y} points in proper winding order
 * @throws {Error} Throws an error if geometry has inconsistent edge continuations
 */
function preparePoints(mesh: any, tolerance: number): SimpleXY[] {
  // Unfortunately the "edges" of this mesh aren't always in sequential order. Here we re-sort them so we can
  // provide them in a winding order, ie, starting at one point and winding around the perimeter of the shape.

  // create structure for lookup of line segments by start point or end point
  let edgeStarts: {
    startPoint: SimpleXY;
    start: number;
    len: number;
    edgeId: number;
  }[] = [];
  mesh.edgeGroups.forEach((edge: any) => {
    edgeStarts.push({
      startPoint: {
        x: mesh.lines[edge.start * 3],
        y: mesh.lines[edge.start * 3 + 1],
      },
      start: edge.start * 3,
      len: edge.count,
      edgeId: edge.edgeId,
    });
    const endIndex = (edge.start + edge.count - 1) * 3;
    edgeStarts.push({
      startPoint: { x: mesh.lines[endIndex], y: mesh.lines[endIndex + 1] },
      start: endIndex,
      len: -1 * edge.count,
      edgeId: edge.edgeId,
    });
  });

  const almostEqual = (p1: SimpleXY, p2: SimpleXY, t = tolerance) => {
    const x = Math.abs(p1.x - p2.x) < t;
    const y = Math.abs(p1.y - p2.y) < t;
    return x && y;
  };

  const result: SimpleXY[] = [];
  let currentEdge = edgeStarts[0];
  while (edgeStarts.length > 0) {
    // add currentEdge to result. Remember, it could be reverse direction if we matched
    // an endpoint.
    for (let i = 1; i < Math.abs(currentEdge.len); i++) {
      // skip start point
      let offset = i * 3;
      if (currentEdge.len < 0) {
        offset = -1 * offset;
      }
      const index = currentEdge.start + offset;
      const nextPoint = { x: mesh.lines[index], y: mesh.lines[index + 1] };
      if (
        result.length == 0 ||
        !almostEqual(result[result.length - 1], nextPoint)
      ) {
        result.push(nextPoint);
      }
    }

    // Remove this edge and it's inverse from the lookup table.
    edgeStarts = edgeStarts.filter((edge) => {
      return edge.edgeId != currentEdge.edgeId;
    });
    if (edgeStarts.length == 0) {
      break;
    }

    // else find next edge which starts where current result ends.
    const nextEdges = edgeStarts.filter((edge) => {
      return almostEqual(result[result.length - 1], edge.startPoint);
    });
    if (nextEdges.length == 0) {
      throw new Error(
        "Found a discontinuity in the perimeter of an input part.",
      );
    } else if (nextEdges.length == 1) {
      currentEdge = nextEdges[0];
    } else {
      // nextEdges.length > 1
      console.warn("Multiple edges starting at seemingly the same point.");
      nextEdges.sort((a, b) => {
        const p1 = result[result.length - 1];
        const p2 = a.startPoint;
        const p3 = b.startPoint;
        const distA = Math.sqrt(
          Math.pow(p1.x - p2.x, 2) + Math.pow(p1.y - p2.y, 2),
        );
        const distB = Math.sqrt(
          Math.pow(p1.x - p3.x, 2) + Math.pow(p1.y - p3.y, 2),
        );
        return distA - distB;
      });
      currentEdge = nextEdges[0];
    }
  }

  if (result.length < 3) {
    throw new Error(
      "Part perimiter has less than 3 points: " + JSON.stringify(result),
    );
  }
  return result;
}

function faceToCuttingPlaneTransform(face: Face): {
  degrees: number;
  point: replicad.Vector;
  axis: replicad.Vector;
  offset: number;
} {
  // There's a broken edge case in the clipper lib which gets triggered if one of the perimeter lines is
  // co-incident with the X or Y axis. Here use the center of the face to ensure the origin isn't aligned with
  // any perimeter edge of this face.
  // Try removing this once https://github.com/BarbourSmith/Abundance/issues/572 is resolved.
  const center = {
    x: (face.UVBounds.uMin + face.UVBounds.uMax) / 2,
    y: (face.UVBounds.vMin + face.UVBounds.vMax) / 2,
  };

  const pointOnSurface = face.pointOnSurface(center.x, center.y);
  const faceNormal = face.normalAt();

  // Always use "XY" plane as the cutting surface. Attempt to reorient
  // the given face so it's normal vector points down the Z axis. Down because
  // the normal vector points out of the surface of our 3d shape, and the interior
  // of the 3D shape should be placed above the XY plane.
  const targetOrientation = new util.replicad.Vector([0, 0, -1]);

  const rotationAxis = faceNormal.cross(targetOrientation);
  if (rotationAxis.Length == 0) {
    return {
      degrees: faceNormal.dot(targetOrientation) < 0 ? 180 : 0,
      point: pointOnSurface,
      axis: new util.replicad.Vector([1, 0, 0]),
      offset: -1 * pointOnSurface.z,
    };
  }

  const rotationDegrees =
    (Math.acos(
      faceNormal.dot(targetOrientation) /
        (targetOrientation.Length * faceNormal.Length),
    ) *
      360) /
    (2 * Math.PI);

  return {
    degrees: rotationDegrees,
    point: pointOnSurface,
    axis: rotationAxis,
    offset: -1 * pointOnSurface.z,
  };
}

/**
 * Moves a face to the cutting plane by rotating and translating the geometry.
 * @param {Object} geom - The geometry to transform
 * @param {Object} face - The face to align with the cutting plane
 * @returns {Object} The transformed geometry with the face aligned to the XY cutting plane
 */
function moveFaceToCuttingPlane(geom: Shape3D, face: Face): Shape3D {
  const transform = faceToCuttingPlaneTransform(face);
  return geom
    .clone()
    .rotate(transform.degrees, transform.point, transform.axis)
    .translate(0, 0, transform.offset);
}

export {
  clearRotateCache,
  createAndDisplayDefaultLayout,
  createDefaultPlacements,
  displayLayout,
  layout,
  orient,
  restingFaces,
  displayOrientation,
  partFootprints,
  LayoutConfig,
  Placement,
};

// Internals exposed for tests only.
export { prepShapesForLayout, computePositions, applyLayout };
