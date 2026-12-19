import * as replicad from "replicad";
import { v4 as uuidv4 } from "uuid";
import {
  GeometryProvider,
  ReplicadObject,
  RequestContext,
} from "./geometryProvider";
import { installDrawingWorkarounds } from "./drawingWorkarounds";
import { installOcctWorkarounds, releaseShape } from "./occtWorkarounds";
import { loadOpenCascade } from "./openCascade";
import { reportWasmCrash } from "./progress";
import {
  ReferenceGeometryType,
  isReferenceLeaf,
  referenceBounds,
  referenceTypeName,
} from "./references";

const defaultColor: string = "#aad7f2";
let loading: Promise<boolean> | undefined = undefined;
let geometryProvider: GeometryProvider | undefined = undefined;
let ocModule: any = undefined;

/** Loads OpenCascade, once however often it is asked for. */
const init = (logMetrics: boolean = true): Promise<boolean> =>
  (loading ??= start(logMetrics));

const start = async (logMetrics: boolean): Promise<boolean> => {
  const OC = await loadOpenCascade();

  ocModule = OC;
  replicad.setOC(OC);
  installOcctWorkarounds();
  installDrawingWorkarounds();
  geometryProvider = new GeometryProvider(logMetrics);

  return true;
};

/**
 * Size in bytes of the OpenCascade WASM linear memory, or 0 before init.
 * Emscripten only grows this memory, so it is the high-water mark of what
 * OpenCascade has needed so far, not what it is using now. This build exports
 * `wasmMemory` but not the `HEAPU8`/`HEAP8` views.
 */
function wasmHeapBytes(): number {
  return ocModule?.wasmMemory?.buffer?.byteLength ?? 0;
}

/**
 * Periodically logs the size of the OpenCascade WASM linear-memory heap.
 *
 * Intended as a leak diagnostic: if the heap byte length climbs monotonically
 * across operations and never drops, replicad/OCCT objects are being orphaned
 * (typically because `.delete()` was not called on a Shape3D / Wire / Drawing
 * before its JS wrapper was dropped). A monotonically growing WASM heap will
 * eventually trigger Emscripten's `abort()` and put the worker into the
 * sticky "RuntimeError: Aborted()" state.
 *
 * @param label identifier prepended to log lines so multiple workers can be
 *     distinguished (e.g. "geometryProvider", "meshWorker").
 * @param intervalMs how often to log, defaults to 10s.
 * @returns a handle to the interval timer (so callers can clear it in tests).
 */
function startHeapMonitor(
  label: string,
  intervalMs: number = 10000,
): ReturnType<typeof setInterval> {
  let lastBytes: number | undefined = undefined;
  let peakBytes: number = 0;
  return setInterval(() => {
    const bytes = wasmHeapBytes();
    if (!bytes) return; // OC not yet initialized
    if (bytes > peakBytes) peakBytes = bytes;
    const delta = lastBytes === undefined ? 0 : bytes - lastBytes;
    lastBytes = bytes;
    const mb = (n: number) => (n / (1024 * 1024)).toFixed(1);
    console.warn(
      `[wasm-heap:${label}] ${mb(bytes)} MB (peak ${mb(peakBytes)} MB, ` +
        `delta ${delta >= 0 ? "+" : ""}${mb(delta)} MB)`,
    );
  }, intervalMs);
}

/**
 * Turns a value thrown inside the worker into one Comlink can send back to the
 * main thread.
 *
 * OpenCascade reports failures (a fillet too large for its edge, a boolean that
 * doesn't converge) by throwing C++ exceptions, which reach JS as
 * `WebAssembly.Exception` objects. Those can't be structured-cloned, so Comlink
 * replaced them with "TypeError: Unserializable return value" and the user
 * never learned which operation failed or why. They become an Error naming the
 * OpenCascade exception, e.g. "OpenCascade failed: StdFail_NotDone (BRep_API:
 * command not done)".
 *
 * Errors that mean OpenCascade itself has crashed are reported to the main
 * thread so it can restart the worker (see `noteWasmCrash`).
 */
function toCloneableError(error: unknown): unknown {
  if (error instanceof WebAssembly.RuntimeError) {
    noteWasmCrash(error.message);
  }
  if (error instanceof Error) return error;
  if (error instanceof WebAssembly.Exception) {
    let detail = "";
    let type = "";
    try {
      const [exceptionType, message] = ocModule.getExceptionMessage(error);
      type = exceptionType;
      detail = message ? `: ${type} (${message})` : `: ${type}`;
    } catch {
      // Not a C++ exception from this OpenCascade module.
    }
    if (type === "Standard_OutOfMemory") {
      noteWasmCrash(`OpenCascade ran out of memory${detail}`);
    }
    return new Error(`OpenCascade failed${detail}`);
  }
  if (Number.isInteger(error)) {
    return new Error(`OpenCascade kernel error code: ${error}`);
  }
  try {
    structuredClone(error);
    return error;
  } catch {
    return new Error(String(error));
  }
}

let wasmCrashed = false;

/** Whether OpenCascade has crashed in this worker (see `noteWasmCrash`). */
const hasWasmCrashed = (): boolean => wasmCrashed;

/**
 * Records that OpenCascade has crashed, from a WebAssembly trap (such as
 * "index out of bounds" when its memory is exhausted) or an out-of-memory
 * exception. Its memory may now be corrupt, so every later operation in this
 * worker can fail. The main thread is told once, and restarts the worker.
 */
function noteWasmCrash(message: string): void {
  if (wasmCrashed) return;
  wasmCrashed = true;
  console.error(`[wasm-crash] OpenCascade crashed: ${message}`);
  reportWasmCrash(message);
}

interface SimplePlane {
  origin: [number, number, number];
  xDir: [number, number, number];
  normal: [number, number, number];
}

interface AbundanceBounds {
  min: [number, number, number];
  max: [number, number, number];
}

const EMPTY_BOUNDS: AbundanceBounds = {
  min: [Infinity, Infinity, Infinity],
  max: [-Infinity, -Infinity, -Infinity],
};

type AbundanceObject = AbundanceLeaf | AbundanceBranch;

/**
 * What a leaf's geometry id names. The first five are replicad shapes, loaded
 * with geometryProvider.get. "image", "pdf" and "gltf" are reference files
 * (see references.ts) that are shown and placed but never loaded as shapes.
 * "Other" stands in for kinds of geometry not supported yet.
 */
type GeometryType = ReplicadGeometryType | ReferenceGeometryType | "Other";

type ReplicadGeometryType =
  | "replicad.Drawing"
  | "replicad.Shape3D"
  | "replicad.Wire"
  | "replicad.Vertex"
  | "replicad.Face";

const REPLICAD_GEOMETRY_TYPES: readonly ReplicadGeometryType[] = [
  "replicad.Drawing",
  "replicad.Shape3D",
  "replicad.Wire",
  "replicad.Vertex",
  "replicad.Face",
];

/**
 * Names geometry types had before they named their representation, and the
 * `dimension` field they were stored in. Code atoms written against the old
 * names still work: their results are mapped through this.
 */
const LEGACY_GEOMETRY_TYPES: Record<string, ReplicadGeometryType> = {
  "2D": "replicad.Drawing",
  "3D": "replicad.Shape3D",
  Wire: "replicad.Wire",
  Point3D: "replicad.Vertex",
  Face: "replicad.Face",
};

/**
 * A node's geometry type under its current name, reading the old
 * `dimension` field and old names ("2D", "3D", ...) if that's what it has.
 */
function normalizeGeometryType(node: {
  geometryType?: string;
  dimension?: string;
}): GeometryType | undefined {
  const type = node.geometryType ?? node.dimension;
  if (type === undefined) return undefined;
  return (LEGACY_GEOMETRY_TYPES[type] ?? type) as GeometryType;
}

/**
 * A geometry type under its old name, for legacy (JavaScript) code atoms,
 * which see types as `dimension: "2D" | "3D" | "Wire" | "Point3D" | "Face"`.
 * Types without an old name (references) come back unchanged.
 */
function legacyGeometryTypeName(type: string | undefined): string | undefined {
  if (type === undefined) return undefined;
  const old = Object.entries(LEGACY_GEOMETRY_TYPES).find(
    ([, current]) => current === type,
  );
  return old ? old[0] : type;
}

/** Whether a geometry type names a replicad shape. */
function isReplicadType(type: unknown): type is ReplicadGeometryType {
  return REPLICAD_GEOMETRY_TYPES.includes(type as ReplicadGeometryType);
}

interface AbundanceBranch {
  geometry: AbundanceObject[];
  plane: SimplePlane;
  color: string;
  tags: string[];
  bom: string[];
  geometryType?: GeometryType;
  nonReplicadSerialized?: any;
  boundingBox?: AbundanceBounds;
  metadata?: Record<string, any>;
}

interface AbundanceLeaf {
  geometry: string;
  geometryType: GeometryType;
  plane: SimplePlane;
  color: string;
  tags: string[];
  bom: string[];
  nonReplicadSerialized?: any;
  boundingBox?: AbundanceBounds;
  metadata?: Record<string, any>;
  selection?: {
    part?: boolean;
    edges?: number[]; // selected edge indexes (0-based position in edgeGroups array)
    faces?: number[]; // selected face indexes (0-based position in faceGroups array)
  };
}

const EMPTY_ASSEMBLY: AbundanceObject = {
  geometry: [],
  plane: {
    origin: [0, 0, 0],
    xDir: [1, 0, 0],
    normal: [0, 0, 1],
  },
  color: defaultColor,
  tags: [],
  bom: [],
  geometryType: "replicad.Shape3D",
  nonReplicadSerialized: undefined,
  boundingBox: EMPTY_BOUNDS,
  metadata: {},
};

/** The geometry type of a replicad object (or of the first of an array). */
function dimensionLabel(geom: any): ReplicadGeometryType {
  if (geom instanceof replicad.Drawing) {
    return "replicad.Drawing";
  } else if (geom instanceof replicad.Wire) {
    return "replicad.Wire";
  } else if (geom instanceof replicad.Vertex) {
    return "replicad.Vertex";
  } else if (geom instanceof replicad.Face) {
    return "replicad.Face";
  } else if (replicad.isShape3D(geom)) {
    return "replicad.Shape3D";
  } else if (Array.isArray(geom)) {
    return dimensionLabel(geom[0]); // recurse down the first child of assembly.
  } else {
    throw new Error(
      "Unsupported geometry type: " +
        (geom && geom.constructor ? geom.constructor.name : typeof geom),
    );
  }
}

function _checkFirstDimIs(
  part: AbundanceObject,
  geometryType: GeometryType,
): boolean {
  if (isAssembly(part)) {
    return part.geometry.some((input: AbundanceObject) =>
      _checkFirstDimIs(input, geometryType),
    );
  } else {
    return part && part.geometryType === geometryType;
  }
}

function is2D(part: AbundanceObject): boolean {
  return _checkFirstDimIs(part, "replicad.Drawing");
}

function is3D(part: AbundanceObject): boolean {
  return _checkFirstDimIs(part, "replicad.Shape3D");
}

function isFace(part: AbundanceObject): boolean {
  return _checkFirstDimIs(part, "replicad.Face");
}

function isPoint3D(part: AbundanceObject): boolean {
  return _checkFirstDimIs(part, "replicad.Vertex");
}

function isWireGeometry(part: AbundanceObject): boolean {
  return _checkFirstDimIs(part, "replicad.Wire");
}

function validateMixOfTypes(
  geometries: AbundanceObject[],
):
  | "replicad.Drawing"
  | "replicad.Shape3D"
  | "replicad.Face"
  | "Mixable"
  | undefined {
  const dimensions = geometries
    .map((geom) => {
      const dims: GeometryType[] = [];
      actOnLeafsSync(geom, (leaf: AbundanceLeaf) => {
        dims.push(leaf.geometryType);
        return leaf;
      });
      return dims;
    })
    .flat();
  const constraints = dimensions.map((dim) => {
    if (dim === "replicad.Wire" || dim === "replicad.Vertex") {
      return "Mixable";
    }
    return dim;
  });
  const uniqConst = new Set(constraints);
  if (constraints.some((c) => !isReplicadType(c) && c !== "Mixable")) {
    throw new Error(
      "Input geometries must be shapes. Found: " + dimensions.join(", "),
    );
  }
  if (!(uniqConst.size === 1)) {
    throw new Error(
      "Input geometries must be all 2D, all 3D, all Faces, or mix of wires/points. Found: " +
        dimensions.join(", "),
    );
  }
  return uniqConst.values().next().value as
    | "replicad.Drawing"
    | "replicad.Shape3D"
    | "replicad.Face"
    | "Mixable"
    | undefined;
}

async function getBounds(
  geometry: AbundanceObject,
  context: RequestContext,
): Promise<{ min: number[]; max: number[] }> {
  try {
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;

    await actOnLeafs(geometry, async (leaf: AbundanceLeaf) => {
      if (isReferenceLeaf(leaf)) {
        // Known from the file's size and placement; nothing to load.
        const box = referenceBounds(leaf);
        minX = Math.min(minX, box.min[0]);
        minY = Math.min(minY, box.min[1]);
        minZ = Math.min(minZ, box.min[2]);
        maxX = Math.max(maxX, box.max[0]);
        maxY = Math.max(maxY, box.max[1]);
        maxZ = Math.max(maxZ, box.max[2]);
        return leaf;
      }
      // Loaded to be measured, and deleted once it has been: this runs for
      // every part of an assembly whose box isn't known yet.
      const shape = await geometryProvider!.get(leaf.geometry, context);
      let replicadbox: typeof shape.boundingBox | undefined = undefined;
      try {
        replicadbox = shape.boundingBox;
        let bbox = undefined;
        try {
          bbox = replicadbox.bounds;
        } catch (error) {
          console.error(
            "Failed to get bounds for geometry ID " + leaf.geometry,
            error,
          );
          return {
            min: [minX, minY, minZ],
            max: [maxX, maxY, maxZ],
          };
        }
        minX = Math.min(minX, bbox[0][0]);
        minY = Math.min(minY, bbox[0][1]);
        maxX = Math.max(maxX, bbox[1][0]);
        maxY = Math.max(maxY, bbox[1][1]);

        if (replicadbox instanceof replicad.BoundingBox) {
          // BoundingBox is 3D
          bbox = replicadbox.bounds;
          minZ = Math.min(minZ, bbox[0][2]);
          maxZ = Math.max(maxZ, bbox[1][2]);
        } else {
          // For 2D geometries, set Z bounds to 0 (assuming they lie on the XY plane)
          minZ = Math.min(minZ, 0);
          maxZ = Math.max(maxZ, 0);
        }
        return leaf;
      } finally {
        // A 3D shape makes a new box for each reading; a sketch keeps its own
        if (replicadbox instanceof replicad.BoundingBox) {
          releaseShape(replicadbox);
        }
        releaseShape(shape);
      }
    });

    return {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    };
  } catch (error: any) {
    console.error("GetBounds error:", error);
    throw new Error(`GetBounds failed: ${error.message}`);
  }
}

/**
 * Merges multiple bounding boxes into a single bounding box.
 * Returns a new bounding box that encompasses all input bounds.
 */
function mergeBounds(bounds: AbundanceBounds[]): AbundanceBounds {
  if (bounds.length === 0) {
    return EMPTY_BOUNDS;
  }

  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;

  for (const bound of bounds) {
    minX = Math.min(minX, bound.min[0]);
    minY = Math.min(minY, bound.min[1]);
    minZ = Math.min(minZ, bound.min[2]);
    maxX = Math.max(maxX, bound.max[0]);
    maxY = Math.max(maxY, bound.max[1]);
    maxZ = Math.max(maxZ, bound.max[2]);
  }

  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  };
}

/**
 * Checks if two bounding boxes overlap.
 * Returns true if boxes intersect or touch, false if they are completely separated.
 */
function boundsOverlap(
  bounds1: AbundanceBounds | undefined,
  bounds2: AbundanceBounds | undefined,
): boolean {
  if (!isKnownBounds(bounds1) || !isKnownBounds(bounds2)) {
    return true; // Unknown bounds might overlap anything
  }

  return !(
    bounds1.max[0] < bounds2.min[0] || // bounds1 is completely to the left
    bounds1.min[0] > bounds2.max[0] || // bounds1 is completely to the right
    bounds1.max[1] < bounds2.min[1] || // bounds1 is completely below
    bounds1.min[1] > bounds2.max[1] || // bounds1 is completely above
    bounds1.max[2] < bounds2.min[2] || // bounds1 is completely in front
    bounds1.min[2] > bounds2.max[2] // bounds1 is completely behind
  );
}

/**
 * True if `bounds` is a real box of six finite numbers. An empty box
 * (EMPTY_BOUNDS, all infinite) turns into nulls once stored as JSON, and
 * neither says where anything is.
 */
function isKnownBounds(bounds: unknown): bounds is AbundanceBounds {
  const box = bounds as AbundanceBounds | undefined;
  return (
    !!box &&
    Array.isArray(box.min) &&
    Array.isArray(box.max) &&
    box.min.length === 3 &&
    box.max.length === 3 &&
    [...box.min, ...box.max].every(
      (v) => typeof v === "number" && Number.isFinite(v),
    )
  );
}

/**
 * A branch's bounds from its children's, or undefined unless every child that
 * holds any geometry has known bounds. Merging only the known ones would give
 * a box too small to hold the branch, and cuts against the parts left out
 * would be skipped as if they couldn't touch.
 */
function branchBounds(children: AbundanceObject[]): AbundanceBounds | undefined {
  const holding = children.filter(
    (child) => isLeaf(child) || leafCount(child) > 0,
  );
  const bounds = holding.map((child) => child.boundingBox);
  if (bounds.length === 0 || !bounds.every(isKnownBounds)) {
    return undefined;
  }
  return mergeBounds(bounds as AbundanceBounds[]);
}

/** `branch` with `boundingBox` set to `bounds`, or without one if undefined. */
function withBranchBounds(
  branch: AbundanceObject,
  bounds: AbundanceBounds | undefined,
): AbundanceObject {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { boundingBox: _old, ...rest } = branch;
  return (bounds ? { ...rest, boundingBox: bounds } : rest) as AbundanceObject;
}

/**
 * Sets a branch's bounds from its children's, without measuring anything:
 * the branch is left without bounds unless every child's are known (see
 * branchBounds). Use withAssemblyBoundingBoxes to measure what's missing.
 */
function computeAssemblyBounds(geometry: AbundanceObject): AbundanceObject {
  if (isLeaf(geometry)) {
    return geometry;
  }
  return withBranchBounds(
    geometry,
    branchBounds(geometry.geometry as AbundanceObject[]),
  );
}

/**
 * Gives every part of `geometry` its bounding box. A leaf is measured only if
 * it has no known bounds (or forceRecompute is set); a branch's bounds are
 * always merged again from its children's, so a branch box that misses some
 * of its parts can't survive (see branchBounds). Walking the tree is cheap:
 * only leaves without bounds load their shape.
 *
 * Bounds can still be larger than the part, for example a leaf keeps its
 * bounds through a cut that removes some of it. That only means a later cut
 * isn't skipped when it could have been.
 */
async function withAssemblyBoundingBoxes(
  geometry: AbundanceObject,
  context: RequestContext,
  forceRecompute: boolean = false,
): Promise<AbundanceObject> {
  if (isLeaf(geometry)) {
    if (isKnownBounds(geometry.boundingBox) && !forceRecompute) {
      return geometry;
    }
    let bounds: AbundanceBounds | undefined = undefined;
    try {
      const boundsResult = await getBounds(geometry, context);
      const measured = {
        min: boundsResult.min as [number, number, number],
        max: boundsResult.max as [number, number, number],
      };
      bounds = isKnownBounds(measured) ? measured : undefined;
    } catch (_) {
      // Bounds metadata is an optimization; keep geometry operation non-fatal.
    }
    return withBranchBounds(geometry, bounds);
  }

  const children = await Promise.all(
    (geometry.geometry as AbundanceObject[]).map((child) =>
      withAssemblyBoundingBoxes(child, context, forceRecompute),
    ),
  );
  return withBranchBounds(
    { ...geometry, geometry: children } as AbundanceObject,
    branchBounds(children),
  );
}

function isAbundanceObject(obj: any): obj is AbundanceObject {
  return obj && typeof obj === "object" && "geometry" in obj;
}

function isLeaf(obj: AbundanceObject): obj is AbundanceLeaf {
  return obj !== undefined && !Array.isArray(obj.geometry);
}

function leafCount(assembly: AbundanceObject): number {
  if (isLeaf(assembly)) {
    return 1;
  } else {
    return assembly.geometry.map(leafCount).reduce((acc, i) => acc + i, 0);
  }
}

function actOnLeafsSync(
  assembly: AbundanceObject,
  action: (leaf: AbundanceLeaf) => AbundanceObject,
): AbundanceObject {
  if (isLeaf(assembly)) {
    return action(assembly);
  } else {
    const newChildren = (assembly.geometry as AbundanceObject[])
      .map((child) => actOnLeafsSync(child, action))
      .filter((child) => child !== undefined);
    // Preserve nonReplicadGeom if present
    return {
      ...assembly,
      geometry: newChildren,
    };
  }
}

async function actOnLeafs(
  assembly: AbundanceObject,
  action: (
    leaf: AbundanceLeaf,
  ) => AbundanceLeaf | Promise<AbundanceLeaf | undefined>,
  plane?: SimplePlane,
  nonReplicadSerialized?: any,
): Promise<AbundanceObject> {
  if (!isAbundanceObject(assembly)) {
    return assembly;
  }
  plane = plane || assembly.plane;
  // An array, as everywhere else: an empty object here used to end up as an
  // element of the parent assembly's list (see collectNonReplicadSerialized).
  nonReplicadSerialized =
    nonReplicadSerialized || assembly.nonReplicadSerialized || [];

  if (isLeaf(assembly)) {
    const result = await action(assembly);
    if (result != undefined) {
      return result;
    } else {
      // Empty geometry represented as branch with no leafs
      return {
        ...assembly,
        plane: plane,
        geometry: [],
        nonReplicadSerialized: nonReplicadSerialized,
      };
    }
  } else {
    const children = assembly.geometry as AbundanceObject[];
    const transformedAssembly: any[] = [];
    for (const subAssembly of children) {
      const result = await actOnLeafs(subAssembly, action);
      if (result != undefined && result.geometry?.length > 0) {
        transformedAssembly.push(result);
      }
    }

    // Delete boundingBox after transformation - it's now stale!
    // Child geometries have changed (new IDs from transforms), so old child bounds are invalid
    // By deleting it, withAssemblyBoundingBoxes() will be forced to recompute fresh bounds
    // based on the new geometry positions
    const result = {
      geometry: transformedAssembly,
      plane: plane,
      color: assembly.color,
      tags: assembly.tags,
      bom: assembly.bom,
      metadata: assembly.metadata,
      nonReplicadSerialized: nonReplicadSerialized,
      // ← boundingBox intentionally NOT included
    };

    return result;
  }
}

/**
 * Gets all leafs from an assembly as a flat list.
 */
function flattenAssembly(assembly: AbundanceObject): AbundanceLeaf[] {
  const flattened: AbundanceLeaf[] = [];
  if (assembly == undefined || assembly.geometry == undefined) {
    return flattened;
  }

  //This is a leaf
  if (isLeaf(assembly)) {
    flattened.push(assembly);
    return flattened;
  } else {
    const children = assembly.geometry as AbundanceObject[];
    children.forEach((subAssembly) => {
      flattened.push(...flattenAssembly(subAssembly));
    });
    return flattened;
  }
}

/**
 * Calls action on every Branch and Leaf of assembly. Assembly is not modified.
 */
function walkAssembly(
  assembly: AbundanceObject,
  action: (leaf: AbundanceObject) => void,
) {
  action(assembly);
  if (!isLeaf(assembly)) {
    (assembly.geometry as AbundanceObject[]).forEach((child) => {
      walkAssembly(child, action);
    });
  }
}

function extractBomList(assembly: AbundanceObject): any[] {
  const bomList: any[] = [];
  walkAssembly(assembly, (node: AbundanceObject) => {
    // Code atoms pass through whatever user code returned, which may have no bom
    if (Array.isArray(node.bom)) bomList.push(...node.bom);
  });
  return bomList;
}

/**
 * Filters assembly to only those branches or leafs where predicate(node) is true.
 *
 * If a branch matches the predicate then all its children are included
 * even if those leafs don't themselves match the predicate.
 */
function filterAssembly(
  assembly: AbundanceObject,
  predicate: (leaf: AbundanceObject) => boolean,
): AbundanceObject | undefined {
  if (predicate(assembly)) {
    return assembly;
  }
  if (isLeaf(assembly)) {
    return undefined;
  }
  const filteredChildren = (assembly.geometry as AbundanceObject[])
    .map((child) => filterAssembly(child, predicate))
    .filter((child) => child !== undefined);

  if (filteredChildren.length > 0) {
    return {
      ...assembly,
      geometry: filteredChildren,
    };
  } else {
    return undefined;
  }
}

/**
 * Throws if any of `values` contains a reference (an image, PDF or 3D model;
 * see references.ts), which `operation` can't use because it needs shapes.
 */
function rejectReferences(operation: string, values: unknown[]): void {
  for (const value of values) {
    const candidates = Array.isArray(value) ? value : [value];
    for (const candidate of candidates) {
      if (!isAbundanceObject(candidate)) continue;
      const reference = flattenAssembly(candidate).find(isReferenceLeaf);
      if (reference) {
        const what = referenceTypeName(
          reference.geometryType as ReferenceGeometryType,
        );
        const name = reference.metadata?.reference?.name;
        throw new Error(
          `${operation} needs shapes, but its input includes ${what}` +
            (name ? ` (${name})` : "") +
            ". References are only shown and placed. To combine one with shapes, use an Assembly with Make Disjoint turned off.",
        );
      }
    }
  }
}

/**
 * `value` without its references, for outputs that only make sense for
 * shapes (cut layout, G-code, export). A value that isn't geometry, or has no
 * references, comes back unchanged. A value that is only references becomes
 * an empty assembly.
 */
function withoutReferences<T>(value: T): T {
  if (!isAbundanceObject(value)) return value;
  if (!flattenAssembly(value).some(isReferenceLeaf)) return value;
  const kept = filterAssembly(
    value,
    (node) => isLeaf(node) && !isReferenceLeaf(node),
  );
  // filterAssembly keeps a leaf passing the predicate; keep branches whole
  // otherwise so their tags, plane and metadata survive.
  return (kept ?? { ...EMPTY_ASSEMBLY, geometry: [], plane: value.plane }) as T;
}

/**
 * Recursively extracts geometry that does NOT have "keepout" tags from an assembly or single geometry.
 * @param {Object} inputGeometry - The geometry object to filter keepout tags from
 * @returns {Object|boolean} The geometry without keepout tags, or false if all geometry has keepout tags
 */
function extractKeepOut(
  inputGeometry: AbundanceObject,
): AbundanceObject | false {
  // Keepout is "strong" in that a branch with keepout removes all it's children.
  if (inputGeometry.tags.includes("keepout")) {
    return false;
  } else if (isLeaf(inputGeometry)) {
    return inputGeometry;
  } else {
    // We're on a branch which isn't tagged keepout. check the children. Drop this
    // branch if all children are keepout.
    const filteredChildren = (inputGeometry.geometry as AbundanceObject[])
      .map((child) => extractKeepOut(child))
      .filter((child) => child !== false);
    if (filteredChildren.length === 0) {
      return false;
    } else {
      return {
        ...inputGeometry,
        geometry: filteredChildren,
      };
    }
  }
}

function generateUniqueID(): string {
  return uuidv4();
}

function isAssembly(part: AbundanceObject): part is AbundanceBranch {
  return Array.isArray(part.geometry);
}

// Translate string representation to a replicad plane
function asReplicadPlane(plane: SimplePlane): replicad.Plane {
  return new replicad.Plane(
    [plane.origin[0], plane.origin[1], plane.origin[2]],
    [plane.xDir[0], plane.xDir[1], plane.xDir[2]],
    [plane.normal[0], plane.normal[1], plane.normal[2]],
  );
}

// Translate replicad plane to a simple representation which can be
// shipped between threads.
function asSimplePlane(plane: replicad.Plane): SimplePlane {
  return {
    origin: plane.origin.toTuple(),
    xDir: plane.xDir.toTuple(),
    normal: plane.zDir.toTuple(),
  };
}

const XYPlane: SimplePlane = {
  origin: [0, 0, 0],
  xDir: [1, 0, 0],
  normal: [0, 0, 1],
};

async function hashFileContents(file: File): Promise<string> {
  const arrayBuffer = await file.arrayBuffer();
  let hash = "";
  if (self.crypto?.subtle) {
    const digest = await self.crypto.subtle.digest("SHA-256", arrayBuffer);
    hash = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } else {
    console.warn("SubtleCrypto not available, falling back to simple hash");
    hash = hashString(String.fromCharCode(...new Uint8Array(arrayBuffer)));
  }
  return hash;
}

/**
 * JSON text of `value` that doesn't depend on the order its properties were
 * added in: every object's keys are written in sorted order. Arrays keep their
 * order.
 *
 * Cache keys are built from this rather than JSON.stringify, because the same
 * value can arrive with its properties in a different order. A result that was
 * just computed and the same result read back from the cache are one case: a
 * property that is `undefined` when computed is missing once stored, so a
 * later `{ ...part, selection }` puts it in a different place.
 *
 * @param value - Any JSON-like value
 * @param omitKeys - Property names to leave out, at any depth
 */
function stableStringify(value: unknown, omitKeys: string[] = []): string {
  return JSON.stringify(value, (key, val) => {
    if (omitKeys.includes(key)) {
      return undefined;
    }
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const sorted: Record<string, unknown> = {};
      for (const name of Object.keys(val).sort()) {
        sorted[name] = (val as Record<string, unknown>)[name];
      }
      return sorted;
    }
    return val;
  });
}

/**
 * Generates a concise 32-bit FNV-1a hash for a string (suitable for cache keys).
 * @param {string} str - The input string to hash (e.g., G-code)
 * @returns {string} - 8-character hex hash
 */
function hashString(str: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = (hash * 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Generates a 128-bit hash for a string, returned as 32 hex characters.
 *
 * Uses the well-distributed `cyrb128` mixing function. A 128-bit width is used
 * (rather than {@link hashString}'s 32 bits) where the hash is a cache key and a
 * collision would silently return the wrong geometry: at 128 bits the collision
 * probability is negligible even across millions of shapes. Deterministic and
 * synchronous, so it is safe to use in hot, synchronous id-building paths.
 * @param {string} str - The input string to hash.
 * @returns {string} - 32-character hex hash.
 */
function hashStringWide(str: string): string {
  let h1 = 1779033703,
    h2 = 3144134277,
    h3 = 1013904242,
    h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1, h2, h3, h4]
    .map((h) => (h >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

function assemblyOf(subAssemblies: AbundanceObject[]): AbundanceObject {
  const result: AbundanceBranch = {
    geometry: subAssemblies,
    plane: XYPlane,
    color: defaultColor,
    tags: [],
    bom: [],
    geometryType: subAssemblies[0].geometryType,
    nonReplicadSerialized: collectNonReplicadSerialized(subAssemblies),
  };
  return computeAssemblyBounds(result);
}

/**
 * The non-replicad items (labels) of several objects, as one list for the
 * assembly holding them.
 *
 * An object's own entry may be a list or a single item, and older results
 * carry empty objects that stand for nothing; those are dropped. Assembly
 * computes this both when it builds a result and when it finds one cached,
 * and the two must match exactly: assemblies further down hash their inputs
 * to find their own cached results, so a difference here makes every one of
 * them recompute on the next load.
 */
function collectNonReplicadSerialized(objects: AbundanceObject[]): any[] {
  return objects
    .flatMap((object) => {
      const items = object?.nonReplicadSerialized;
      if (Array.isArray(items)) return items;
      return items ? [items] : [];
    })
    .filter(
      (item) =>
        item && (typeof item !== "object" || Object.keys(item).length > 0),
    );
}

function coPlanar(p1: SimplePlane, p2: SimplePlane): boolean {
  const normalsAreParallel =
    Math.abs(p1.normal[0] * p2.normal[1] - p1.normal[1] * p2.normal[0]) <
      1e-6 &&
    Math.abs(p1.normal[0] * p2.normal[2] - p1.normal[2] * p2.normal[0]) <
      1e-6 &&
    Math.abs(p1.normal[1] * p2.normal[2] - p1.normal[2] * p2.normal[1]) < 1e-6;

  // Check if origins are on the same plane (dot product of normal and vector between origins is zero)
  const originDelta = [
    p2.origin[0] - p1.origin[0],
    p2.origin[1] - p1.origin[1],
    p2.origin[2] - p1.origin[2],
  ];
  const originOnPlane =
    Math.abs(
      p1.normal[0] * originDelta[0] +
        p1.normal[1] * originDelta[1] +
        p1.normal[2] * originDelta[2],
    ) < 1e-6;

  return normalsAreParallel && originOnPlane;
}

export {
  AbundanceBounds,
  AbundanceLeaf,
  AbundanceObject,
  actOnLeafs,
  actOnLeafsSync,
  asReplicadPlane,
  asSimplePlane,
  assemblyOf,
  collectNonReplicadSerialized,
  boundsOverlap,
  computeAssemblyBounds,
  coPlanar,
  defaultColor,
  dimensionLabel,
  extractBomList,
  flattenAssembly,
  filterAssembly,
  walkAssembly,
  extractKeepOut,
  generateUniqueID,
  geometryProvider,
  getBounds,
  hashFileContents,
  hashString,
  stableStringify,
  hashStringWide,
  init,
  is2D,
  is3D,
  isFace,
  validateMixOfTypes,
  isAbundanceObject,
  isAssembly,
  isKnownBounds,
  isLeaf,
  isPoint3D,
  isReferenceLeaf,
  isReplicadType,
  normalizeGeometryType,
  legacyGeometryTypeName,
  isWireGeometry,
  GeometryType,
  rejectReferences,
  withoutReferences,
  leafCount,
  mergeBounds,
  replicad,
  SimplePlane,
  withAssemblyBoundingBoxes,
  XYPlane,
  startHeapMonitor,
  wasmHeapBytes,
  toCloneableError,
  hasWasmCrashed,
  EMPTY_ASSEMBLY,
};
