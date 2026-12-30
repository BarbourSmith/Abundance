import * as workerpool from "workerpool";
import type { ShapeMesh } from "replicad";
import * as replicad from "replicad";
import { loadFont } from "./fonts";
import { ReplicadObject, RequestContext } from "./geometryProvider";
import { shapesOf } from "./exportOutline";
import { text } from "./shapes";
import type { AbundanceLeaf, AbundanceObject } from "./util";
import * as util from "./util";
import { meshFaces } from "./boundedMesh";
import { releaseShape } from "./occtWorkarounds";
import { heartbeat, onHeartbeat } from "./progress";
// @ts-ignore: plain JS module shared with the main thread
import { displayMaterialOf } from "../js/materials.js";
import { calculateZoom } from "../js/cameraZoom.js";
import {
  ReferenceInfo,
  isReferenceId,
  isReferenceLeaf,
  parseReferenceId,
  referenceBounds,
  referenceMatrix,
} from "./references";
import {
  Bounds,
  boundsOverlap,
  diagnoseShape,
  isValidShape,
  measureOverlap,
  shapeBounds,
} from "./geometryDiagnostics";

type DisplayMesh = {
  cameraZoom: number;
  placeholder?: boolean; // the "No output to display" text
  faces?: ShapeMesh;
  edges?: {
    lines: number[];
    edgeGroups: {
      start: number;
      count: number;
      edgeId: number;
    }[];
  };
  color: string;
  // How the part is drawn apart from its colour: "keepout", "glass",
  // "metal" or "default" (see src/js/materials.js)
  material?: string;
  point?: [number, number, number];
  // Per-vertex RGB triples in [0,1], aligned with faces.vertices. Set
  // when an atom supplies a pre-baked metadata.meshOverride. Plain array
  // so it survives JSON serialization through the assembly cache.
  vertexColors?: number[];
  // A reference (image, PDF page, 3D model) the main thread draws from its
  // file instead of a mesh. See references.ts and ReferenceMeshes.jsx.
  reference?: DisplayReference;
};

type DisplayReference = ReferenceInfo & {
  geometryType: string;
  /** The geometry id; equal ids are drawn the same. */
  id: string;
  /** The stored file's cache key. */
  fileKey: string;
  /** Places contentBounds in the world, column-major 4x4. */
  matrix: number[];
  tags: string[];
  /** The file, from the cache, if it is there. */
  file?: Blob;
  resourceFiles?: Record<string, Blob>;
};

const textCache: Map<string, DisplayMesh[]> = new Map();
// Events go to the pool running this worker (see src/js/watchedPool.js)
onHeartbeat(() => workerpool.workerEmit({}));
const started: Promise<boolean> = util.init(false);
started.then(
  () => util.startHeapMonitor("meshWorker"),
  () => {}, // Reported by the task that needed it (see runTask)
);

/**
 * LRU of deserialized shapes, keyed by project and geometry id.
 *
 * Display requests carry no operation id, so GeometryProvider keeps nothing
 * between them and each would read every leaf from IndexedDB and re-parse its
 * BREP. Clicking back to something shown a moment ago paid that full cost
 * again. Geometry ids are content addressed, so a cached shape only goes
 * stale when Recompute Project rebuilds the stored shapes, which calls
 * forgetProject. Otherwise entries are only evicted to bound memory.
 *
 * The bound is on the total length of the stored shapes the entries came
 * from, a rough measure of their size in memory. A count of entries was too
 * small for an assembly of many simple parts, which then reloaded some of
 * its parts on every request, and too large for a few very detailed ones.
 *
 * workerpool runs one task at a time per worker, and eviction only happens
 * between tasks (see runTask) or, while a display mesh is made, between
 * the shapes it works through (see eachShapes), so a shape is never deleted
 * while a task is still using it.
 */
const SHAPE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const shapeCache = new Map<string, { shape: ReplicadObject; bytes: number }>();
let shapeCacheBytes = 0;

const shapeCacheKey = (id: string, context: RequestContext) =>
  `${context?.project ?? ""}|${id}`;

/**
 * Loads the shapes a task is about to use into the cache with one read of
 * IndexedDB, instead of one read per shape as each is asked for. Ids that
 * can't be loaded are skipped: getShapeCached reports them when it is asked
 * for them.
 */
async function preloadShapes(
  ids: string[],
  context: RequestContext,
): Promise<void> {
  const missing = ids.filter(
    (id) =>
      typeof id === "string" &&
      !isReferenceId(id) &&
      !shapeCache.has(shapeCacheKey(id, context)),
  );
  if (missing.length === 0) return;
  heartbeat("loading shapes");
  let loaded;
  try {
    loaded = await util.geometryProvider!.getMany(missing, context);
  } catch (e) {
    console.warn("Couldn't preload shapes; loading them one at a time", e);
    return;
  }
  for (const [id, entry] of loaded) {
    shapeCache.set(shapeCacheKey(id, context), entry);
    shapeCacheBytes += entry.bytes;
  }
}

/**
 * A leaf's shape. References (images, PDFs, models) have none and come back
 * undefined, so per-part loops skip them while keeping part numbers.
 */
async function getShapeCached(
  id: string,
  context: RequestContext,
): Promise<ReplicadObject> {
  if (isReferenceId(id)) {
    return undefined as unknown as ReplicadObject;
  }
  // Tasks load each part's shape before working on it
  heartbeat("loading a shape");
  const key = shapeCacheKey(id, context);
  let hit = shapeCache.get(key);
  if (!hit) {
    await preloadShapes([id], context);
    hit = shapeCache.get(key);
  }
  if (hit) {
    // Refresh recency.
    shapeCache.delete(key);
    shapeCache.set(key, hit);
    return hit.shape;
  }
  // Not loadable in a batch (the empty shape, or a missing or broken one):
  // get() returns it or throws the reason. Not cached.
  return util.geometryProvider!.get(id, context);
}

/**
 * Calls `use` with the shapes of `ids` a few at a time: first those already
 * in the cache, then the others one stored shape, with its moved and rotated
 * copies, at a time, trimming the cache after each. However many shapes are
 * asked for, about a cache's worth is in memory at once, where loading them
 * all first took memory in proportion to the size of the assembly. `use` must
 * not keep a shape once it has returned.
 *
 * An id that can't be loaded fails as getShapeCached fails for it.
 */
async function eachShapes(
  ids: string[],
  context: RequestContext,
  use: (shapes: Map<string, ReplicadObject>) => void,
): Promise<void> {
  const cached = new Map<string, ReplicadObject>();
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    if (typeof id !== "string" || isReferenceId(id)) continue;
    const key = shapeCacheKey(id, context);
    const hit = shapeCache.get(key);
    if (hit) {
      // Refresh recency.
      shapeCache.delete(key);
      shapeCache.set(key, hit);
      cached.set(id, hit.shape);
    } else {
      missing.push(id);
    }
  }
  if (cached.size > 0) use(cached);

  const loading = util.geometryProvider!.loadEach(missing, context);
  for await (const group of loading) {
    const shapes = new Map<string, ReplicadObject>();
    // Shapes only get() could give; they aren't cached
    const loose: ReplicadObject[] = [];
    heartbeat("loading shapes");
    try {
      for (const [id, entry] of group) {
        if (entry) {
          shapeCache.set(shapeCacheKey(id, context), entry);
          shapeCacheBytes += entry.bytes;
          shapes.set(id, entry.shape);
        } else {
          // The empty shape, or a missing or broken one: get() returns it
          // or throws the reason.
          const shape = await util.geometryProvider!.get(id, context);
          loose.push(shape);
          shapes.set(id, shape);
        }
      }
      use(shapes);
    } finally {
      loose.forEach(releaseShape);
      trimShapeCache();
    }
  }
}

function evictShape(key: string): void {
  const entry = shapeCache.get(key);
  if (!entry) return;
  shapeCache.delete(key);
  shapeCacheBytes -= entry.bytes;
  releaseShape(entry.shape);
}

function trimShapeCache(): void {
  while (shapeCacheBytes > SHAPE_CACHE_MAX_BYTES && shapeCache.size > 0) {
    evictShape(shapeCache.keys().next().value as string);
  }
}

/**
 * Drops a project's cached shapes. Recompute Project rebuilds the stored
 * shapes, and one stored broken can come back different under the same id.
 */
function forgetProject(project: string): void {
  const prefix = `${project ?? ""}|`;
  for (const key of [...shapeCache.keys()]) {
    if (key.startsWith(prefix)) evictShape(key);
  }
}

/**
 * Tells the pool if `error` means OpenCascade has crashed here, so it replaces
 * this worker. Called wherever an error from OpenCascade is caught.
 */
function noteCrash(error: unknown): void {
  const before = util.hasWasmCrashed();
  const { message } = util.toCloneableError(error) as Error;
  if (!before && util.hasWasmCrashed()) {
    workerpool.workerEmit({ crashed: String(message) });
  }
}

/**
 * Run a worker task once OpenCascade is loaded, trimming the shape cache when
 * it has finished.
 */
async function runTask<T>(task: () => Promise<T>): Promise<T> {
  try {
    await started;
  } catch (error) {
    workerpool.workerEmit({ loadFailed: (error as Error).message });
    throw error;
  }
  workerpool.workerEmit({ ready: true });
  try {
    return await task();
  } catch (error) {
    noteCrash(error);
    throw util.toCloneableError(error);
  } finally {
    // After a crash the shapes can't be trusted, not even to delete them
    if (!util.hasWasmCrashed()) trimShapeCache();
  }
}

type Box = { min: number[]; max: number[] };

/** Grows `box` to hold the points in `coordinates` (x, y, z, x, y, z, ...). */
function growBox(box: Box, coordinates: ArrayLike<number>): void {
  for (let i = 0; i + 2 < coordinates.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const c = coordinates[i + axis];
      if (c < box.min[axis]) box.min[axis] = c;
      if (c > box.max[axis]) box.max[axis] = c;
    }
  }
}

/**
 * The camera zoom that frames what is shown: the meshes and the boxes of
 * the references shown with them.
 *
 * The box around the parts is read from the meshes' own points. Asking
 * OpenCascade for each shape's bounding box instead took longer than meshing
 * them (7.6 s of a 14 s request for a 693-part assembly), and the points are
 * within the mesh tolerance of the shapes.
 *
 * Points (Point3D) are left out: one alone is a box of no size, which would
 * zero the zoom. Nothing to frame gives a zoom of 1.
 */
function zoomToFit(meshes: DisplayMesh[], referenceBoxes: Box[]): number {
  try {
    const box = emptyBox();
    for (const mesh of meshes) growBoxToMesh(box, mesh);
    for (const reference of referenceBoxes) {
      growBox(box, reference.min);
      growBox(box, reference.max);
    }
    if (!isFinite(box.min[0])) return 1; // nothing to frame
    const zoom = calculateZoom({
      width: box.max[0] - box.min[0],
      height: box.max[1] - box.min[1],
      depth: box.max[2] - box.min[2],
    });
    if (zoom == 0) {
      throw new Error("Calculated zoom level is zero");
    }
    return zoom;
  } catch (e) {
    console.error("Error generating camera position:", e);
    return 1;
  }
}

const emptyBox = (): Box => ({
  min: [Infinity, Infinity, Infinity],
  max: [-Infinity, -Infinity, -Infinity],
});

/** Grows `box` to hold a mesh. Points (Point3D) are left out. */
function growBoxToMesh(box: Box, mesh: DisplayMesh): void {
  // A solid's edges lie on its faces, so they only matter for a wire
  if (mesh.faces) growBox(box, mesh.faces.vertices);
  else if (mesh.edges) growBox(box, mesh.edges.lines);
}

/**
 * What generateDisplayMesh adds when asked for `parts`, for the per-part
 * mesh cache on the main thread (see partMeshCache.js).
 */
type PartDetails = {
  /** For each mesh entry, the index of the part (leaf) it shows. */
  parts: number[];
  /** For each mesh entry, the box it is framed by, or null for none. */
  boxes: (Box | null)[];
  /** True if the mesh is the "No output to display" text. */
  fallback: boolean;
};

/**
 * Replaces a mesh's number arrays with typed arrays, which take about a
 * third of the memory and cross to the main thread without being copied.
 * Returns the buffers to hand over.
 */
function toTypedArrays(mesh: DisplayMesh): ArrayBuffer[] {
  const buffers: ArrayBuffer[] = [];
  const typed = <T extends Float32Array | Uint32Array>(
    Type: new (values: ArrayLike<number>) => T,
    values: unknown,
  ): T => {
    const array =
      values instanceof Type ? values : new Type(values as number[]);
    buffers.push(array.buffer as ArrayBuffer);
    return array;
  };
  const faces = mesh.faces as any;
  if (faces) {
    faces.vertices = typed(Float32Array, faces.vertices);
    faces.normals = typed(Float32Array, faces.normals ?? []);
    faces.triangles = typed(Uint32Array, faces.triangles);
  }
  const edges = mesh.edges as any;
  if (edges) edges.lines = typed(Float32Array, edges.lines);
  return buffers;
}

/**
 * Generates and memoizes default mesh for display when no output is available.
 * @param {string} id - The unique identifier to store the default mesh in the library
 * @returns {Promise} A promise that resolves to the default text mesh
 */
async function generateDefaultMesh(): Promise<DisplayMesh[]> {
  const s = performance.now();
  const defaultMesh = (await textMesh("No output to display")).map((entry) => ({
    ...entry,
    placeholder: true,
  }));
  console.debug("generated default mesh. took ", performance.now() - s, "ms");

  return defaultMesh;
}

async function textMesh(text: string): Promise<DisplayMesh[]> {
  await util.init();
  await loadFont("ROBOTO");

  const drawing = replicad.drawText(text, {
    fontFamily: "ROBOTO",
    fontSize: 28,
  });
  const meshShape = drawing.sketchOnPlane("XY").extrude(0.0001);
  return [
    {
      cameraZoom: 10,
      faces: meshShape.mesh({ tolerance: 0.1, angularTolerance: 0.5 }),
      edges: meshShape.meshEdges({
        tolerance: 0.1,
        angularTolerance: 0.5,
      }),
      color: util.defaultColor,
    },
  ];
}

const DRAWING_MESH_OPTIONS = { tolerance: 0.1, angularTolerance: 0.5 };

/** A flat solid shown in place of a drawing, which has no faces of its own. */
function meshFilled(
  drawing: { sketchOnPlane(plane: replicad.Plane): any },
  plane: replicad.Plane,
  cameraZoom: number,
  color: string,
): DisplayMesh {
  const threeDShape = drawing.sketchOnPlane(plane).extrude(0.0001);
  return {
    cameraZoom,
    faces: threeDShape.mesh(DRAWING_MESH_OPTIONS),
    edges: threeDShape.meshEdges(DRAWING_MESH_OPTIONS),
    color,
  };
}

/** The outlines in a drawing, through any nesting of blueprints. */
function drawingOutlines(shape: any, outlines: any[] = []): any[] {
  if (shape.curves) outlines.push(shape);
  else
    (shape.blueprints ?? []).forEach((b: any) => drawingOutlines(b, outlines));
  return outlines;
}

/**
 * How many curves of a drawing are filled at once. OpenCascade crashes
 * somewhere past 30,000, which the marks of a whole sewing pattern in an SVG
 * Export have.
 */
const CURVES_AT_ONCE = 10000;

/** Display meshes for a drawing, a batch of its shapes at a time. */
function drawingMeshes(
  drawing: replicad.Drawing,
  plane: replicad.Plane,
  cameraZoom: number,
  color: string,
): DisplayMesh[] {
  const batches: ReturnType<typeof shapesOf>[] = [];
  let curves = Infinity;
  for (const shape of shapesOf(drawing)) {
    const more = drawingOutlines(shape).reduce(
      (sum, outline) => sum + outline.curves.length,
      0,
    );
    if (curves + more > CURVES_AT_ONCE) {
      batches.push([]);
      curves = 0;
    }
    batches[batches.length - 1].push(shape);
    curves += more;
  }
  if (batches.length < 2) {
    return batchMeshes(drawing, plane, cameraZoom, color);
  }
  return batches.flatMap((shapes) => {
    heartbeat("meshing");
    const batch = new replicad.Drawing(new replicad.Blueprints(shapes));
    return batchMeshes(batch, plane, cameraZoom, color);
  });
}

/**
 * Display meshes for a drawing of not too many curves. A drawing that can't be filled as a whole,
 * such as an SVG export's projection, which can come back as open fragments,
 * is shown piece by piece: closed outlines filled, open ones as lines.
 */
function batchMeshes(
  drawing: replicad.Drawing,
  plane: replicad.Plane,
  cameraZoom: number,
  color: string,
): DisplayMesh[] {
  try {
    return [meshFilled(drawing, plane, cameraZoom, color)];
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) throw e;
  }
  const meshes: DisplayMesh[] = [];
  //@ts-expect-error - ignore access of private innerShape field
  for (const outline of drawingOutlines(drawing.innerShape)) {
    try {
      if (outline.isClosed()) {
        meshes.push(meshFilled(outline, plane, cameraZoom, color));
      } else {
        const wire = outline.sketchOnPlane(plane).wire;
        meshes.push({
          cameraZoom,
          edges: wire.meshEdges(DRAWING_MESH_OPTIONS),
          color,
        });
      }
    } catch (e) {
      if (e instanceof WebAssembly.RuntimeError) throw e;
      console.warn("Skipping a drawing outline that couldn't be meshed", e);
    }
  }
  return meshes;
}

const SHAPE_MESH_OPTIONS = { tolerance: 0.1, angularTolerance: 0.5 };

/** The display meshes of one part: one, or several for some drawings. */
function meshPart(
  part: AbundanceLeaf,
  geometry: ReplicadObject,
  cameraZoom: number,
): DisplayMesh[] {
  // Generic atom-supplied mesh: short-circuits all tessellation. The
  // atom owns the full render contract (faces, edges, optional vertex
  // colours); meshWorker stays domain-agnostic.
  const override = part.metadata?.meshOverride;
  if (override && override.faces && override.id == part.geometry) {
    return [
      {
        cameraZoom: cameraZoom,
        faces: override.faces,
        edges: override.edges,
        color: part.color,
        ...(override.vertexColors
          ? { vertexColors: override.vertexColors }
          : {}),
      },
    ];
  }
  if (geometry instanceof replicad.Vertex) {
    // Point3D — emit a point coordinate, no mesh geometry
    return [
      {
        cameraZoom: cameraZoom,
        point: (geometry as replicad.Vertex).asTuple(),
        color: part.color,
      },
    ];
  }
  if (geometry instanceof replicad.Wire) {
    // Wire — edges only, no faces
    return [
      {
        cameraZoom: cameraZoom,
        edges: geometry.meshEdges({
          tolerance: 0.03,
          angularTolerance: 0.1,
        }),
        color: part.color,
      },
    ];
  }
  if (geometry instanceof replicad.Drawing) {
    return drawingMeshes(
      geometry,
      util.asReplicadPlane(part.plane),
      cameraZoom,
      part.color,
    );
  }
  // Shape3D — mesh normally
  try {
    return [
      {
        cameraZoom: cameraZoom,
        faces: meshFaces(geometry, SHAPE_MESH_OPTIONS),
        edges: geometry.meshEdges(SHAPE_MESH_OPTIONS),
        color: part.color,
      },
    ];
  } finally {
    // OpenCascade keeps the triangles on the shape. Nothing reads them
    // there again (every mesh() starts by discarding them), so a shape that
    // stays in the cache shouldn't carry them.
    try {
      replicad.getOC().BRepTools.Clean(geometry.wrapped, false);
    } catch {
      // Left as it is
    }
  }
}

async function generateDisplayMesh(
  id: AbundanceObject,
  context: RequestContext,
  options: { parts?: boolean } = {},
): Promise<
  { id: AbundanceObject; mesh: DisplayMesh[] } & Partial<PartDetails>
> {
  // The "No output to display" text, marked as such when parts are asked for
  const fallback = async () => ({
    id,
    mesh: await generateDefaultMesh(),
    ...(options.parts ? { parts: [], boxes: [], fallback: true } : {}),
  });
  try {
    await started;
    let geom = undefined;
    if (util.isAbundanceObject(id)) {
      if (id.geometry.length !== 0) {
        geom = id;
      } else {
        return fallback();
      }
    } else {
      // handle other content types
      if (typeof id === "number" || typeof id === "string") {
        return { id: id, mesh: await textMesh(String(id)) };
      }
      return fallback();
    }

    // Flatten the assembly to remove hierarchy. Skip empty shapes
    const flattened = util.flattenAssembly(geom).filter((part) => {
      return part.geometry !== util.geometryProvider?.EMPTY_SHAPE_SENTINEL;
    });
    if (flattened.length === 0) {
      return fallback();
    }
    // Set on every entry once the parts are meshed (see zoomToFit)
    const cameraZoom = 1;

    // The parts that are shapes, by geometry id. References aren't meshed;
    // the main thread draws their files.
    const partsWith = new Map<string, number[]>();
    const references: { part: number; reference: DisplayReference }[] = [];
    let shapeCount = 0;
    for (let i = 0; i < flattened.length; i++) {
      const displayObject = flattened[i];
      if (isReferenceLeaf(displayObject)) {
        try {
          references.push({
            part: i,
            reference: await displayReference(displayObject, context),
          });
        } catch (e) {
          console.error("Can't display reference:", e);
        }
        continue;
      }
      shapeCount++;
      const sharing = partsWith.get(displayObject.geometry);
      if (sharing) sharing.push(i);
      else partsWith.set(displayObject.geometry, [i]);
    }

    // Each part is meshed as its shape is loaded, so the shapes are never
    // all in memory together (see eachShapes).
    const meshesOf: DisplayMesh[][] = [];
    await eachShapes([...partsWith.keys()], context, (shapes) => {
      for (const [geometryId, shape] of shapes) {
        for (const part of partsWith.get(geometryId) ?? []) {
          heartbeat("meshing");
          try {
            const material = displayMaterialOf(flattened[part]);
            meshesOf[part] = meshPart(flattened[part], shape, cameraZoom).map(
              (mesh) => ({ ...mesh, material }),
            );
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.error(
              `Error meshing geometry part ${part} (color: ${flattened[part].color}): ${msg}`,
              e,
            );
            noteCrash(e);
            // Skip this part and continue so other parts still display
          }
        }
      }
    });

    // The parts in order, then the references
    const finalMeshes: DisplayMesh[] = [];
    // The part each entry of finalMeshes shows
    const parts: number[] = [];
    for (let part = 0; part < flattened.length; part++) {
      for (const mesh of meshesOf[part] ?? []) {
        finalMeshes.push(mesh);
        parts.push(part);
      }
    }
    for (const { part, reference } of references) {
      finalMeshes.push({
        cameraZoom: cameraZoom,
        color: "",
        reference,
      });
      parts.push(part);
    }
    if (finalMeshes.length === 0 && shapeCount > 0) {
      console.error(
        "All geometry parts failed to mesh — falling back to default mesh",
      );
      return fallback();
    }
    // References are framed by their boxes
    const referenceBoxes = new Map<number, Box>();
    flattened.forEach((leaf, part) => {
      if (!isReferenceLeaf(leaf)) return;
      try {
        referenceBoxes.set(part, referenceBounds(leaf));
      } catch {
        // Shown without framing
      }
    });
    const zoom = zoomToFit(finalMeshes, [...referenceBoxes.values()]);
    for (const mesh of finalMeshes) mesh.cameraZoom = zoom;
    if (!options.parts) return { id: geom, mesh: finalMeshes };

    // For the per-part cache: each entry's own box, and typed arrays that
    // are handed to the main thread instead of copied.
    const buffers: ArrayBuffer[] = [];
    const boxes = finalMeshes.map((mesh, i) => {
      buffers.push(...toTypedArrays(mesh));
      if (mesh.reference) return referenceBoxes.get(parts[i]) ?? null;
      const box = emptyBox();
      growBoxToMesh(box, mesh);
      return isFinite(box.min[0]) ? box : null;
    });
    return new workerpool.Transfer(
      { id: geom, mesh: finalMeshes, parts, boxes, fallback: false },
      [...new Set(buffers)],
    ) as any;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("Error in generateDisplayMesh:", msg, e);
    noteCrash(e);
    // Fall back to default mesh while preserving the original id so callers can update UI state
    return fallback();
  }
}

/**
 * What the main thread needs to draw a reference leaf: how it looks, where
 * it is, and its file from the cache. Blobs cross to the main thread without
 * copying their bytes, and the main thread decodes each file once.
 */
async function displayReference(
  leaf: AbundanceLeaf,
  context: RequestContext,
): Promise<DisplayReference> {
  const info = leaf.metadata?.reference as ReferenceInfo;
  const { fileKey } = parseReferenceId(leaf.geometry)!;
  let stored;
  try {
    stored = await util.geometryProvider!.getReferenceFile(fileKey, context);
  } catch (e) {
    console.warn("Couldn't read reference file " + fileKey, e);
  }
  return {
    ...info,
    geometryType: leaf.geometryType,
    id: leaf.geometry,
    fileKey,
    matrix: referenceMatrix(leaf.geometry),
    tags: leaf.tags ?? [],
    ...(stored ? { file: stored.file } : {}),
    ...(stored?.resources ? { resourceFiles: stored.resources } : {}),
  };
}

/**
 * Generate one mesh per topological Face of each leaf shape, keyed by
 * leaf index. Used by faceselect mode so that clicking a rendered mesh
 * directly identifies which `shape.faces[i]` was picked (as opposed to
 * relying on faceGroups inside a combined mesh).
 *
 * Returns `{ [leafIndex]: Array<{ index: number; faces: ShapeMesh }> }`.
 */
async function generatePerFaceMeshes(
  id: AbundanceObject,
  context: RequestContext,
): Promise<Record<number, { index: number; faces: ShapeMesh }[]>> {
  await started;
  const result: Record<number, { index: number; faces: ShapeMesh }[]> = {};
  if (!util.isAbundanceObject(id) || id.geometry.length === 0) {
    return result;
  }
  const flattened = util.flattenAssembly(id).filter((part) => {
    return part.geometry !== util.geometryProvider?.EMPTY_SHAPE_SENTINEL;
  });
  await preloadShapes(
    flattened.map((part) => part.geometry),
    context,
  );
  for (let leafIndex = 0; leafIndex < flattened.length; leafIndex++) {
    const displayObject = flattened[leafIndex];
    const shape = await getShapeCached(displayObject.geometry, context);
    // Only Shape (3D solids, faces) have a `.faces` accessor.
    if (
      !shape ||
      shape instanceof replicad.Vertex ||
      shape instanceof replicad.Wire ||
      shape instanceof replicad.Drawing
    ) {
      result[leafIndex] = [];
      continue;
    }
    const faces = (shape as replicad.Shape<any>).faces;
    const faceMeshes: { index: number; faces: ShapeMesh }[] = [];
    faces.forEach((face, faceIdx) => {
      heartbeat("meshing");
      try {
        const mesh = face.mesh({ tolerance: 0.1, angularTolerance: 0.5 });
        faceMeshes.push({ index: faceIdx, faces: mesh });
      } catch (e) {
        console.error(`Error meshing face ${faceIdx} of leaf ${leafIndex}:`, e);
        noteCrash(e);
      }
    });
    result[leafIndex] = faceMeshes;
  }
  return result;
}

/**
 * Generate one line mesh per topological Edge of each leaf shape, keyed
 * by leaf index. Used by edgeselect mode.
 *
 * Returns `{ [leafIndex]: Array<{ index: number; edges: {lines, edgeGroups} }> }`.
 */
async function generatePerEdgeMeshes(
  id: AbundanceObject,
  context: RequestContext,
): Promise<Record<number, { index: number; edges: any }[]>> {
  await started;
  const result: Record<number, { index: number; edges: any }[]> = {};
  if (!util.isAbundanceObject(id) || id.geometry.length === 0) {
    return result;
  }
  const flattened = util.flattenAssembly(id).filter((part) => {
    return part.geometry !== util.geometryProvider?.EMPTY_SHAPE_SENTINEL;
  });
  await preloadShapes(
    flattened.map((part) => part.geometry),
    context,
  );
  for (let leafIndex = 0; leafIndex < flattened.length; leafIndex++) {
    const displayObject = flattened[leafIndex];
    const shape = await getShapeCached(displayObject.geometry, context);
    if (
      !shape ||
      shape instanceof replicad.Vertex ||
      shape instanceof replicad.Drawing
    ) {
      result[leafIndex] = [];
      continue;
    }
    const edges = (shape as replicad.Shape<any>).edges;
    const edgeMeshes: { index: number; edges: any }[] = [];
    edges.forEach((edge, edgeIdx) => {
      heartbeat("meshing");
      try {
        const meshed = (edge as any).meshEdges({
          tolerance: 0.03,
          angularTolerance: 0.1,
        });
        edgeMeshes.push({ index: edgeIdx, edges: meshed });
      } catch (e) {
        console.error(`Error meshing edge ${edgeIdx} of leaf ${leafIndex}:`, e);
        noteCrash(e);
      }
    });
    result[leafIndex] = edgeMeshes;
  }
  return result;
}

/**
 * A shape's corners: the distinct ends of its edges, in edge order, so the
 * same shape always numbers them the same way.
 */
function cornersOf(shape: replicad.Shape<any>): number[][] {
  const corners: number[][] = [];
  const seen = new Set<string>();
  for (const edge of shape?.edges ?? []) {
    for (const v of [edge.startPoint, edge.endPoint]) {
      const key = [v.x, v.y, v.z].map((n) => n.toFixed(6)).join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      corners.push([v.x, v.y, v.z]);
    }
  }
  return corners;
}

/**
 * The corners of each leaf shape, keyed by leaf index, numbered as cornersOf
 * does. Used by vertexselect mode.
 *
 * Returns `{ [leafIndex]: Array<{ index: number; point: number[] }> }`.
 */
async function generatePerVertexPoints(
  id: AbundanceObject,
  context: RequestContext,
): Promise<Record<number, { index: number; point: number[] }[]>> {
  await started;
  const result: Record<number, { index: number; point: number[] }[]> = {};
  if (!util.isAbundanceObject(id) || id.geometry.length === 0) {
    return result;
  }
  const flattened = util.flattenAssembly(id).filter((part) => {
    return part.geometry !== util.geometryProvider?.EMPTY_SHAPE_SENTINEL;
  });
  await preloadShapes(
    flattened.map((part) => part.geometry),
    context,
  );
  for (let leafIndex = 0; leafIndex < flattened.length; leafIndex++) {
    const shape = await getShapeCached(flattened[leafIndex].geometry, context);
    if (
      !shape ||
      shape instanceof replicad.Vertex ||
      shape instanceof replicad.Drawing
    ) {
      result[leafIndex] = [];
      continue;
    }
    result[leafIndex] = cornersOf(shape as replicad.Shape<any>).map(
      (point, index) => ({ index, point }),
    );
  }
  return result;
}

/** The parts of a value in display order, the order agent tools number them. */
function partsOf(value: AbundanceObject): AbundanceLeaf[] {
  if (!util.isAbundanceObject(value)) return [];
  return util.flattenAssembly(value).filter((part) => {
    return part.geometry !== util.geometryProvider?.EMPTY_SHAPE_SENTINEL;
  });
}

/** A pick on a part, as the 3D view's selection mode reports it. */
type SelectionRef =
  | { kind: "edge" | "face" | "vertex"; leaf: number; index: number }
  | { kind: "bounds" };

/**
 * Coordinates for picked edges and faces, for the Label atom: an edge's start
 * and end points, a face's center. Parts are numbered as in
 * generatePerEdgeMeshes / generatePerFaceMeshes (non-empty leaves in order),
 * so picks made in selection mode resolve to the same element. A reference
 * that no longer exists (the model changed) resolves to null.
 */
async function resolveSelectionPoints(
  value: AbundanceObject,
  refs: SelectionRef[],
  context: RequestContext,
) {
  await started;
  const parts = util.isAbundanceObject(value)
    ? util
        .flattenAssembly(value)
        .filter(
          (part) =>
            part.geometry !== util.geometryProvider?.EMPTY_SHAPE_SENTINEL,
        )
    : [];
  const xyz = (v: replicad.Vector) => [v.x, v.y, v.z];
  const results = [];
  for (const ref of refs) {
    try {
      // The bounding box of all the parts
      if (ref.kind === "bounds") {
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (const part of parts) {
          const shape = (await getShapeCached(
            part.geometry,
            context,
          )) as replicad.Shape<any>;
          const bounds = shape?.boundingBox?.bounds;
          if (!bounds) continue;
          for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], bounds[0][i]);
            max[i] = Math.max(max[i], bounds[1][i]);
          }
        }
        results.push(Number.isFinite(min[0]) ? { min, max } : null);
        continue;
      }
      const part = parts[ref.leaf];
      if (!part) {
        results.push(null);
        continue;
      }
      const shape = (await getShapeCached(
        part.geometry,
        context,
      )) as replicad.Shape<any>;
      if (ref.kind === "edge") {
        const edge = shape?.edges?.[ref.index];
        results.push(
          edge
            ? { start: xyz(edge.startPoint), end: xyz(edge.endPoint) }
            : null,
        );
      } else if (ref.kind === "vertex") {
        const corner = cornersOf(shape)[ref.index];
        results.push(corner ? { point: corner } : null);
      } else {
        const face = shape?.faces?.[ref.index];
        results.push(face ? { center: xyz(face.center) } : null);
      }
    } catch (e) {
      noteCrash(e);
      results.push(null);
    }
  }
  return results;
}

/**
 * What the agent's set_input_selection asks for: one edge, face, or part of
 * an input's geometry. With point, the one passing nearest it; with center,
 * the one whose center is nearest it; with part and index, that one. type
 * and part narrow the search.
 */
type PickQuery = {
  kind: "edge" | "face" | "part";
  point?: number[];
  center?: number[];
  type?: string;
  part?: number;
  index?: number;
  /** Also pick every candidate just as near as the nearest. */
  all?: boolean;
  alternatives?: number;
};

/** Plain names for replicad's curve and surface types. */
const EDGE_TYPES: Record<string, string> = {
  LINE: "line",
  CIRCLE: "circle",
  ELLIPSE: "ellipse",
};
const FACE_TYPES: Record<string, string> = {
  PLANE: "plane",
  CYLINDRE: "cylinder",
  CONE: "cone",
  SPHERE: "sphere",
  TORUS: "torus",
};

type Vec3 = [number, number, number];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const vec3 = (v: replicad.Vector): Vec3 => [v.x, v.y, v.z];
/** Rounded for the agent to read; -0 shows as 0. */
const round4 = (n: number) => Math.round(n * 1e4) / 1e4 || 0;
const round3v = (v: number[]) => v.map(round4);

/**
 * The circle through three points on an edge, as Code atoms that read picked
 * circles find it (center, unit axis, radius), or null for a straight edge.
 */
function circleThrough(edge: replicad.Edge) {
  const a = vec3(edge.pointAt(0));
  const b = vec3(edge.pointAt(1 / 3));
  const c = vec3(edge.pointAt(2 / 3));
  const ab = sub3(b, a);
  const ac = sub3(c, a);
  const n = cross3(ab, ac);
  const n2 = dot3(n, n);
  if (n2 < 1e-12 * dot3(ab, ab) * dot3(ac, ac)) return null;
  const u = cross3(n, ab);
  const w = cross3(ac, n);
  const k1 = dot3(ac, ac) / (2 * n2);
  const k2 = dot3(ab, ab) / (2 * n2);
  const center: Vec3 = [
    a[0] + u[0] * k1 + w[0] * k2,
    a[1] + u[1] * k1 + w[1] * k2,
    a[2] + u[2] * k1 + w[2] * k2,
  ];
  const len = Math.sqrt(n2);
  const radius = Math.sqrt(dot3(sub3(a, center), sub3(a, center)));
  return { center, axis: n.map((x) => x / len) as Vec3, radius };
}

/** An edge for the agent: its type, size, and where it is. */
function describeEdge(edge: replicad.Edge) {
  const type = EDGE_TYPES[edge.geomType] ?? "curve";
  const start = vec3(edge.startPoint);
  const end = vec3(edge.endPoint);
  const info: Record<string, any> = { type, length: round4(edge.length) };
  let center: Vec3 = vec3(edge.pointAt(0.5));
  const circle = type === "circle" ? circleThrough(edge) : null;
  if (circle) {
    center = circle.center;
    info.center = round3v(circle.center);
    info.radius = round4(circle.radius);
    info.axis = round3v(circle.axis);
    if (!edge.isClosed)
      Object.assign(info, {
        arc: true,
        start: round3v(start),
        end: round3v(end),
      });
  } else {
    Object.assign(info, { start: round3v(start), end: round3v(end) });
    if (type !== "line") info.midpoint = round3v(center);
  }
  return { info, center };
}

/** A face for the agent: its type, size, and where it is. */
function describeFace(face: replicad.Face) {
  const type = FACE_TYPES[face.geomType] ?? "curved";
  const center = vec3(face.center);
  const info: Record<string, any> = {
    type,
    center: round3v(center),
    area: round4(replicad.measureArea(face)),
  };
  if (type === "plane") info.normal = round3v(vec3(face.normalAt()));
  if (type === "cylinder") {
    // The axis and radius, read from the surface itself
    let adaptor: any, cylinder: any, axis: any, direction: any;
    try {
      adaptor = (face as any)._geomAdaptor();
      cylinder = adaptor.Cylinder();
      axis = cylinder.Axis();
      direction = axis.Direction();
      info.radius = round4(cylinder.Radius());
      info.axis = round3v([direction.X(), direction.Y(), direction.Z()]);
    } catch {
      // Described without them
    } finally {
      [direction, axis, cylinder, adaptor].forEach((o) => o?.delete?.());
    }
  }
  return { info, center };
}

/**
 * Find the edges, faces, or parts set_input_selection picks on an input's
 * geometry. Parts are numbered as the other agent tools number them
 * (non-empty leaves in order) and leaf gives each one's place among all the
 * leaves, which is how an Input atom stores its picks. Returns, for each
 * query, the pick and the next nearest candidates, or an error to show.
 */
async function findSelectable(
  value: AbundanceObject,
  queries: PickQuery[],
  context: RequestContext,
) {
  await started;
  const leaves = util.isAbundanceObject(value)
    ? util.flattenAssembly(value)
    : [];
  const parts: { leaf: number; node: AbundanceLeaf }[] = [];
  leaves.forEach((node, leaf) => {
    if (node.geometry !== util.geometryProvider?.EMPTY_SHAPE_SENTINEL) {
      parts.push({ leaf, node });
    }
  });
  const kinds = { edge: "edges", face: "faces", part: "parts" };

  /** The shape of one part, or why it has nothing to pick. */
  const shapeOf = async (
    part: number,
    kind: PickQuery["kind"],
  ): Promise<{ shape?: replicad.Shape<any>; why?: string }> => {
    const { node } = parts[part];
    if (isReferenceLeaf(node)) {
      return { why: `part ${part} is a reference file, not a shape` };
    }
    const shape = await getShapeCached(node.geometry, context);
    if (kind !== "part") {
      if (!shape || shape instanceof replicad.Drawing) {
        return {
          why: `part ${part} is a 2D drawing, which has no ${kinds[kind]} to pick in 3D`,
        };
      }
      if (shape instanceof replicad.Vertex) {
        return { why: `part ${part} is a point` };
      }
      if (kind === "face" && shape instanceof replicad.Wire) {
        return { why: `part ${part} is a wire, which has no faces` };
      }
    }
    return { shape: shape as replicad.Shape<any> };
  };

  const findOne = async (query: PickQuery): Promise<Record<string, any>> => {
    const { kind } = query;
    if (query.part !== undefined && !parts[query.part]) {
      return {
        error: `the shape wired in has ${parts.length} part(s), numbered from 0; there is no part ${query.part}.`,
      };
    }
    const partNumbers =
      query.part !== undefined ? [query.part] : parts.map((_, i) => i);
    const target = query.point ?? query.center;
    const vertex = query.point
      ? replicad.makeVertex(query.point as Vec3)
      : null;
    const distance = vertex ? new replicad.DistanceQuery(vertex) : null;
    const measure = (shape: replicad.AnyShape, center: Vec3) => {
      if (!target) return 0;
      if (distance) {
        try {
          return distance.distanceTo(shape);
        } catch (e) {
          noteCrash(e);
          return Infinity;
        }
      }
      const d = sub3(center, target as Vec3);
      return Math.sqrt(dot3(d, d));
    };
    const candidates: { distance: number; pick: Record<string, any> }[] = [];
    const skipped: string[] = [];
    try {
      for (const part of partNumbers) {
        const { leaf } = parts[part];
        const found = await shapeOf(part, kind);
        if (!found.shape) {
          if (query.part !== undefined) return { error: found.why + "." };
          skipped.push(found.why!);
          continue;
        }
        const shape = found.shape;
        if (kind === "part") {
          const bounds = shape?.boundingBox?.bounds;
          const center: Vec3 = bounds
            ? ([0, 1, 2].map((i) => (bounds[0][i] + bounds[1][i]) / 2) as Vec3)
            : [0, 0, 0];
          candidates.push({
            distance: measure(shape as replicad.AnyShape, center),
            pick: {
              part,
              leaf,
              ...(bounds
                ? {
                    bounding_box: {
                      min: round3v(bounds[0]),
                      max: round3v(bounds[1]),
                    },
                  }
                : {}),
              ...(parts[part].node.tags?.length
                ? { tags: parts[part].node.tags }
                : {}),
            },
          });
          continue;
        }
        const elements: (replicad.Edge | replicad.Face)[] =
          kind === "edge" ? shape.edges : shape.faces;
        try {
          if (query.index !== undefined) {
            const element = elements[query.index];
            if (!element) {
              return {
                error: `part ${part} has ${elements.length} ${kinds[kind]}, numbered from 0; there is no ${kind} ${query.index}.`,
              };
            }
            const { info } =
              kind === "edge"
                ? describeEdge(element as replicad.Edge)
                : describeFace(element as replicad.Face);
            if (query.type && info.type !== query.type) {
              return {
                error: `${kind} ${query.index} of part ${part} is a ${info.type}, not a ${query.type}.`,
              };
            }
            return { pick: { part, leaf, index: query.index, ...info } };
          }
          elements.forEach((element, index) => {
            heartbeat("measuring");
            const { info, center } =
              kind === "edge"
                ? describeEdge(element as replicad.Edge)
                : describeFace(element as replicad.Face);
            if (query.type && info.type !== query.type) return;
            candidates.push({
              distance: measure(element, center),
              pick: { part, leaf, index, ...info },
            });
          });
        } finally {
          elements.forEach((element) => element.delete());
        }
      }
    } finally {
      distance?.delete();
      vertex?.delete();
    }

    if (!candidates.length) {
      const where =
        query.part !== undefined ? `part ${query.part}` : "the shape wired in";
      const what = query.type ? `${query.type} ${kinds[kind]}` : kinds[kind];
      const why = skipped.length
        ? ` (${[...new Set(skipped)].join("; ")})`
        : "";
      return { error: `${where} has no ${what} to pick${why}.` };
    }
    if (kind === "part" && !target) {
      return { pick: candidates[0].pick };
    }
    candidates.sort((a, b) => a.distance - b.distance);
    const withDistance = ({ distance, pick }: (typeof candidates)[number]) => ({
      ...pick,
      distance: round4(distance),
    });
    // Others just as near, such as the other half of a circle drawn as two
    // arcs, or the edges meeting at a corner
    const best = candidates[0].distance;
    const tolerance =
      1e-6 * Math.max(1, ...(target as number[]).map((n) => Math.abs(n)));
    let tied = 1;
    while (
      tied < candidates.length &&
      candidates[tied].distance - best <= tolerance
    ) {
      tied++;
    }
    const picked = query.all ? tied : 1;
    return {
      pick: withDistance(candidates[0]),
      also: candidates.slice(1, picked).map(withDistance),
      as_near: tied - picked,
      nearest: candidates
        .slice(picked, picked + (query.alternatives ?? 2))
        .map(withDistance),
    };
  };

  const results: Record<string, any>[] = [];
  for (const query of queries) {
    try {
      results.push(await findOne(query));
    } catch (e) {
      noteCrash(e);
      results.push({ error: (e as Error).message || String(e) });
    }
  }
  return results;
}

/**
 * Agent diagnostics: check each part (or one part) for invalid shapes, faces
 * that fail to mesh, and sliver faces. Stops after budgetMs and reports how
 * many parts it checked.
 */
async function inspectParts(
  value: AbundanceObject,
  context: RequestContext,
  opts: { part?: number; minFeature: number; budgetMs: number },
) {
  await started;
  const parts = partsOf(value);
  if (opts.part !== undefined && !parts[opts.part]) {
    return { part_count: parts.length, checked: 0, parts: [] };
  }
  const indices =
    opts.part !== undefined ? [opts.part] : parts.map((_, i) => i);
  const start = performance.now();
  const results = [];
  for (const index of indices) {
    if (performance.now() - start > opts.budgetMs) break;
    const leaf = parts[index];
    if (isReferenceLeaf(leaf)) {
      // A file, not a shape: nothing to check.
      results.push({
        index,
        tags: leaf.tags,
        kind: leaf.geometryType,
        problems: [],
      });
      continue;
    }
    try {
      const shape = await getShapeCached(leaf.geometry, context);
      results.push({
        index,
        tags: leaf.tags,
        ...diagnoseShape(shape, opts.minFeature),
      });
    } catch (e) {
      noteCrash(e);
      results.push({
        index,
        tags: leaf.tags,
        kind: "other",
        problems: [`Could not check this part: ${(e as Error).message || e}`],
      });
    }
  }
  return { part_count: parts.length, checked: results.length, parts: results };
}

/**
 * Which of these parts OpenCascade reports as invalid, for the editor's broken
 * geometry flag. Only 3D shapes are checked. Stops after budgetMs; `checked`
 * lists the ids it got to.
 */
async function findInvalidParts(
  ids: string[],
  context: RequestContext,
  budgetMs: number,
) {
  await started;
  const start = performance.now();
  const checked: string[] = [];
  const invalid: string[] = [];
  for (const id of ids) {
    if (performance.now() - start > budgetMs) break;
    try {
      const shape = await getShapeCached(id, context);
      if (
        replicad.isShape3D(shape as replicad.AnyShape) &&
        !isValidShape(shape as replicad.Shape3D)
      ) {
        invalid.push(id);
      }
    } catch (e) {
      noteCrash(e);
      // A part that won't load isn't this check's to report.
    }
    checked.push(id);
    // Each part is done with once it is checked, and an atom can make
    // hundreds of them.
    trimShapeCache();
  }
  return { checked, invalid };
}

/**
 * Agent diagnostics: find parts that overlap. With several groups (an
 * Assembly's inputs) only parts from different groups are compared; with one
 * group, every pair of its parts is.
 */
async function checkInterference(
  groups: { label: string; value: AbundanceObject }[],
  context: RequestContext,
  opts: { minVolume: number; budgetMs: number },
) {
  await started;
  type Entry = {
    group: number;
    part: number;
    leaf: AbundanceLeaf;
    shape: replicad.Shape3D;
    bounds: Bounds;
  };
  const entries: Entry[] = [];
  let skippedNonSolid = 0;
  for (const [group, { value }] of groups.entries()) {
    const parts = partsOf(value);
    for (const [part, leaf] of parts.entries()) {
      const shape = await getShapeCached(leaf.geometry, context);
      if (
        !(shape instanceof replicad.Shape) ||
        shape instanceof replicad.Vertex ||
        shape instanceof replicad.Wire
      ) {
        skippedNonSolid++;
        continue;
      }
      const bounds = shapeBounds(shape as replicad.Shape3D);
      if (!bounds) continue;
      entries.push({
        group,
        part,
        leaf,
        shape: shape as replicad.Shape3D,
        bounds,
      });
    }
  }

  const describe = (e: Entry) => ({
    input: groups[e.group].label,
    part: e.part,
    ...(e.leaf.tags?.length ? { tags: e.leaf.tags } : {}),
  });
  const start = performance.now();
  const overlaps = [];
  let compared = 0;
  let incomplete = false;
  outer: for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (groups.length > 1 && a.group === b.group) continue;
      if (!boundsOverlap(a.bounds, b.bounds)) continue;
      if (performance.now() - start > opts.budgetMs) {
        incomplete = true;
        break outer;
      }
      compared++;
      heartbeat("comparing parts");
      try {
        const overlap = measureOverlap(a.shape, b.shape, opts.minVolume);
        if (overlap)
          overlaps.push({ a: describe(a), b: describe(b), ...overlap });
      } catch (e) {
        noteCrash(e);
        overlaps.push({
          a: describe(a),
          b: describe(b),
          error: `Intersection failed: ${(e as Error).message || e}`,
        });
      }
    }
  }
  return {
    parts: entries.length,
    ...(skippedNonSolid ? { skipped_non_solid: skippedNonSolid } : {}),
    pairs_intersected: compared,
    incomplete,
    overlaps,
  };
}

workerpool.worker({
  generateDisplayMesh: (
    id: AbundanceObject,
    context: RequestContext,
    options?: { parts?: boolean },
  ) => runTask(() => generateDisplayMesh(id, context, options)),
  generatePerFaceMeshes: (id: AbundanceObject, context: RequestContext) =>
    runTask(() => generatePerFaceMeshes(id, context)),
  generatePerEdgeMeshes: (id: AbundanceObject, context: RequestContext) =>
    runTask(() => generatePerEdgeMeshes(id, context)),
  generatePerVertexPoints: (id: AbundanceObject, context: RequestContext) =>
    runTask(() => generatePerVertexPoints(id, context)),
  resolveSelectionPoints: (
    value: AbundanceObject,
    refs: SelectionRef[],
    context: RequestContext,
  ) => runTask(() => resolveSelectionPoints(value, refs, context)),
  findSelectable: (
    value: AbundanceObject,
    queries: PickQuery[],
    context: RequestContext,
  ) => runTask(() => findSelectable(value, queries, context)),
  inspectParts: (
    value: AbundanceObject,
    context: RequestContext,
    opts: { part?: number; minFeature: number; budgetMs: number },
  ) => runTask(() => inspectParts(value, context, opts)),
  findInvalidParts: (
    ids: string[],
    context: RequestContext,
    budgetMs: number,
  ) => runTask(() => findInvalidParts(ids, context, budgetMs)),
  checkInterference: (
    groups: { label: string; value: AbundanceObject }[],
    context: RequestContext,
    opts: { minVolume: number; budgetMs: number },
  ) => runTask(() => checkInterference(groups, context, opts)),
  forgetProject,
  /** The size of this worker's OpenCascade memory, which only grows. */
  wasmHeapBytes: () => started.then(() => util.wasmHeapBytes()),
});
