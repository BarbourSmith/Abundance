import * as replicad from "replicad";
import shrinkWrap from "replicad-shrink-wrap";
import { getReplicadLiveCounts } from "./replicadInstrument";
import {
  AbundanceObject,
  asReplicadPlane,
  flattenAssembly,
  generateUniqueID,
  hashStringWide,
  hashString,
  SimplePlane,
} from "./util";
import {
  getShape,
  getShapes,
  putShape,
  deleteProjectCache,
  shapeExists,
  getAllProjectIds,
  StoredGeometryRecord,
  filter,
  getBinary,
  putBinary,
  StoredBinaryRecord,
  missingKeys,
} from "./indexeddbUtils";
import { isReferenceId, scaleReferenceId, storedKey } from "./references";
import {
  combineDrawings,
  cutAndMarks,
  overlappingGroups,
  shapesOf,
} from "./exportOutline";
import { footprint, outlineProjection } from "./projectionOutline";
import {
  heartbeat,
  reportBooleanInflight,
  reportCadProgress,
} from "./progress";
import { BooleanOpCache } from "./booleanOpCache";
import { releaseHandle, releaseShape, runBooleanMany } from "./occtWorkarounds";
import {
  RigidTransform,
  parseTransformedId,
  rotationXYZ,
  transformId,
  translation,
} from "./lazyTransform";

type ReplicadObject =
  | replicad.Shape3D
  | replicad.Drawing
  | replicad.Wire
  | replicad.Vertex
  | replicad.Face;

type RequestContext = {
  project: string;
  operationId?: string;
  persistIntermediates?: boolean;
  [key: string]: any; // Allows for additional props
};

/**
 * Possible outcome types of a boolean operation. No-op implies the
 * input is == to the output. EmptyShape implies the output is an
 * empty shape, eg intersection of disjoint shapes. NewShape is
 * the typical case where the operation produces a non-empty shape
 * distinct from it's inputs.
 */
enum BooleanOutcome {
  EmptyShape,
  InputShape,
  NewShape,
}

type BooleanResult = {
  outcome: BooleanOutcome;
  inputIndexAsResult?: number; // if outcome is InputShape, which input shape is it.
  resultId: string; // id string of the result
};

// Names a Web Lock a GeometryProvider holds while it uses a project:
// PROJECT_LOCK + holder + "|" + project. See GeometryProvider.holdProject.
const PROJECT_LOCK = "abundance-geometry-cache|";

/** The browser's Web Locks, if it has them. */
function lockManager(): LockManager | undefined {
  return typeof navigator !== "undefined" ? navigator.locks : undefined;
}

/**
 * Manages a cache of geometries. This class provides a list of basic operations
 * that produce new geometries. Calling for a geometry which has already been
 * produced (ie: same operation with same arguments) will result in a cache hit
 * and the cached geometry will be returned instead of re-computing it.
 *
 * Each operation here returns an ID which can be used to perform further operations,
 * or retrieve the geometry via `get(id)`.
 */
class GeometryProvider {
  public EMPTY_SHAPE_SENTINEL = "emptyshape";
  // Ids longer than this are collapsed to a fixed-length digest in `_makeId`.
  // Keeps typical ids human-readable while bounding pathological nested-boolean
  // recipes (observed at 65-78KB) that otherwise dominate large assemblies.
  private static MAX_ID_LENGTH = 512;
  // tolerance under which a boolean result is considered to be equivalent to
  // an input. Ie, indicator of a boolean no-op.
  private static BOOLEAN_TOLERANCE = 1e-5;
  // loadEach reads about this much stored text from IndexedDB at a time:
  // a few shapes first, then as many as their size so far suggests.
  private static LOAD_READ_BYTES = 8 * 1024 * 1024;
  private static LOAD_FIRST_READ = 8;
  private static LOAD_MAX_READ = 256;

  // Set of `toCut\u0000cutter` keys for boolean cuts that previously hung the
  // worker (>watchdog). `recursiveCut` consults `isBadCut` and, rather than
  // re-running a cut that will hang again, surfaces the two failing parts in red.
  // Seeded from the main thread via `setBadCuts` on every (re)start.
  private badCuts: Set<string> = new Set();
  private MAX_PROJECTS = 4;
  private projectLRU: string[] = [];
  private cacheHitMetrics: Record<string, [number, number, number]>; // hits, misses, total-miss-duration-ms
  private warmCache: Map<string, Map<string, ReplicadObject>> = new Map();

  // Persistent (per-project) cache of shape-id pairs with known special
  // boolean outcomes (disjoint / occlusion). Since such outcomes don't create
  // a new shape in the cache they get special handling here to avoid eternally
  // recomputing booleans with no-op outcomes.
  private booleanOpCache: BooleanOpCache = new BooleanOpCache();

  // Tracks batch operations that are currently running so that concurrent
  // requests for an identical batch (same content-hashed id) share the first
  // one's result instead of racing and throwing "already exists".
  private inFlightBatches: Map<
    string,
    { promise: Promise<void>; resolve: () => void }
  > = new Map();
  private batchMetrics: [number, number] = [0, 0];

  // Every tab's worker shares the cache, and deletes from it: it evicts
  // projects it no longer uses, and a save sweeps away the shapes its own
  // atoms don't use. Shapes this tab's atoms still name must not go, so this
  // holds a lock on each project in use here (see holdProject), and nothing
  // is deleted from a project another provider holds.
  private readonly lockHolder: string = generateUniqueID();
  private projectLocks: Map<string, () => void> = new Map();

  /** Settles once the evictions started so far are done. */
  evictions: Promise<void> = Promise.resolve();

  constructor(logMetrics: boolean = true) {
    this.cacheHitMetrics = {};

    if (logMetrics) {
      setInterval(() => {
        console.warn("[GeometryProvider] cache metrics:", this.cacheHitMetrics);
        console.warn(
          "[GeometryProvider] replicad live shapes:",
          getReplicadLiveCounts(),
        );
      }, 10000);
    }
  }
  private cacheHit(id: string): void {
    const type = id.split(/[-#]/)[0];
    if (!this.cacheHitMetrics[type]) {
      this.cacheHitMetrics[type] = [0, 0, 0];
    }
    this.cacheHitMetrics[type][0]++;
  }

  private cacheMiss(id: string, durationMs: number = 0): void {
    const type = id.split(/[-#]/)[0];
    if (!this.cacheHitMetrics[type]) {
      this.cacheHitMetrics[type] = [0, 0, 0];
    }
    this.cacheHitMetrics[type][1]++;
    this.cacheHitMetrics[type][2] += durationMs;
  }

  private _badCutKey(toCut: string, cutter: string): string {
    return toCut + "\u0000" + cutter;
  }

  /**
   * Replace the set of known-hanging boolean cuts. Called from the main thread
   * (CadWorkerManager) on every worker (re)start with the cuts that previously
   * timed out, so this fresh worker skips them instead of hanging again.
   */
  setBadCuts(pairs: Array<{ toCut: string; cutter: string }>): void {
    this.badCuts = new Set(
      (pairs || []).map((p) => this._badCutKey(p.toCut, p.cutter)),
    );
  }

  /** True if cutting `toCut` by `cutter` previously hung the worker. */
  isBadCut(toCut: string, cutter: string): boolean {
    return this.badCuts.has(this._badCutKey(toCut, cutter));
  }

  private updateLRU(projectId: string) {
    const idx = this.projectLRU.indexOf(projectId);
    const newProject = idx === -1;
    if (!newProject) {
      this.projectLRU.splice(idx, 1);
    }
    this.projectLRU.push(projectId);
    if (newProject) {
      this.holdProject(projectId);
      this.booleanOpCache.loadProject(projectId);
      if (this.projectLRU.length > this.MAX_PROJECTS) {
        this.letGoOfProject(this.projectLRU.shift()!);
      }
      // We specifically don't await this async task since cleanup
      // of old projects can happen slowly in the back ground and
      // doesn't need to block other cache operations. One eviction at a
      // time, so two never delete the same project.
      this.evictions = this.evictions.then(() =>
        this.evictProjectsBesides(new Set(this.projectLRU)),
      );
    }
  }

  private evictProjectsBesides(projectIds: Set<string>) {
    return getAllProjectIds()
      .then(async (allIds) => {
        if (allIds.size <= this.MAX_PROJECTS) {
          return;
        }
        const evictIds = Array.from(allIds).filter((id) => !projectIds.has(id));
        for (const evictId of evictIds) {
          // Open in another tab, whose atoms still name its shapes
          if ((await this.projectHolders(evictId)).size > 0) {
            continue;
          }
          await deleteProjectCache(evictId);
          this.booleanOpCache.forgetProject(evictId);
        }
      })
      .catch((error) => {
        console.error("Evict projects failed.");
        console.error(error);
      });
  }

  /**
   * Holds a lock on a project until letGoOfProject, so that no other tab's
   * worker deletes its shapes: they evict only projects nobody holds, and
   * sweep only projects no other provider holds (see projectHolders). The
   * lock is a Web Lock, so the browser lets go of it when the worker ends.
   * Each provider's locks are named for it, which tells them apart even
   * within one page.
   */
  private holdProject(projectId: string): void {
    const locks = lockManager();
    if (!locks || this.projectLocks.has(projectId)) return;
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    this.projectLocks.set(projectId, letGo);
    locks
      .request(
        PROJECT_LOCK + this.lockHolder + "|" + projectId,
        { mode: "shared" },
        () => held,
      )
      .catch((error) => {
        console.warn(`Couldn't lock the cache of project ${projectId}`, error);
      });
  }

  private letGoOfProject(projectId: string): void {
    this.projectLocks.get(projectId)?.();
    this.projectLocks.delete(projectId);
  }

  /**
   * The providers, in any tab, holding a lock on the project (see
   * holdProject): their ids, this one's included. Empty where the browser
   * has no Web Locks.
   */
  private async projectHolders(projectId: string): Promise<Set<string>> {
    const holders = new Set<string>();
    const locks = lockManager();
    if (!locks) return holders;
    const { held = [], pending = [] } = await locks.query();
    // A lock just asked for can still be waiting to be granted
    for (const lock of [...held, ...pending]) {
      const name = lock.name ?? "";
      if (!name.startsWith(PROJECT_LOCK)) continue;
      const rest = name.slice(PROJECT_LOCK.length);
      const split = rest.indexOf("|");
      if (split >= 0 && rest.slice(split + 1) === projectId) {
        holders.add(rest.slice(0, split));
      }
    }
    return holders;
  }

  /** Whether another provider, usually another tab's, uses the project. */
  private async usedElsewhere(projectId: string): Promise<boolean> {
    const holders = await this.projectHolders(projectId);
    holders.delete(this.lockHolder);
    return holders.size > 0;
  }

  /**
   * An alternative to createIfAbsent which allows for the case where
   * this operation is a no-op and in fact doesn't need to put a
   * new entry into the cache. Generally should be used for boolean
   * operations.
   *
   * @param resultId
   * @param args
   * @param context
   * @param operation
   * @param resultCanBeArg - which args the result may legitimately equal. A
   *     volume match against any other arg is a coincidence, so the result is
   *     stored as a new shape instead of being replaced by that arg.
   * @returns
   */
  private async maybeOp(
    resultId: string,
    args: string[],
    context: RequestContext,
    operation: (
      inputs: replicad.Shape3D[] | replicad.Drawing[],
    ) => replicad.Shape3D | replicad.Drawing,
    resultCanBeArg: (index: number) => boolean = () => true,
  ): Promise<BooleanResult> {
    this.updateLRU(context.project);
    // check shape cache
    if (
      this.keptInWarmCache(resultId, context) ||
      (await shapeExists(context.project, resultId))
    ) {
      this.cacheHit(resultId);
      return { outcome: BooleanOutcome.NewShape, resultId: resultId };
    }

    // Start actual computation of the op. No cache had the result ready for us.
    const start = performance.now();
    console.warn(
      `[boolean] ${resultId.split("-")[0]} starting for ${resultId}`,
    );
    // deserialize args
    const geoms = await Promise.all(
      args.map((shapeid) => this.get(shapeid, context)),
    );
    console.warn(
      `[boolean] ${resultId.split("-")[0]} deserialize finished at ${
        performance.now() - start
      }`,
    );
    try {
      return await this.runOp(resultId, args, geoms, context, operation, {
        resultCanBeArg,
        start,
      });
    } finally {
      // The inputs were loaded for this operation alone. Freed now, their
      // memory is there for the next one; left to the garbage collector,
      // which doesn't see WebAssembly memory fill up, they pile up.
      geoms.forEach(releaseShape);
    }
  }

  /** The part of maybeOp that runs once its inputs are loaded. */
  private async runOp(
    resultId: string,
    args: string[],
    geoms: ReplicadObject[],
    context: RequestContext,
    operation: (
      inputs: replicad.Shape3D[] | replicad.Drawing[],
    ) => replicad.Shape3D | replicad.Drawing,
    {
      resultCanBeArg,
      start,
    }: { resultCanBeArg: (index: number) => boolean; start: number },
  ): Promise<BooleanResult> {
    // case 2D
    if (this.areAllDrawings(geoms)) {
      // Skip all no-op style optimizations here. Boolean operations on drawings are faster and
      // drawings are smaller in the cache so the more complicated logic we use for 3d operations
      // isn't worthwhile.
      const result = operation(geoms) as replicad.Drawing;
      //@ts-expect-error - no other way to check if shape is nonexistent
      if (!result.innerShape) {
        return {
          outcome: BooleanOutcome.EmptyShape,
          resultId: this.EMPTY_SHAPE_SENTINEL,
        };
      }
      await putShape(context.project, resultId, result.serialize());
      this.cacheMiss(resultId, start - performance.now());
      console.warn(
        `[boolean] ${resultId.split("-")[0]} drawings. done at ${
          performance.now() - start
        }`,
      );
      return { outcome: BooleanOutcome.NewShape, resultId: resultId };
    }

    // case 3D
    if (this.areAll3DShapes(geoms)) {
      // Only an arg the result may equal needs measuring.
      const volumes = geoms.map((geom, index) =>
        resultCanBeArg(index) ? replicad.measureVolume(geom) : NaN,
      );
      console.warn(
        `[boolean] ${resultId.split("-")[0]} arg volumes measured at: ${
          performance.now() - start
        }`,
      );
      const result = this.as3dShapeOrThrow(
        operation(geoms) as replicad.AnyShape,
      );
      console.warn(
        `[boolean] ${resultId.split("-")[0]} operation finished at: ${
          performance.now() - start
        }`,
      );

      let toReturn = undefined;
      try {
        // use volume measurements to identify possible no-op conditions.
        const resVol = replicad.measureVolume(result);
        if (resVol < GeometryProvider.BOOLEAN_TOLERANCE) {
          toReturn = {
            outcome: BooleanOutcome.EmptyShape,
            resultId: this.EMPTY_SHAPE_SENTINEL,
          };
        } else {
          const volumeMatchIndex = volumes.findIndex(
            (inputVol, index) =>
              resultCanBeArg(index) &&
              Math.abs(resVol - inputVol) < GeometryProvider.BOOLEAN_TOLERANCE,
          );
          if (volumeMatchIndex >= 0) {
            toReturn = {
              outcome: BooleanOutcome.InputShape,
              inputIndexAsResult: volumeMatchIndex,
              resultId: args[volumeMatchIndex],
            };
          } else {
            await putShape(context.project, resultId, result.serialize());
            console.warn(
              `[boolean] ${resultId.split("-")[0]} new shape serialized at: ${
                performance.now() - start
              }`,
            );
            toReturn = {
              outcome: BooleanOutcome.NewShape,
              resultId: resultId,
            };
          }
        }
      } finally {
        // Stored, or the same as an input, or nothing: not needed either way
        if (!(geoms as ReplicadObject[]).includes(result)) {
          releaseShape(result);
        }
      }
      this.cacheMiss(resultId, performance.now() - start);
      console.warn(
        `[boolean] ${resultId.split("-")[0]} outcome: ${
          BooleanOutcome[toReturn.outcome]
        }. done at: ${performance.now() - start}`,
      );

      return toReturn;
    }

    // no mix matching for boolean operations
    throw new Error("Boolean args were not all 2D nor all 3D");
  }

  // Returns the id of the geometry once it's been added to the cache.
  // Or undefined if builder results in an empty object.
  //
  // The shape the builder returns is this method's to keep or delete: inside
  // a batch it is kept for the rest of the batch, otherwise it is deleted
  // once it is stored. `resultIsCallers` leaves a stored shape alone, for a
  // builder that hands over a shape its caller made.
  private async createIfAbsent(
    id: string,
    context: RequestContext,
    builder: () => Promise<ReplicadObject | undefined>,
    resultIsCallers: boolean = false,
  ): Promise<string | undefined> {
    this.updateLRU(context.project);
    if (
      this.keptInWarmCache(id, context) ||
      (await shapeExists(context.project, id))
    ) {
      this.cacheHit(id);
    } else {
      const start = performance.now();
      // Begin-marker for a single-shape op (rotate/move/fuse/extrude/fillet/
      // shrinkWrap/...). Mirrors booleanOperation's markers so that a single
      // synchronous OCCT primitive that blocks the worker >90s is identifiable
      // as the last "[op] ... starting" line before the inactivity watchdog
      // fires. `id` encodes the op type + input ids.
      console.warn(`[op] ${id} starting`);
      let geometry: ReplicadObject | undefined;
      try {
        geometry = await builder();
      } catch (err) {
        const e = err as any;
        console.warn(
          `[op] ${id} threw: ${e?.name || "Error"}: ${e?.message ?? String(e)}`,
        );
        throw err;
      }
      if (geometry === undefined) {
        // builder produced nonexistent geometry (eg: intersect of nonoverlapping shapes)
        return undefined;
      }
      const builderMs = Math.round(performance.now() - start);
      if (builderMs > 1000) {
        console.warn(`[op] ${id} builder took ${builderMs}ms`);
      }
      if (context.operationId) {
        this.putInWarmCache(id, context.operationId, geometry);
        if (context.persistIntermediates) {
          await putShape(context.project, id, geometry.serialize());
        }
      } else {
        const serializeStart = performance.now();
        await putShape(context.project, id, geometry.serialize());
        const serializeMs = Math.round(performance.now() - serializeStart);
        if (serializeMs > 1000) {
          console.warn(`[op] ${id} serialize+persist took ${serializeMs}ms`);
        }
        if (!resultIsCallers) releaseShape(geometry);
      }
      const duration = performance.now() - start;
      this.cacheMiss(id, duration);
    }
    return id;
  }

  /**
   * The batch's own copy of a shape, or undefined outside a batch or if the
   * batch hasn't loaded or made it. Not to be deleted or handed out: see
   * getFromWarmCache for a copy the caller may keep.
   */
  private keptInWarmCache(
    id: string,
    context: RequestContext,
  ): ReplicadObject | undefined {
    if (!context.operationId) {
      return undefined;
    }
    const operationCache = this.warmCache.get(context.operationId);
    if (!operationCache) {
      console.error("No warm cache for operation " + context.operationId);
      throw new Error("No warm cache for operation " + context.operationId);
    }
    const result = operationCache.get(id);
    if (result) {
      this.batchMetrics[0]++;
    } else {
      this.batchMetrics[1]++;
    }
    return result;
  }

  /** A copy, owned by the caller, of a shape the batch has loaded or made. */
  private getFromWarmCache(
    id: string,
    context: RequestContext,
  ): ReplicadObject | undefined {
    return this.keptInWarmCache(id, context)?.clone();
  }

  private putInWarmCache(
    id: string,
    operationId: string,
    geometry: ReplicadObject,
  ) {
    const operationCache = this.warmCache.get(operationId);
    if (!operationCache) {
      throw new Error("No warm cache for operation " + operationId);
    }
    operationCache.set(id, geometry);
  }

  /**
   * Retrieves a real geometry from the cache. This should only be used when
   * the caller needs to perform operations which aren't supported by this class,
   * or wants to perform a series of operations whose intervening values won't
   * be cached (this is atypical).
   *
   * The caller owns the shape it gets, inside a batch too, and should
   * delete() it when done if it is large: the memory is then free for the
   * next operation instead of waiting for the garbage collector. (A sketch
   * has nothing to delete.)
   *
   * @param id - ID of the geometry to retrieve
   * @returns The geometry object itself (ie ReplicadObject)
   */
  async get(id: string, context: RequestContext): Promise<ReplicadObject> {
    if (id === this.EMPTY_SHAPE_SENTINEL) {
      console.warn("Attempting to retrieve empty sentinel from the cache");
      return replicad.makeCompound([]) as replicad.Shape3D;
    }
    // References (images, PDFs, models) are files, not shapes. Operations
    // that need shapes reject them before getting here (see worker.ts), so
    // this only catches one that was missed.
    if (isReferenceId(id)) {
      throw new Error(
        "This operation can't use reference images, PDFs or 3D models; they are only shown and placed.",
      );
    }
    // Moves and rotations aren't stored; apply them to the stored base shape.
    const transformed = parseTransformedId(id);
    if (transformed) {
      const base = await this.get(transformed.base, context);
      const moved = this.applyTransform(base, transformed.transform);
      // A moved 3D shape keeps the geometry alive by itself
      if (moved !== base) releaseShape(base);
      return moved;
    }

    const warmCached = this.getFromWarmCache(id, context);
    if (warmCached) {
      this.cacheHit("deserialize");
      return Promise.resolve(warmCached);
    }

    // else use disk cache.

    const shape = await getShape(context.project, id);
    if (shape == undefined) {
      console.trace("Cache miss for id:", id);
      throw new Error(
        `Geometry with ID ${id} not found in cache, context: ${JSON.stringify(
          context,
        )}`,
      );
    }
    const result = this.deserialize(shape.serialized);

    if (
      context.operationId &&
      !this.warmCache.get(context.operationId)?.has(id)
    ) {
      // stash in warm cache to avoid repeated deserialization. The batch
      // keeps this one, so the caller gets a copy as on later calls.
      this.putInWarmCache(id, context.operationId, result);
      return Promise.resolve(result.clone());
    }
    // Outside a batch, or loaded twice at once and the first is the one kept
    return Promise.resolve(result);
  }

  /** Parses a stored shape, which is either a sketch or a 3D shape. */
  private deserialize(serialized: string): ReplicadObject {
    try {
      const result = replicad.deserializeDrawing(serialized);
      this.cacheMiss("deserialize");
      return result;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (e) {
      // Not a Drawing, try Shape3D
      try {
        // As replicad.deserializeShape, but the handle the reader returns
        // is deleted here rather than left for the garbage collector.
        const read = replicad.getOC().BRepToolsWrapper.Read(serialized);
        let result: ReplicadObject;
        try {
          result = replicad.cast(read) as ReplicadObject;
        } finally {
          releaseHandle(read);
        }
        this.cacheMiss("deserialize");
        return result;
      } catch (e2) {
        throw new Error("Failed to deserialize geometry: " + e2);
      }
    }
  }

  /**
   * Loads many shapes, for callers outside an operation such as the mesh
   * worker, and hands them over one stored shape at a time: each step gives
   * the requested ids built from one stored shape, which is that shape and
   * its moved or rotated copies. The copies are OpenCascade locations of the
   * one parse, so they share its geometry.
   *
   * The caller owns the shapes. One that releases each step's shapes before
   * asking for the next never has more than one stored shape in memory,
   * however many it asks for. Stored shapes are read from IndexedDB several
   * to a transaction, which is far quicker than a read for each, and no more
   * than about `LOAD_READ_BYTES` of their text is held at a time.
   *
   * Each id maps to its shape and `bytes`, the length of the stored shape it
   * came from, as a rough measure of its size. An id that is missing or
   * can't be loaded maps to null; get() on it gives the reason.
   */
  async *loadEach(
    ids: string[],
    context: RequestContext,
  ): AsyncGenerator<
    Map<string, { shape: ReplicadObject; bytes: number } | null>
  > {
    // Stored id -> the requested ids built from it
    const uses = new Map<
      string,
      { id: string; transform?: RigidTransform }[]
    >();
    for (const id of new Set(ids)) {
      if (id === this.EMPTY_SHAPE_SENTINEL || isReferenceId(id)) continue;
      const transformed = parseTransformedId(id);
      const base = transformed ? transformed.base : id;
      if (!uses.has(base)) uses.set(base, []);
      uses.get(base)!.push({ id, transform: transformed?.transform });
    }
    const baseIds = [...uses.keys()];
    let readCount = GeometryProvider.LOAD_FIRST_READ;
    let seenCount = 0;
    let seenBytes = 0;
    let next = 0;
    while (next < baseIds.length) {
      const batch = baseIds.slice(next, next + readCount);
      next += batch.length;
      const records = await getShapes(context.project, batch);
      for (const baseId of batch) {
        const baseUses = uses.get(baseId)!;
        const group = new Map<
          string,
          { shape: ReplicadObject; bytes: number } | null
        >(baseUses.map(({ id }) => [id, null]));
        const serialized = records.get(baseId)?.serialized;
        // Let go of the text once it is parsed
        records.delete(baseId);
        let base: ReplicadObject | undefined;
        if (typeof serialized === "string") {
          seenCount++;
          seenBytes += serialized.length;
          try {
            base = this.deserialize(serialized);
          } catch {
            // Left as null; get() reports why
          }
        }
        if (base !== undefined) {
          const bytes = (serialized as string).length;
          let baseReturned = false;
          for (const { id, transform } of baseUses) {
            try {
              const shape: ReplicadObject = transform
                ? this.applyTransform(base, transform)
                : base;
              if (shape === base) baseReturned = true;
              group.set(id, { shape, bytes });
            } catch {
              // Left as null; get() reports why
            }
          }
          // A 3D copy keeps the geometry alive by itself, so a base nobody
          // asked for is released. A sketch's copies may share its curves,
          // so it stays.
          if (!baseReturned && !(base instanceof replicad.Drawing)) {
            releaseShape(base);
          }
        }
        yield group;
      }
      // Size the next read by what the shapes have weighed so far
      const average = seenCount > 0 ? seenBytes / seenCount : 0;
      readCount = Math.max(
        1,
        Math.min(
          GeometryProvider.LOAD_MAX_READ,
          Math.floor(GeometryProvider.LOAD_READ_BYTES / Math.max(1, average)),
        ),
      );
    }
  }

  /**
   * Loads many shapes at once (see loadEach, which a caller that can work
   * through them one at a time should use instead).
   *
   * The result maps each id that loaded to its shape and `bytes`, the length
   * of the stored shape it came from. Ids that are missing or can't be
   * loaded are left out; get() on one of those gives the reason. The caller
   * owns the shapes.
   */
  async getMany(
    ids: string[],
    context: RequestContext,
  ): Promise<Map<string, { shape: ReplicadObject; bytes: number }>> {
    const loaded = new Map<string, { shape: ReplicadObject; bytes: number }>();
    for await (const group of this.loadEach(ids, context)) {
      for (const [id, entry] of group) {
        if (entry) loaded.set(id, entry);
      }
    }
    return loaded;
  }

  /**
   * Applies a lazy move/rotate to a shape loaded from the cache. `shape` is
   * left alone: within a batch it is the warm cache's own copy.
   *
   * 3D shapes are given an OpenCascade location rather than copied, so this
   * is cheap whatever the size of the shape. The result shares its geometry
   * with `shape`, as the copy=false transforms OpenCascade uses do.
   */
  private applyTransform(
    shape: ReplicadObject,
    transform: RigidTransform,
  ): ReplicadObject {
    const [w, x, y, z] = transform.rotation;
    const [tx, ty, tz] = transform.translation;

    if (shape instanceof replicad.Drawing) {
      // Sketches are moved and rotated within their own plane; actions.ts
      // moves and tilts the plane itself, so as before a z offset doesn't
      // move a sketch.
      if (x !== 0 || y !== 0) {
        throw new Error(
          "Internal error. Nonzero x or y rotation found on 2D sketch, these rotations should have been applied to the hosting plane instead.",
        );
      }
      const angle = (2 * Math.atan2(z, w) * 180) / Math.PI;
      const rotated = angle !== 0 ? shape.rotate(angle, [0, 0]) : shape;
      return tx !== 0 || ty !== 0 ? rotated.translate(tx, ty) : rotated;
    }

    const oc = replicad.getOC();
    const trsf = new oc.gp_Trsf();
    const sinHalf = Math.hypot(x, y, z);
    if (sinHalf > 0) {
      const axis = replicad.makeAx1(
        [0, 0, 0],
        [x / sinHalf, y / sinHalf, z / sinHalf],
      );
      trsf.SetRotation(axis, 2 * Math.atan2(sinHalf, w));
      axis.delete();
    }
    const offset = new oc.gp_Vec(tx, ty, tz);
    trsf.SetTranslationPart(offset);
    const location = new oc.TopLoc_Location(trsf);
    let moved: any;
    try {
      moved = shape.wrapped.Moved(location, false);
      return replicad.cast(moved) as ReplicadObject;
    } finally {
      // The copy replicad wraps is a handle of its own
      releaseHandle(moved);
      location.delete();
      offset.delete();
      trsf.delete();
    }
  }

  async clearCache(context: RequestContext): Promise<boolean> {
    this.projectLRU = this.projectLRU.filter((id) => id !== context.project);
    await deleteProjectCache(context.project);
    this.booleanOpCache.forgetProject(context.project);
    return true;
  }

  /**
   * In the given context, removes all saved geometries except those which are
   * in the provided set of IDs to retain.
   */
  async sweepCache(
    idsToRetain: Set<string>,
    context: RequestContext,
  ): Promise<number> {
    const sweepStart = performance.now();
    // Each step is logged as a `phase:` warning (forwarded to the main thread,
    // where the stall watchdog quotes the latest one) and reported as progress
    // (which resets the watchdog), so a slow sweep is neither silent nor killed.
    const phase = (label: string) => {
      const elapsed = Math.round(performance.now() - sweepStart);
      console.warn(`[sweepCache] phase: ${label} (+${elapsed}ms)`);
      reportCadProgress(`sweepCache: ${label}`);
    };
    phase(
      `starting for project ${context.project}, retaining ${idsToRetain.size} ids`,
    );
    // Another tab has this project open, or another project with the same id
    // (they share a cache): its atoms use shapes these ids don't include.
    const usedInAnotherTab = async (step: string) => {
      if (!(await this.usedElsewhere(context.project))) return false;
      phase(`skipping ${step}: project ${context.project} is open elsewhere`);
      return true;
    };
    if (await usedInAnotherTab("the sweep")) {
      return 0;
    }

    // Step 1: filter geometries based on key since that's a much faster approach
    // and we don't need access to the geom values. A moved or rotated shape
    // isn't stored, so keep the base shape it's computed from.
    // Likewise a reference keeps its stored file.
    const storedIds = new Set<string>();
    for (const id of idsToRetain) {
      storedIds.add(storedKey(id));
    }
    phase("scanning ReplicadObject keys");
    const deletedGeoms = await filter(
      context.project,
      "ReplicadObject",
      (shapeKey: string) => {
        return storedIds.has(shapeKey);
      },
      false,
      (visited, deleted) =>
        phase(`ReplicadObject: visited ${visited}, deleted ${deleted}`),
    );
    phase(`ReplicadObject done: deleted ${deletedGeoms}`);

    // Step 2: filter AbundanceObjects based on whether all their geometries
    // are in the idsToRetain set, here we need access to their values.
    phase("scanning AbundanceObject values");
    const deletedAssemblies = await filter(
      context.project,
      "AbundanceObject",
      (shapeKey: string, value?: StoredGeometryRecord) => {
        if (value) {
          try {
            const assembly: AbundanceObject = JSON.parse(value.serialized);
            for (const leaf of flattenAssembly(assembly)) {
              if (!idsToRetain.has(leaf.geometry)) {
                return false;
              }
            }
          } catch (e) {
            console.error(
              "Failed to parse AbundanceObject. Deleting from cache: ",
              e,
            );
            return false; // delete malformed assemblies
          }
          return true;
        }
        console.warn("Received no value for AbundanceObject:", shapeKey);
        return false;
      },
      true,
      (visited, deleted) =>
        phase(`AbundanceObject: visited ${visited}, deleted ${deleted}`),
    );
    phase(`AbundanceObject done: deleted ${deletedAssemblies}`);

    // Step 3: files of references no longer used. Checked again first, as
    // the steps before can take a minute: a tab may have opened since.
    let deletedFiles = 0;
    if (!(await usedInAnotherTab("Binary"))) {
      phase("scanning Binary keys");
      deletedFiles = await filter(
        context.project,
        "Binary",
        (shapeKey: string) => storedIds.has(shapeKey),
        false,
      );
      phase(`Binary done: deleted ${deletedFiles}`);
    }

    // Step 4: drop disjoint/occlusion pairs that reference swept geometry.
    const prunedPairs = await this.booleanOpCache.sweep(
      idsToRetain,
      context.project,
      (label) => phase(`pair cache: ${label}`),
    );
    phase(
      `done: deleted ${deletedGeoms} geometries, ${deletedAssemblies} assemblies, pruned ${prunedPairs} pairs`,
    );

    return deletedGeoms + deletedAssemblies + deletedFiles;
  }

  /**
   * Stores a reference file (see references.ts) under `fileKey` unless it is
   * already stored. The key is the file's content hash, so a stored file
   * never changes.
   */
  async storeReferenceFile(
    fileKey: string,
    file: Blob,
    resources: Record<string, Blob> | undefined,
    context: RequestContext,
  ): Promise<void> {
    if (await shapeExists(context.project, fileKey)) {
      this.cacheHit("file");
      return;
    }
    this.cacheMiss("file");
    await putBinary(context.project, fileKey, file, resources);
  }

  /** A stored reference file, or undefined if it isn't in the cache. */
  async getReferenceFile(
    fileKey: string,
    context: RequestContext,
  ): Promise<StoredBinaryRecord | undefined> {
    return getBinary(context.project, fileKey);
  }

  /**
   * Draws a rectangle with the given dimensions.
   * @param x - The width of the rectangle
   * @param y - The height of the rectangle
   * @returns The ID of the created rectangle
   */
  async drawRectangle(
    x: number,
    y: number,
    context: RequestContext,
  ): Promise<string> {
    const id = this._makeId("rectangle", x, y);
    await this.createIfAbsent(id, context, () => {
      return Promise.resolve(replicad.drawRectangle(x, y));
    });
    return id;
  }

  async drawCircle(radius: number, context: RequestContext): Promise<string> {
    const id = this._makeId("circle", radius);
    await this.createIfAbsent(id, context, () => {
      return Promise.resolve(replicad.drawCircle(radius));
    });
    return id;
  }

  async drawVertex(
    x: number,
    y: number,
    z: number,
    context: RequestContext,
  ): Promise<string> {
    const id = this._makeId("vertex", x, y, z);
    await this.createIfAbsent(id, context, () => {
      return Promise.resolve(replicad.makeVertex([x, y, z]));
    });
    return id;
  }

  async drawPolysides(
    radius: number,
    numberOfSides: number,
    context: RequestContext,
  ): Promise<string> {
    const id = this._makeId("polysides", radius, numberOfSides);
    await this.createIfAbsent(id, context, () => {
      return Promise.resolve(replicad.drawPolysides(radius, numberOfSides));
    });
    return id;
  }

  async drawText(
    text: string,
    options: any,
    context: RequestContext,
  ): Promise<string> {
    const id = this._makeId("text", text, options);
    await this.createIfAbsent(id, context, async () => {
      return Promise.resolve(replicad.drawText(text, options));
    });
    return id;
  }

  async expandCompoundShape(
    id: string,
    context: RequestContext,
  ): Promise<string[]> {
    if (id === this.EMPTY_SHAPE_SENTINEL) {
      return [this.EMPTY_SHAPE_SENTINEL];
    }
    // Split the stored shape and move its parts, so the parts of every moved
    // copy are stored once.
    const transformed = parseTransformedId(id);
    if (transformed) {
      const partIds = await this.expandCompoundShape(transformed.base, context);
      return partIds.map((partId) =>
        transformId(partId, transformed.transform),
      );
    }
    const compound = await this.get(id, context);
    let solids: any[] = [];
    try {
      if (!(compound instanceof replicad.Compound)) {
        return [id];
      }
      solids = this.solidHandles(compound);
      const ids = [];
      for (let i = 0; i < solids.length; i++) {
        const partId = this._makeId("expand", ids.length, id);
        await this.createIfAbsent(partId, context, async () => {
          const solid = solids[i];
          // The wrapper owns the handle from here on
          solids[i] = undefined;
          return this.as3dShapeOrThrow(new replicad.Solid(solid));
        });
        ids.push(partId);
      }
      return ids;
    } finally {
      // Parts that were already stored were never wrapped
      solids.forEach(releaseHandle);
      releaseShape(compound);
    }
  }

  /**
   * A handle, for the caller to delete, to each distinct solid of a compound
   * in the order replicad's iterTopo gives them.
   */
  private solidHandles(compound: replicad.Compound): any[] {
    const oc = replicad.getOC() as any;
    const { TopAbs_SOLID, TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;
    const explorer = new oc.TopExp_Explorer(
      compound.wrapped,
      TopAbs_SOLID,
      TopAbs_SHAPE,
    );
    const solids: any[] = [];
    try {
      for (; explorer.More(); explorer.Next()) {
        const current = explorer.Current();
        if (!solids.some((solid) => solid.IsSame(current))) {
          solids.push(oc.TopoDS.Solid(current));
        }
        releaseHandle(current);
      }
    } finally {
      explorer.delete();
    }
    return solids;
  }

  /**
   * Extrudes a 2D shape into a 3D volume.
   * @param inputId - The ID of the 2D geometry to extrude
   * @param plane - The plane to sketch the shape on
   * @param height - The height of the extrusion
   * @returns The ID of the created extruded geometry
   */
  async extrude(
    inputId: string,
    plane: SimplePlane,
    height: number,
    context: RequestContext,
  ): Promise<string> {
    if (inputId === this.EMPTY_SHAPE_SENTINEL) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    const extrudedId = this._makeId("extrude", inputId, plane, height);
    await this.createIfAbsent(extrudedId, context, async () => {
      const geometry = (await this.get(inputId, context)) as replicad.Drawing;
      const result = geometry
        .sketchOnPlane(asReplicadPlane(plane))
        .extrude(height);
      if (!replicad.isShape3D(result)) {
        throw new Error("Extrusion did not produce a Shape3D");
      }
      return result;
    });
    return extrudedId;
  }

  /**
   * Extrudes a 2D shape into a 3D volume.
   * @param inputId - The ID of the 2D geometry to extrude
   * @param plane - The plane to sketch the shape on
   * @param height - The height of the extrusion
   * @returns The ID of the created extruded geometry
   */
  async extrudeFace(
    inputId: string,
    height: number,
    context: RequestContext,
  ): Promise<string> {
    const extrudedId = this._makeId("extrudeFace", inputId, height);
    await this.createIfAbsent(extrudedId, context, async () => {
      const geometry = (await this.get(inputId, context)) as replicad.Face;
      try {
        const midpoint = [
          geometry.UVBounds.uMin + geometry.UVBounds.uMax,
          geometry.UVBounds.vMin + geometry.UVBounds.vMax,
        ].map((v) => v / 2) as [number, number];
        const extVec = geometry.normalAt(midpoint).normalize().multiply(height);
        const result = replicad.basicFaceExtrusion(geometry, extVec);
        if (!replicad.isShape3D(result)) {
          throw new Error("Face Extrude did not produce a Shape3D");
        }
        return result;
      } finally {
        releaseShape(geometry);
      }
    });
    return extrudedId;
  }

  /**
   * Moves are lazy: nothing is computed or stored until the shape is loaded.
   * See lazyTransform.ts.
   */
  async move(
    id: string,
    dx: number,
    dy: number,
    dz: number,
    // Kept so callers needn't know which operations are lazy.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    context: RequestContext,
  ): Promise<string> {
    if (id === this.EMPTY_SHAPE_SENTINEL) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    return transformId(id, translation(dx, dy, dz));
  }

  /**
   * Rotates about the X, Y and Z axes through the origin, in that order.
   * Sketches can only be rotated about Z. Rotations are lazy like moves.
   */
  async rotate(
    id: string,
    x: number,
    y: number,
    z: number,
    // Kept so callers needn't know which operations are lazy.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    context: RequestContext,
  ): Promise<string> {
    if (id === this.EMPTY_SHAPE_SENTINEL) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    return transformId(id, rotationXYZ(x, y, z));
  }

  async scale(
    id: string,
    scaleFactor: number,
    context: RequestContext,
  ): Promise<string> {
    if (id === this.EMPTY_SHAPE_SENTINEL) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    // A reference is scaled by its id alone, like a move.
    if (isReferenceId(id)) {
      return scaleReferenceId(id, scaleFactor);
    }
    const scaleId = this._makeId("scale", id, scaleFactor);
    await this.createIfAbsent(scaleId, context, async () => {
      const geometry = await this.get(id, context);
      return geometry.scale(scaleFactor);
    });
    return scaleId;
  }

  async fillet(
    id: string,
    radius: number,
    context: RequestContext,
  ): Promise<string> {
    if (id === this.EMPTY_SHAPE_SENTINEL) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    const filletId = this._makeId("fillet", id, radius);
    await this.createIfAbsent(filletId, context, async () => {
      const geometry = await this.get(id, context);
      try {
        if (
          geometry instanceof replicad.Wire ||
          geometry instanceof replicad.Vertex
        ) {
          throw new Error("Cannot fillet a wire or Point3D");
        }
        return (geometry as replicad.Shape3D | replicad.Drawing).fillet(radius);
      } finally {
        releaseShape(geometry);
      }
    });
    return filletId;
  }

  async chamfer(
    id: string,
    size: number,
    context: RequestContext,
  ): Promise<string> {
    if (id === this.EMPTY_SHAPE_SENTINEL) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    const chamferId = this._makeId("chamfer", id, size);
    await this.createIfAbsent(chamferId, context, async () => {
      const geometry = await this.get(id, context);
      try {
        if (
          geometry instanceof replicad.Wire ||
          geometry instanceof replicad.Vertex
        ) {
          throw new Error("Cannot chamfer a wire or Point3D");
        }
        return (geometry as replicad.Shape3D | replicad.Drawing).chamfer(size);
      } finally {
        releaseShape(geometry);
      }
    });
    return chamferId;
  }

  /**
   * Merges faces of a solid that share a surface, removing seam edges left by
   * booleans. Sketches are returned unchanged.
   */
  async simplify(id: string, context: RequestContext): Promise<string> {
    if (id === this.EMPTY_SHAPE_SENTINEL) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    const geometry = await this.get(id, context);
    const is3D = this.isShape3D(geometry);
    releaseShape(geometry);
    if (!is3D) {
      return id;
    }
    const simplifyId = this._makeId("simplify", id);
    await this.createIfAbsent(simplifyId, context, async () => {
      const shape = await this.get(id, context);
      try {
        return (shape as replicad.Shape3D).simplify();
      } finally {
        releaseShape(shape);
      }
    });
    return simplifyId;
  }

  // TODO(tristan): this isn't ideal since it could fall out of sync with
  // replicad definitions of Shape3D
  isShape3D(obj: any): obj is replicad.Shape3D {
    return (
      obj instanceof replicad.CompSolid ||
      obj instanceof replicad.Solid ||
      obj instanceof replicad.Shell ||
      obj instanceof replicad.Compound
    );
  }

  areAllDrawings(objs: ReplicadObject[]): objs is replicad.Drawing[] {
    return objs.every((obj) => obj instanceof replicad.Drawing);
  }

  areAll3DShapes(objs: ReplicadObject[]): objs is replicad.Shape3D[] {
    return objs.every((obj) => this.isShape3D(obj));
  }

  as3dShapeOrThrow(obj: replicad.AnyShape): replicad.Shape3D {
    if (this.isShape3D(obj)) {
      return obj;
    } else {
      throw new Error("Expected a Shape3D but got a " + typeof obj);
    }
  }

  /**
   * @param sketches - whether the inputs are sketches. Sketch intersections
   *     get ids of their own: before drawingWorkarounds.ts they could lose
   *     holes, and those wrong results may still be cached under "intersect-"
   *     ids.
   */
  async intersect(
    inputId1: string,
    inputId2: string,
    context: RequestContext,
    sketches: boolean = false,
  ): Promise<string> {
    if (
      inputId1 === this.EMPTY_SHAPE_SENTINEL ||
      inputId2 === this.EMPTY_SHAPE_SENTINEL
    ) {
      return this.EMPTY_SHAPE_SENTINEL;
    }

    const id = this._makeId(
      sketches ? "intersect2D" : "intersect",
      inputId1,
      inputId2,
    );
    if (this.booleanOpCache.isDisjoint(inputId1, inputId2, context.project)) {
      this.cacheHit("disjoint" + id);
      return this.EMPTY_SHAPE_SENTINEL;
    }
    if (this.booleanOpCache.isOccluded(inputId1, inputId2, context.project)) {
      this.cacheHit("occluded" + id);
      return inputId1;
    }
    if (this.booleanOpCache.isOccluded(inputId2, inputId1, context.project)) {
      this.cacheHit("occluded" + id);
      return inputId2;
    }

    const boolResult = await this.maybeOp(
      id,
      [inputId1, inputId2],
      context,
      (args) => {
        // @ts-expect-error Type coercion happens inside of maybeOp.
        return args[0].intersect(args[1]);
      },
    );
    if (boolResult.outcome == BooleanOutcome.EmptyShape) {
      this.booleanOpCache.recordDisjoint(inputId1, inputId2, context.project);
    }
    if (boolResult.outcome == BooleanOutcome.InputShape) {
      if (boolResult.inputIndexAsResult == 0) {
        this.booleanOpCache.recordOcclusion(
          inputId1,
          inputId2,
          context.project,
        );
      } else if (boolResult.inputIndexAsResult == 1) {
        // Flip args since inputId2 was identical to result.
        this.booleanOpCache.recordOcclusion(
          inputId2,
          inputId1,
          context.project,
        );
      }
    }
    if (boolResult.outcome == BooleanOutcome.NewShape) {
      this.booleanOpCache.recordOcclusion(
        boolResult.resultId,
        inputId1,
        context.project,
      );
      this.booleanOpCache.recordOcclusion(
        boolResult.resultId,
        inputId2,
        context.project,
      );
    }
    return boolResult.resultId;
  }

  // Fuse 1 or more geometries together.
  async fuse(
    inputId1: string,
    inputId2: string,
    context: RequestContext,
  ): Promise<string> {
    if (inputId1 === this.EMPTY_SHAPE_SENTINEL) {
      return inputId2;
    }
    if (inputId2 === this.EMPTY_SHAPE_SENTINEL) {
      return inputId1;
    }
    const sortedArgs = [inputId1, inputId2].sort();
    const resultId = this._makeId("fuse", sortedArgs[0], sortedArgs[1]);

    if (this.booleanOpCache.isOccluded(inputId1, inputId2, context.project)) {
      this.cacheHit("occluded" + resultId);
      return inputId2;
    }
    if (this.booleanOpCache.isOccluded(inputId2, inputId1, context.project)) {
      this.cacheHit("occluded" + resultId);
      return inputId1;
    }

    const boolResult = await this.maybeOp(
      resultId,
      sortedArgs,
      context,
      //@ts-expect-error type coercion done in maybeop.
      (args) => args[0].fuse(args[1]),
    );
    if (boolResult.outcome == BooleanOutcome.InputShape) {
      if (boolResult.inputIndexAsResult == 0) {
        this.booleanOpCache.recordOcclusion(
          sortedArgs[1],
          sortedArgs[0],
          context.project,
        );
      } else if (boolResult.inputIndexAsResult == 1) {
        this.booleanOpCache.recordOcclusion(
          sortedArgs[0],
          sortedArgs[1],
          context.project,
        );
      }
    }
    if (boolResult.outcome == BooleanOutcome.NewShape) {
      this.booleanOpCache.recordOcclusion(
        inputId1,
        boolResult.resultId,
        context.project,
      );
      this.booleanOpCache.recordOcclusion(
        inputId2,
        boolResult.resultId,
        context.project,
      );
    }
    return boolResult.resultId;
  }

  async assemblyFuse(
    assembly: AbundanceObject,
    context: RequestContext,
  ): Promise<string> {
    const partIds = flattenAssembly(assembly)
      .map((part) => part.geometry)
      .filter((id) => id !== this.EMPTY_SHAPE_SENTINEL);
    if (partIds.length === 1) {
      return partIds[0];
    }
    // The id says "fuseAll" so results cached under "assemblyFuse", which
    // were wrong for parts that overlap, aren't reused.
    const id = this._makeId("fuseAll", ...partIds.sort());
    await this.createIfAbsent(id, context, async () => {
      const shapes = await Promise.all(
        partIds.map((partId) => this.get(partId, context)),
      );
      let result = undefined;
      try {
        // Fusing a wire is a no-op.
        const fusable = shapes.filter(
          (shape) => !(shape instanceof replicad.Wire),
        );
        if (fusable.length > 1 && this.areAll3DShapes(fusable)) {
          // No glue option: the parts of an assembly can overlap (Make
          // Disjoint off), and glue then gives a solid with the wrong volume.
          result = this.as3dShapeOrThrow(
            runBooleanMany("fuse", fusable[0], fusable.slice(1)),
          );
          return result;
        }
        for (const shape of fusable) {
          //@ts-expect-error both drawings
          result = result ? result.fuse(shape) : shape;
        }
        if (!result) {
          throw new Error("assembly was all wires. Cannot be fused");
        }
        return result;
      } finally {
        // The parts were loaded for this fuse alone
        for (const shape of shapes) {
          if (shape !== result) releaseShape(shape);
        }
      }
    });
    return id;
  }

  /**
   * Fuse any number of geometries together in one boolean.
   */
  async fuseMany(inputIds: string[], context: RequestContext): Promise<string> {
    const ids = [
      ...new Set(inputIds.filter((id) => id !== this.EMPTY_SHAPE_SENTINEL)),
    ].sort();
    if (ids.length === 0) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    if (ids.length === 1) {
      return ids[0];
    }
    if (ids.length === 2) {
      return this.fuse(ids[0], ids[1], context);
    }
    const resultId = this._makeId("fuseMany", ...ids);
    const boolResult = await this.maybeOp(resultId, ids, context, (geoms) =>
      this.areAll3DShapes(geoms)
        ? (runBooleanMany("fuse", geoms[0], geoms.slice(1)) as replicad.Shape3D)
        : (geoms as replicad.Drawing[]).reduce((fused, geom) =>
            fused.fuse(geom),
          ),
    );
    if (boolResult.outcome == BooleanOutcome.NewShape) {
      for (const id of ids) {
        this.booleanOpCache.recordOcclusion(id, resultId, context.project);
      }
    }
    return boolResult.resultId;
  }

  /**
   * The two drawings an SVG Export makes of these parts. `cut` has each drawing
   * as it is and each 3D part as seen from below, as closed outlines, with the
   * parts that overlap fused into one outline and the rest left as they are.
   * `marks` has the flat shapes that lie on those, and may be empty (see
   * exportOutline.ts). The parts are drawings and 3D parts, not wires or
   * points.
   */
  async svgOutline(
    partIds: string[],
    context: RequestContext,
  ): Promise<{ cut: string; marks: string }> {
    const ids = [
      ...new Set(partIds.filter((id) => id !== this.EMPTY_SHAPE_SENTINEL)),
    ];
    if (ids.length === 0) {
      throw new Error("There is nothing to draw: SVG export needs a shape");
    }
    // Both come from the same work, done once and only if one isn't cached
    let sorted: ReturnType<GeometryProvider["sortOutlines"]> | undefined;
    const sort = () => (sorted ??= this.sortOutlines(ids, context));
    const cut = this._makeId("svgCut", ...ids);
    await this.createIfAbsent(cut, context, async () => (await sort()).cut);
    const marks = this._makeId("svgMarks", ...ids);
    await this.createIfAbsent(marks, context, async () => (await sort()).marks);
    return { cut, marks };
  }

  private async sortOutlines(
    ids: string[],
    context: RequestContext,
  ): Promise<{ cut: replicad.Drawing; marks: replicad.Drawing }> {
    // Each part's outline. The parts are loaded and outlined one at a time,
    // so that only one is in memory at once.
    const outlines = new Map<string, replicad.Drawing>();
    const solids = new Set<string>();
    for await (const loaded of this.loadEach(ids, context)) {
      for (const [partId, entry] of loaded) {
        // One the batch made is only in the batch's cache, which get reads
        const shape = entry ? entry.shape : await this.get(partId, context);
        try {
          if (shape instanceof replicad.Drawing) {
            outlines.set(partId, shape);
          } else if (replicad.isShape3D(shape)) {
            outlines.set(partId, footprint(shape));
            solids.add(partId);
          } else {
            throw new Error("SVG export can only draw sketches and solids");
          }
        } finally {
          if (!(shape instanceof replicad.Drawing)) releaseShape(shape);
        }
        heartbeat(`outlining part ${outlines.size} of ${ids.length}`);
      }
    }
    // References are files, not shapes, and have no outline
    const drawn = ids.filter((partId) => outlines.has(partId));
    const drawings = drawn.map((partId) => outlines.get(partId)!);
    const pieces: replicad.Drawing[] = [];
    const marks: ReturnType<typeof cutAndMarks>["marks"] = [];
    for (const group of overlappingGroups(drawings)) {
      if (group.length === 1) {
        pieces.push(drawings[group[0]]);
        continue;
      }
      const solidIds = group.map((i) => drawn[i]).filter((i) => solids.has(i));
      const sketches = group.filter((i) => !solids.has(drawn[i]));
      const sorted = cutAndMarks(
        sketches.map((i) => drawings[i]),
        solidIds.length > 1
          ? await this.fusedSolidsOutline(solidIds, context)
          : outlines.get(solidIds[0]),
      );
      pieces.push(sorted.cut);
      marks.push(...sorted.marks);
    }
    const cut = combineDrawings(pieces);
    if (shapesOf(cut).length === 0) {
      throw new Error("There is nothing to draw: the shapes have no outline");
    }
    // Not combineDrawings: a drawing of nothing at all can't be stored
    return { cut, marks: new replicad.Drawing(new replicad.Blueprints(marks)) };
  }

  /** One outline of 3D parts that overlap: fused, then seen from below. */
  private async fusedSolidsOutline(
    ids: string[],
    context: RequestContext,
  ): Promise<replicad.Drawing> {
    const fused = (await this.get(
      await this.fuseMany(ids, context),
      context,
    )) as replicad.Shape3D;
    try {
      return outlineProjection(
        replicad.drawProjection(fused, "bottom").visible,
        fused,
      );
    } finally {
      releaseShape(fused);
    }
  }

  /**
   * The cutters that `cutMany` would pass to its boolean: no duplicates,
   * empty shapes, or cutters already known not to touch `toCut`. Sorted, so
   * the same set always makes the same id.
   */
  cuttersToApply(
    toCut: string,
    cutters: string[],
    context: RequestContext,
  ): string[] {
    return [...new Set(cutters)]
      .filter(
        (cutter) =>
          cutter !== this.EMPTY_SHAPE_SENTINEL &&
          !this.booleanOpCache.isDisjoint(toCut, cutter, context.project),
      )
      .sort();
  }

  /** The id `cutMany` stores its result under. */
  cutManyId(toCut: string, cutters: string[]): string {
    return this._makeId("cutMany", toCut, ...cutters);
  }

  /**
   * Cut a geometry by every cutter in one boolean. The cutters may overlap
   * each other.
   */
  async cutMany(
    toCut: string,
    cutters: string[],
    context: RequestContext,
  ): Promise<string> {
    if (toCut === this.EMPTY_SHAPE_SENTINEL) {
      return toCut;
    }
    const tools = this.cuttersToApply(toCut, cutters, context);
    if (tools.length === 0) {
      return toCut;
    }
    if (tools.length === 1) {
      return this.cut(toCut, tools[0], context);
    }
    if (
      tools.some((tool) =>
        this.booleanOpCache.isOccluded(toCut, tool, context.project),
      )
    ) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    const resultId = this.cutManyId(toCut, tools);
    const boolResult = await this.maybeOp(
      resultId,
      [toCut, ...tools],
      context,
      (geoms) => {
        // If this hangs, the watchdog records the whole list as a bad cut
        // and the retry cuts one cutter at a time to find the pair at fault.
        reportBooleanInflight(toCut, resultId, true);
        let result: replicad.Shape3D | replicad.Drawing;
        if (this.areAll3DShapes(geoms)) {
          result = runBooleanMany(
            "cut",
            geoms[0],
            geoms.slice(1),
          ) as replicad.Shape3D;
        } else {
          let cut = geoms[0] as replicad.Drawing;
          for (const tool of geoms.slice(1) as replicad.Drawing[]) {
            //@ts-expect-error - no other way to check if shape is nonexistent
            if (!cut.innerShape) break;
            cut = cut.cut(tool);
          }
          result = cut;
        }
        reportBooleanInflight(toCut, resultId, false);
        return result;
      },
      // A cutter can never be the result.
      (index) => index === 0,
    );
    if (boolResult.outcome == BooleanOutcome.InputShape) {
      for (const tool of tools) {
        this.booleanOpCache.recordDisjoint(toCut, tool, context.project);
      }
    }
    if (boolResult.outcome == BooleanOutcome.NewShape) {
      for (const tool of tools) {
        this.booleanOpCache.recordDisjoint(resultId, tool, context.project);
      }
      this.booleanOpCache.recordOcclusion(resultId, toCut, context.project);
    }
    return boolResult.resultId;
  }

  async cut(
    toCut: string,
    cutter: string,
    context: RequestContext,
  ): Promise<string> {
    if (
      toCut === this.EMPTY_SHAPE_SENTINEL ||
      cutter === this.EMPTY_SHAPE_SENTINEL
    ) {
      return toCut;
    }
    const resultId = this._makeId("cut", toCut, cutter);

    // Fast no op checks
    if (this.booleanOpCache.isDisjoint(toCut, cutter, context.project)) {
      this.cacheHit("disjoint" + resultId);
      return toCut;
    }
    if (this.booleanOpCache.isOccluded(toCut, cutter, context.project)) {
      this.cacheHit("occluded" + resultId);
      return this.EMPTY_SHAPE_SENTINEL;
    }

    const boolResult = await this.maybeOp(
      resultId,
      [toCut, cutter],
      context,
      (args) => {
        // Tells the main thread which cut is running, so a cut that hangs
        // the worker can be recorded and skipped on the retry.
        reportBooleanInflight(toCut, cutter, true);
        //@ts-expect-error type checking happens in maybeop
        const result = args[0].cut(args[1]);
        reportBooleanInflight(toCut, cutter, false);
        return result;
      },
      // The cutter can never be the result, so a volume match against it is a
      // coincidence and the cut must still be stored.
      (index) => index === 0,
    );

    if (boolResult.outcome == BooleanOutcome.EmptyShape) {
      this.booleanOpCache.recordOcclusion(toCut, cutter, context.project);
    }
    if (boolResult.outcome == BooleanOutcome.InputShape) {
      this.booleanOpCache.recordDisjoint(toCut, cutter, context.project);
    }
    if (boolResult.outcome == BooleanOutcome.NewShape) {
      this.booleanOpCache.recordDisjoint(resultId, cutter, context.project);
      this.booleanOpCache.recordOcclusion(resultId, toCut, context.project);
    }
    return boolResult.resultId;
  }

  /**
   * Start a batch operation. Batch operations are appropriate to use
   * when you expect to perform a lot of geometric operations but don't
   * want to persist the intermediate results. Eg: for assemblies.
   *
   * This method may return an AbundanceObject if the result of this batch
   * operation already exists in the cache. For this reason it is important
   * that the id param be chose carefully.
   *
   * Otherwise this method returns a new RequestContext which should
   * be passed to any operation which is part of this batch. Complete the
   * batch operation by calling endBatchOperation() with the result.
   *
   * Optional: pass persistIntermediates=true to keep all intermediate
   * results in the cache after the batch is ended.
   */
  async startBatchOperation(
    context: RequestContext,
    id: string,
    persistIntermediates: boolean = false,
  ): Promise<AbundanceObject | RequestContext> {
    const batchId = "batch-" + id;

    const preparedResult = await this.getAssembly(batchId, context);
    if (preparedResult) {
      return preparedResult;
    }

    // If an identical batch is already running, wait for it to finish and
    // reuse its cached result rather than racing it. Many identical
    // sub-assemblies (e.g. repeated bolts) hash to the same batch id and are
    // dispatched concurrently; without this the second caller would throw
    // "already exists".
    let existing = this.inFlightBatches.get(batchId);
    while (existing) {
      // Prevent self-deadlock if a batch tries to start itself again before settling.
      if (context.operationId === batchId) {
        throw new Error(
          "Batch operation with id " + batchId + " is already in flight",
        );
      }
      await existing.promise;
      const afterWait = await this.getAssembly(batchId, context);
      if (afterWait) {
        return afterWait;
      }
      // The in-flight batch failed and cached nothing. When several callers
      // were waiting on it, the first to get here starts it again; the rest
      // wait for that run too instead of racing it into "already exists".
      // Otherwise fall through and run the batch ourselves.
      existing = this.inFlightBatches.get(batchId);
    }

    if (this.warmCache.has(batchId)) {
      throw new Error("Batch operation with id " + batchId + " already exists");
    }
    this.warmCache.set(batchId, new Map());
    let resolveInFlight!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolveInFlight = resolve;
    });
    this.inFlightBatches.set(batchId, { promise, resolve: resolveInFlight });
    return {
      ...context,
      operationId: batchId,
      persistIntermediates: persistIntermediates,
    };
  }

  /**
   * Explicitly free every replicad/OC handle stored in a warm-cache bucket.
   * Without this, handles are freed lazily by the JS GC finalizer — but the GC
   * fires on JS heap pressure, not WASM heap pressure, so OC memory can grow
   * unboundedly between collections. Calling .delete() here synchronously
   * releases the WASM-side allocation before the JS wrapper becomes unreachable.
   *
   * Cloned copies handed out by get() are owned by the callers; we only
   * delete the canonical copy stored here. (Sketches have no delete() and
   * are left to the garbage collector.)
   */
  private deleteWarmCacheEntries(operationId: string): void {
    const bucket = this.warmCache.get(operationId);
    if (!bucket) return;
    for (const geom of bucket.values()) {
      releaseShape(geom);
    }
  }

  /**
   * Resolve and remove the in-flight tracking entry for a batch so any
   * concurrent waiters can proceed (and pick up the cached result if the
   * batch succeeded).
   */
  private settleInFlightBatch(batchId: string): void {
    const inFlight = this.inFlightBatches.get(batchId);
    if (inFlight) {
      this.inFlightBatches.delete(batchId);
      inFlight.resolve();
    }
  }

  async endBatchOperation(
    context: RequestContext,
    result: AbundanceObject,
  ): Promise<void> {
    if (!context.operationId) {
      throw new Error("provided context is not a batch operation " + context);
    }
    this.batchMetrics = [0, 0];
    try {
      if (!context.persistIntermediates) {
        // For all intermediate shapes which are part of the result assembly,
        // promote them to the serialized cache.
        for (const leaf of flattenAssembly(result)) {
          if (leaf.geometry === this.EMPTY_SHAPE_SENTINEL) {
            continue; // Empty shapes don't exist in the cache
          }
          // A moved or rotated part isn't stored itself; its base shape (or
          // a reference's file) is.
          const id = storedKey(leaf.geometry);
          // Shapes the batch read from the serialized cache are already
          // there. Saving them again could only replace them with a copy the
          // batch changed.
          if (await shapeExists(context.project, id)) {
            continue;
          }
          const geom = this.keptInWarmCache(id, context);
          if (!geom) {
            throw new Error(
              "Batch operation references unknown geometry: " + id,
            );
          }
          await putShape(context.project, id, geom.serialize());
        }
      }
      await this.cacheAssemblyStructure(context.operationId, result, context);
    } finally {
      // Always clear the warm-cache entry so retries cannot get stuck behind
      // stale "already exists" state after a failed end-batch path.
      this.deleteWarmCacheEntries(context.operationId);
      this.warmCache.delete(context.operationId);
      this.settleInFlightBatch(context.operationId);
    }
  }

  /**
   * Clean up a batch operation without caching its result.
   * Used when code atoms return primitive values (numbers, strings, etc.)
   * instead of geometry - we just discard the warm cache without persisting anything.
   */
  cleanupBatchWithoutCaching(context: RequestContext): void {
    if (!context.operationId) {
      throw new Error("provided context is not a batch operation " + context);
    }
    this.batchMetrics = [0, 0];
    this.deleteWarmCacheEntries(context.operationId);
    this.warmCache.delete(context.operationId);
    this.settleInFlightBatch(context.operationId);
  }

  async shrinkWrapSketches(
    compositeSketchId: string,
    points: number,
    context: RequestContext,
  ) {
    const shrinkWrapId = this._makeId("shrinkWrap", compositeSketchId, points);
    await this.createIfAbsent(shrinkWrapId, context, async () => {
      const geometry = await this.get(compositeSketchId, context);
      return shrinkWrap(geometry, points);
    });
    return shrinkWrapId;
  }

  async _getAsPoint(
    id: string,
    context: RequestContext,
  ): Promise<replicad.Vertex> {
    const geom = await this.get(id, context);
    if (geom instanceof replicad.Vertex) {
      return geom;
    } else {
      throw new Error("Expected a Point3D but got " + typeof geom);
    }
  }

  async loftSketches(
    sketchIds: string[],
    planes: SimplePlane[],
    startPoint: string | undefined,
    endPoint: string | undefined,
    smooth: boolean,
    context: RequestContext,
  ): Promise<string> {
    if (sketchIds.length != planes.length) {
      throw new Error("Number of sketches and planes must match");
    }
    const loftId = this._makeId(
      "loft",
      ...sketchIds,
      ...planes,
      startPoint,
      endPoint,
      smooth ? "smooth" : "ruled",
    );
    await this.createIfAbsent(loftId, context, async () => {
      const sketches = [];
      for (let i = 0; i < sketchIds.length; i++) {
        if (sketchIds[i] === this.EMPTY_SHAPE_SENTINEL) {
          continue;
        }
        const partObj = (await this.get(
          sketchIds[i],
          context,
        )) as replicad.Drawing;
        const sketchedpart = partObj.sketchOnPlane(asReplicadPlane(planes[i]));
        if (!("sketches" in sketchedpart)) {
          sketches.push(sketchedpart);
        } else {
          throw new Error(
            "Sketches to be lofted can't have interior geometries",
          );
        }
      }
      const config = {
        ruled: !smooth,
        startPoint: startPoint
          ? (await this._getAsPoint(startPoint, context)).asTuple()
          : undefined,
        endPoint: endPoint
          ? (await this._getAsPoint(endPoint, context)).asTuple()
          : undefined,
      };
      return sketches[0].loftWith(sketches.slice(1), config);
    });
    return loftId;
  }

  async loftWires(
    wireIds: string[],
    startPoint: string | undefined,
    endPoint: string | undefined,
    smooth: boolean,
    context: RequestContext,
  ): Promise<string> {
    const loftId = this._makeId(
      "loftWire",
      ...wireIds,
      startPoint,
      endPoint,
      smooth ? "smooth" : "ruled",
    );
    await this.createIfAbsent(loftId, context, async () => {
      const wires = [];
      for (let i = 0; i < wireIds.length; i++) {
        const partObj = (await this.get(wireIds[i], context)) as replicad.Wire;
        if (!partObj.isClosed) {
          throw new Error("Only closed wires may be lofted");
        }
        wires.push(partObj);
      }
      const config = {
        ruled: !smooth,
        startPoint: startPoint
          ? (await this._getAsPoint(startPoint, context)).asTuple()
          : undefined,
        endPoint: endPoint
          ? (await this._getAsPoint(endPoint, context)).asTuple()
          : undefined,
      };
      const result = replicad.loft(wires, config);
      return result;
    });
    return loftId;
  }

  /**
   * Adds the given geometry to the cache and returns the ID for it.
   * Note this method should be avoided because it guarantees there will never
   * be re-use of this cached geometry.
   *
   * @param {*} geometry - geometry to be added to cache.
   * @returns key for this geometry.
   */
  async addSingularToCache(
    geometry: ReplicadObject,
    context: RequestContext,
    operationName: string,
    operationArgs: any[],
  ) {
    if (
      replicad.isShape3D(geometry) &&
      replicad.measureVolume(geometry) === 0
    ) {
      return this.EMPTY_SHAPE_SENTINEL;
    }
    const id: string = this._makeId(operationName, ...operationArgs);
    await this.createIfAbsent(
      id,
      context,
      () => Promise.resolve(geometry),
      // Outside a batch the shape stays the caller's
      true,
    );
    return id;
  }

  /**
   * Store an AbundanceObject structure in the cache. The geometries referenced
   * in this structure must already be present in the cache.
   */
  async cacheAssemblyStructure(
    id: string,
    assembly: AbundanceObject,
    context: RequestContext,
  ): Promise<void> {
    return await putShape(context.project, id, JSON.stringify(assembly), true);
  }

  /**
   * The shapes among `ids` that aren't stored, each by the id it is stored
   * under: a moved or rotated shape by the shape it was moved from.
   * References, whose files are stored apart, are left out.
   */
  async missingShapes(
    ids: string[],
    context: RequestContext,
  ): Promise<string[]> {
    const keys = new Set<string>();
    for (const id of ids) {
      if (
        typeof id === "string" &&
        id !== this.EMPTY_SHAPE_SENTINEL &&
        !isReferenceId(id)
      ) {
        keys.add(storedKey(id));
      }
    }
    return keys.size > 0 ? missingKeys(context.project, [...keys]) : [];
  }

  /**
   * A cached result stored with cacheAssemblyStructure, or undefined if
   * there is none or its shapes aren't all stored any more. Shapes can be
   * deleted without the results that name them, as when a sweep or an
   * eviction is cut short, and such a result is computed again rather than
   * handed out: everything using it would fail with "not found in cache".
   */
  async getAssembly(
    id: string,
    context: RequestContext,
  ): Promise<AbundanceObject | undefined> {
    this.updateLRU(context.project);
    const shape = await getShape(context.project, id);
    if (!shape || shape.type != "AbundanceObject") {
      return undefined;
    }
    const assembly = JSON.parse(shape.serialized) as AbundanceObject;
    const missing = await this.missingShapes(
      flattenAssembly(assembly).map((leaf) => leaf.geometry),
      context,
    );
    if (missing.length > 0) {
      console.warn(
        `[cache] ${id} names ${missing.length} shape(s) no longer stored, such as ${missing[0]}: computing it again`,
      );
      return undefined;
    }
    return assembly;
  }

  _makeId(type: string, ...args: any[]) {
    args = args.map((arg) => {
      return typeof arg === "string" ? arg : JSON.stringify(arg);
    });
    const key = [type, ...args].flat(Infinity).join("-");
    // Boolean recipes nest their inputs' full ids (e.g. a cut result becomes the
    // input to the next cut), so ids can grow without bound — multi-kilobyte
    // `cut-cut-cut-...` strings whose building and Map/IndexedDB keying cost
    // dominates large assemblies. Collapse over-long ids to a fixed-length,
    // deterministic, collision-resistant digest. The `#` delimiter can never
    // appear in a plain id (which always has `-` immediately after `type`), so a
    // collapsed id can never collide with a non-collapsed one, and identical
    // recipes always collapse identically — preserving cache correctness.
    if (key.length > GeometryProvider.MAX_ID_LENGTH) {
      return type + "-#" + hashStringWide(key);
    }
    return key;
  }
}

export { GeometryProvider, ReplicadObject, RequestContext };
