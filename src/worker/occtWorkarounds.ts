import * as replicad from "replicad";

/**
 * Booleans skip replicad's face merge (SimplifyResult) unless asked for it.
 *
 * replicad merges faces that share a surface after every fuse, cut and
 * intersect. Under OpenCascade 8 that merge can leave an invalid solid, for
 * example when three equal tubes are fused at right angles, and fillets on the
 * result fail or grow spikes that assemblies then cut into neighbouring parts
 * (https://github.com/BarbourSmith/Abundance/issues/1934). The merge could
 * also edit an input's faces in place, which corrupted cached shapes (#1956).
 *
 * Without the merge, parts made by booleans keep seam edges where their
 * inputs met. Code atoms can still ask for it with `{ simplify: true }` or
 * call `simplify()`; both merge a copy of the shape, never the shape itself.
 * Some fillets and chamfers fail across those seams (a vertical-edge fillet
 * where a tab was fused onto a ring) while others only work without the merge
 * (the tubes in #1934), so a fillet or chamfer that fails or comes out invalid
 * is tried again on a merged copy of its shape.
 *
 * The booleans are built here rather than by replicad so that the merge can
 * be left out, and so that nothing of a boolean outlives it: the builder is
 * deleted as soon as its result is read, and so is the handle the result
 * came in (see installDroppedHandleCleanup). A builder holds the whole
 * intersection of its inputs, a few hundred KB even for simple shapes. Left
 * behind, they ran the worker out of its 4 GB of memory in one build of a
 * large project, which then failed with "index out of bounds" (Firefox) or
 * "memory access out of bounds" (Chrome).
 */

type BooleanOptions = {
  optimisation?: "none" | "commonFace" | "sameFace";
  simplify?: boolean;
};

const BOOLEAN_BUILDERS = {
  fuse: "BRepAlgoAPI_Fuse",
  cut: "BRepAlgoAPI_Cut",
  intersect: "BRepAlgoAPI_Common",
};

let installed = false;

// One analyzer is kept and re-initialised for each check.
let analyzer: any;
let emptyShape: any;

/**
 * Whether OpenCascade considers the shape valid. Used by the geometry checks
 * in the editor and the agent.
 */
export function checkShapeValid(shape: replicad.AnyShape): boolean {
  const oc = replicad.getOC() as any;
  if (!analyzer) {
    analyzer = new oc.BRepCheck_Analyzer(shape.wrapped, true, false, false);
    emptyShape = new oc.TopoDS_Compound();
    const builder = new oc.TopoDS_Builder();
    builder.MakeCompound(emptyShape);
    builder.delete();
  } else {
    analyzer.Init(shape.wrapped, true);
  }
  try {
    return analyzer.IsValid();
  } finally {
    // Don't keep the checked shape alive
    analyzer.Init(emptyShape, false);
  }
}

/**
 * Deletes an OpenCascade handle, which frees the C++ object it owns. For a
 * shape that is the handle's hold on the geometry: a shape's geometry, and
 * any triangulation made for it, are freed once every handle to the shape is
 * gone. Calls such as `Moved()`, `explorer.Current()` and `builder.Shape()`
 * each return a handle of their own.
 *
 * Does nothing for a handle that is missing or already deleted.
 */
export function releaseHandle(handle: any): void {
  if (!handle) return;
  try {
    handle.delete?.();
  } catch {
    // Already deleted
  }
}

/**
 * Deletes a replicad shape, or anything else with a delete(), unless it is
 * already deleted. Sketches (replicad's Drawing) have no delete() and are
 * left to the garbage collector.
 */
export function releaseShape(shape: unknown): void {
  releaseHandle(shape);
}

/**
 * Makes an explorer let go of the shape it was started on. `Clear()` doesn't:
 * it ends the exploration but keeps the shape, and with it every face and
 * edge, until the explorer is started on another shape or deleted.
 */
export function resetExplorer(explorer: any): void {
  const oc = replicad.getOC() as any;
  const none = new oc.TopoDS_Shape();
  try {
    const { TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;
    explorer.Init(none, TopAbs_SHAPE, TopAbs_SHAPE);
  } finally {
    none.delete();
  }
}

/**
 * Runs a boolean the way replicad does, without its face merge, then frees its
 * builder.
 */
function runBoolean(
  builderName: string,
  shape: replicad.Shape3D,
  other: replicad.Shape3D,
  { optimisation = "none" }: BooleanOptions,
): replicad.AnyShape {
  const oc = replicad.getOC() as any;
  const builder = new oc[builderName](shape.wrapped, other.wrapped);
  try {
    if (optimisation === "commonFace") {
      builder.SetGlue(oc.BOPAlgo_GlueEnum.BOPAlgo_GlueShift);
    }
    if (optimisation === "sameFace") {
      builder.SetGlue(oc.BOPAlgo_GlueEnum.BOPAlgo_GlueFull);
    }
    builder.Build();
    return castAndRelease(builder.Shape());
  } finally {
    builder.delete();
  }
}

/**
 * Wraps a shape handle as replicad's cast() does, then deletes the handle:
 * cast() wraps a copy of the handle it is given.
 */
function castAndRelease(handle: any): replicad.AnyShape {
  try {
    return replicad.cast(handle);
  } finally {
    releaseHandle(handle);
  }
}

/**
 * Fuses or cuts a list of shapes in one OpenCascade call: the union of every
 * shape for a fuse, or `shape` less every tool for a cut. The tools may
 * overlap each other. OpenCascade intersects all the shapes together once,
 * where a chain of two-shape booleans intersects the growing result again at
 * every step, so this is several times faster for long lists. Faces aren't
 * merged, as in `runBoolean`.
 */
export function runBooleanMany(
  kind: "fuse" | "cut",
  shape: replicad.Shape3D,
  tools: replicad.Shape3D[],
): replicad.AnyShape {
  const oc = replicad.getOC() as any;
  const builder = new oc[BOOLEAN_BUILDERS[kind]]();
  const argumentList = new oc.NCollection_List_TopoDS_Shape();
  const toolList = new oc.NCollection_List_TopoDS_Shape();
  try {
    // Append returns a handle to the shape as the list holds it
    releaseHandle(argumentList.Append(shape.wrapped));
    for (const tool of tools) {
      releaseHandle(toolList.Append(tool.wrapped));
    }
    builder.SetArguments(argumentList);
    builder.SetTools(toolList);
    builder.Build();
    return castAndRelease(builder.Shape());
  } finally {
    builder.delete();
    argumentList.delete();
    toolList.delete();
  }
}

/**
 * A copy of the shape with faces that share a surface merged, as replicad's
 * booleans did. The shape is copied first because the merge edits faces in
 * place, even in its safe-input mode, and the faces may belong to a cached
 * shape.
 */
function mergedCopy(shape: replicad.Shape3D): replicad.AnyShape {
  const oc = replicad.getOC() as any;
  const identity = new oc.gp_Trsf();
  const copier = new oc.BRepBuilderAPI_Transform(
    shape.wrapped,
    identity,
    true,
    false,
  );
  const copy = copier.Shape();
  const unify = new oc.ShapeUpgrade_UnifySameDomain(copy, true, true, false);
  try {
    unify.SetAngularTolerance(0.001);
    unify.Build();
    return castAndRelease(unify.Shape());
  } finally {
    unify.delete();
    copy.delete();
    copier.delete();
    identity.delete();
  }
}

/**
 * Runs a fillet or chamfer, and if it throws or its result is invalid, runs it
 * again on a merged copy of the shape. The first result or error stands when
 * the retry doesn't do better.
 */
function withMergedRetry(
  shape: replicad.Shape3D,
  radiusConfig: any,
  run: (target: replicad.Shape3D, config: any) => replicad.Shape3D,
): replicad.Shape3D {
  // A finder passed as the config is deleted after use unless it's kept, and
  // the retry needs it.
  const finder =
    radiusConfig && typeof radiusConfig === "object" && !radiusConfig.keep
      ? radiusConfig.filter
      : undefined;
  const config = finder ? { ...radiusConfig, keep: true } : radiusConfig;
  try {
    let result: replicad.Shape3D | undefined;
    let error: unknown;
    try {
      result = run(shape, config);
      if (checkShapeValid(result)) return result;
    } catch (e) {
      // A crashed WASM module can't be retried
      if (e instanceof WebAssembly.RuntimeError) throw e;
      error = e;
    }

    let merged: replicad.AnyShape | undefined;
    try {
      merged = mergedCopy(shape);
      if (replicad.isShape3D(merged)) {
        const retried = run(merged, config);
        if (checkShapeValid(retried)) {
          result?.delete();
          return retried;
        }
        retried.delete();
      }
    } catch (e) {
      if (e instanceof WebAssembly.RuntimeError) throw e;
    } finally {
      merged?.delete();
    }

    if (result) return result;
    throw error;
  } finally {
    finder?.delete();
  }
}

/** The OpenCascade module whose dropped shape handles are being cleaned up. */
let cleanedUpModule: unknown;

/**
 * Has the garbage collector destroy shape handles that are dropped without
 * delete().
 *
 * Every call that returns a shape (`builder.Shape()`, `explorer.Current()`,
 * `TopoDS.Face(x)`, ...) makes a JS handle that owns a C++ shape object, and
 * that object keeps the shape's geometry alive. The bindings only free it on
 * `delete()`: a handle that is simply dropped stays for the life of the
 * worker, and so does all the geometry it refers to. replicad drops one in
 * every `cast()`, which wraps a copy of the handle it is given and forgets
 * the original: that is the result of every extrude, fillet, loft, boolean
 * and loaded shape. It drops another for each face or edge that `iterTopo`
 * visits, which is behind `shape.faces`, `shape.edges` and fillets. On a
 * first load of a 1,650-part assembly, dropped handles kept about 440 MB.
 *
 * All of those handles pass through the conversions between shape kinds
 * (`TopoDS.Face(x)` and its siblings) or come from `explorer.Current()`.
 * Those calls are wrapped here to register the handles they are given and
 * the ones they return, so that a handle the collector finds unreachable is
 * deleted, as the bindings already do for OpenCascade's reference-counted
 * objects. A handle that was deleted by its owner in the meantime is left
 * alone. Code that makes handles of its own should still delete them: the
 * collector doesn't see WebAssembly memory fill up, so it may take its time.
 *
 * The bindings keep a handle's pointer and reference count in a record that
 * is the handle's one own property. A second handle object made around the
 * same record stands in for the dropped one: deleting it frees the C++
 * object exactly as deleting the original would have. That arrangement is
 * checked first, and nothing is wrapped if it doesn't hold.
 */
function installDroppedHandleCleanup(): void {
  let oc: any;
  try {
    oc = replicad.getOC();
  } catch {
    // OpenCascade isn't loaded yet
    return;
  }
  if (cleanedUpModule === oc) return;
  cleanedUpModule = oc;

  // Not the counting registry replicadInstrument.ts puts in its place, which
  // is there to count replicad's own wrappers
  const Registry =
    (globalThis as any).FinalizationRegistry?.native ??
    (globalThis as any).FinalizationRegistry;
  if (!Registry || !oc?.TopoDS_Shape) return;

  let recordKey: string | undefined;
  const standIn = (handle: any) =>
    Object.create(Object.getPrototypeOf(handle), {
      [recordKey as string]: {
        value: handle[recordKey as string],
        writable: true,
      },
    });
  try {
    const probe = new oc.TopoDS_Shape();
    const own = Object.getOwnPropertyNames(probe);
    if (own.length === 1 && typeof probe[own[0]] === "object") {
      recordKey = own[0];
      standIn(probe).delete();
      if (!probe.isDeleted()) recordKey = undefined;
    }
    if (!probe.isDeleted()) probe.delete();
  } catch {
    recordKey = undefined;
  }
  if (!recordKey) {
    console.warn(
      "[occt] Shape handles have an unexpected layout: handles that are dropped without delete() will not be freed.",
    );
    return;
  }

  const registered = new WeakSet<object>();
  const registry = new Registry((handle: any) => {
    try {
      if (!handle.isDeleted()) handle.delete();
    } catch {
      // Deleted by its owner in the meantime
    }
  });
  const register = (handle: any) => {
    if (
      handle !== null &&
      typeof handle === "object" &&
      !registered.has(handle) &&
      Object.prototype.hasOwnProperty.call(handle, recordKey as string)
    ) {
      registered.add(handle);
      registry.register(handle, standIn(handle));
    }
    return handle;
  };

  const wrap = (owner: any, name: string, registerArgument: boolean) => {
    const original = owner?.[name];
    if (typeof original !== "function") return;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      if (registerArgument) register(args[0]);
      return register(original.apply(this, args));
    };
    // What the bindings keep on the function itself (its overloads)
    Object.assign(wrapped, original);
    owner[name] = wrapped;
  };
  for (const kind of [
    "Vertex",
    "Edge",
    "Wire",
    "Face",
    "Shell",
    "Solid",
    "Compound",
  ]) {
    wrap(oc.TopoDS, kind, true);
  }
  wrap(oc.ReplicadShapeCaster, "CompSolid", true);
  wrap(oc.TopExp_Explorer?.prototype, "Current", false);
}

/**
 * Patches replicad's 3D shapes so fuse, cut and intersect default to
 * `simplify: false` and free their builders, and fillet and chamfer retry on
 * a merged copy. Covers Abundance's own atoms and Code atoms, which call these
 * methods directly. Also has shape handles that replicad drops freed (see
 * installDroppedHandleCleanup). Safe to call more than once.
 */
export function installOcctWorkarounds(): void {
  installDroppedHandleCleanup();
  if (installed) return;
  installed = true;
  const proto = replicad._3DShape.prototype as any;

  for (const [method, builderName] of Object.entries(BOOLEAN_BUILDERS)) {
    proto[method] = function (
      this: replicad.Shape3D,
      other: replicad.Shape3D,
      options: BooleanOptions = {},
    ) {
      // replicad's intersect has no glue option
      if (method === "intersect") {
        options = { simplify: options.simplify };
      }
      let result = runBoolean(builderName, this, other, options);
      if (options.simplify && replicad.isShape3D(result)) {
        const unmerged = result;
        result = mergedCopy(unmerged);
        unmerged.delete();
      }
      if (!replicad.isShape3D(result)) {
        result.delete();
        throw new Error(`Could not ${method} as a 3d shape`);
      }
      return result;
    };
  }

  // replicad's simplify() merges faces in place, so it could change a cached
  // shape the way the booleans' merge did.
  proto.simplify = function (this: replicad.Shape3D) {
    const merged = mergedCopy(this);
    if (merged.constructor !== this.constructor) {
      merged.delete();
      throw new Error("unexpected types mismatch");
    }
    return merged;
  };

  for (const method of ["fillet", "chamfer"]) {
    const original = proto[method];
    proto[method] = function (
      this: replicad.Shape3D,
      radiusConfig: any,
      filter?: unknown,
    ) {
      return withMergedRetry(this, radiusConfig, (target, config) =>
        original.call(target, config, filter),
      );
    };
  }
}
