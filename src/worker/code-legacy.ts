/**
 * Legacy (JavaScript / `interpreterVersion < 1`) Code atom executor.
 *
 * This file is the pre-TypeScript implementation of the Code atom worker
 * path. It exposes the classic wrapped* helpers (`Move`, `Chamfer`,
 * `CutAssembly`, ...) and the `userLib` abstraction to user code. New
 * (TypeScript) Code atoms do NOT go through this file — they are routed via
 * `code.ts` which implements a cleaner surface. Keep this file focused on
 * backwards compatibility; do not add new features here.
 */
import { chamfer, fillet, move, rotate, scale } from "./actions";
import { ReplicadObject } from "./geometryProvider";
import { assembly, cutAssembly, intersect } from "./interaction";
import * as util from "./util";
import { createProgressReporter } from "./progress";
import { AbundanceObject } from "./util";
import * as replicad from "replicad";
import { RequestContext } from "./geometryProvider";

/**
 * Helper function to check if a value means "no geometry": the NO_GEOMETRY
 * sentinel, or the "__GEOMETRY_INPUT__" placeholder that saved projects store
 * for geometry inputs. Uses object shape detection since we can't import the
 * actual NO_GEOMETRY object (it would create a circular dependency).
 */
function isNoGeometry(value: any): boolean {
  if (value === "__GEOMETRY_INPUT__") return true;
  return value && typeof value === "object" && value.__NO_GEOMETRY__ === true;
}

/**
 * The value user code sees for an input: null for "no geometry". Code that
 * checks for the "__GEOMETRY_INPUT__" placeholder by name was written when
 * unwired inputs arrived as that string, so it still gets the string.
 */
function inputValueForUserCode(value: any, code: string): any {
  if (value === "__GEOMETRY_INPUT__" && code.includes(value)) return value;
  return isNoGeometry(value) ? null : value;
}

/**
 * For backward compatibility reasons we allow users to call functions with
 * any of the UserGeometryObj types.
 */
type UserGeometryObj = string | RealizedAssembly | ReplicadObject;

/**
 * Provide a non-cached version of assemblies for user code execution.
 * This ensures that user code doesn't have to deal with cacheIDs
 * and can easily use replicad functions directly.
 *
 * Legacy code sees geometry types as they were when it was written: in a
 * `dimension` field, named "2D", "3D", "Wire", "Point3D" or "Face". Values
 * are converted to and from `geometryType` ("replicad.Drawing", ...) where
 * they enter and leave user code: realizeAssembly on the way in,
 * addAssemblyPartsToCache on the way out.
 */
export type RealizedAssembly = RealizedLeaf | RealizedBranch;

type LegacyDimension = "2D" | "3D" | "Wire" | "Point3D" | "Face";

export type RealizedBranch = {
  geometry: RealizedAssembly[];
  plane: replicad.Plane;
  dimension: LegacyDimension;
  color: string;
  tags: string[];
  bom: string[];
};

export type RealizedLeaf = {
  geometry: ReplicadObject[]; // For backwards compatibility this is an array. But it always contains a single item.
  plane: replicad.Plane;
  dimension: LegacyDimension;
  color: string;
  tags: string[];
  bom: string[];
};

/** A node's type under its legacy name, from either field. */
function legacyDimensionOf(node: any): LegacyDimension | undefined {
  return util.legacyGeometryTypeName(
    util.normalizeGeometryType(node),
  ) as LegacyDimension | undefined;
}

/**
 * A lint for Code atom code: rejects calls that Code atoms aren't meant to
 * make (network, storage, timers, eval and the like) so mistakes show up as a
 * clear error instead of odd behaviour.
 *
 * This is not a security check. It only matches plain text, so it is easy to
 * get around, and modules a TS-mode Code atom imports are never checked.
 * Opening a project runs its Code atoms' code in the CAD worker, so don't rely
 * on this to make untrusted code safe.
 * @param {string} code - The Code atom's source
 * @returns {boolean} True if no listed pattern was found; throws otherwise
 */
export function lintUserCode(code: string): boolean {
  const dangerousPatterns = [
    /eval\s*\(/,
    /import\s*\(/,
    /require\s*\(/,
    /process\s*\./,
    /global\s*\./,
    /window\s*\./,
    /document\s*\./,
    /XMLHttpRequest/,
    /fetch\s*\(/,
    /localStorage/,
    /sessionStorage/,
    /indexedDB/i,
    /WebSocket/,
    /Worker\s*\(/,
    /setTimeout\s*\(/,
    /setInterval\s*\(/,
    /__proto__/,
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(code)) {
      throw new Error(`Code atoms don't support this call: ${pattern.source}`);
    }
  }

  return true;
}

/**
 * A function which converts any input into Abundance style geometry. Input can be a library ID, an abundance object, or a single geometry object.
 * This is useful for allowing our functions to work within the Code atom or within the flow canvas.
 */
/**
 * Per-execution progress, keyed by the RequestContext each execution passes
 * down to its helpers, so the shared helpers below can report without every
 * signature taking a reporter. Counts are per kind of step.
 */
const progressByContext = new WeakMap<
  object,
  {
    report: ReturnType<typeof createProgressReporter>;
    counts: Map<string, number>;
  }
>();

function trackProgress(
  context: RequestContext,
  progress: {
    report: ReturnType<typeof createProgressReporter>;
    counts: Map<string, number>;
  },
) {
  progressByContext.set(context, progress);
}

/** Count one more `step` for this execution and report it (throttled). */
function tickProgress(context: RequestContext, step: string) {
  const progress = progressByContext.get(context);
  if (!progress) return;
  const n = (progress.counts.get(step) ?? 0) + 1;
  progress.counts.set(step, n);
  progress.report(`${step} ${n}`, false);
}

async function toGeometry(
  input: UserGeometryObj,
  name = "geometry",
  userLib: { [key: string]: RealizedAssembly },
  context: RequestContext,
): Promise<AbundanceObject> {
  if (input === undefined || input === null) {
    throw new Error(name + " value is undefined or null");
  }

  if (typeof input === "string" || typeof input === "number") {
    if (!userLib[input]) {
      throw new Error(`Library ID ${input} does not exist.`);
    }
    return addAssemblyPartsToCache(userLib[input], context, "code-transient");
  } else if ("geometry" in input) {
    return addAssemblyPartsToCache(
      input as RealizedAssembly,
      context,
      "code-transient",
    );
  }

  // @ts-ignore - using _wrapped to detect if this is a raw replicad object
  const raw_type = input?._wrapped?.$$?.ptrType?.name;
  if (raw_type && raw_type instanceof String && raw_type.startsWith("TopoDS")) {
    // If it's a raw geometry object, we wrap it in an abundance object
    return {
      geometryType: "replicad.Shape3D",
      plane: util.XYPlane,
      color: util.defaultColor,
      tags: [],
      bom: [],
      geometry: await util.geometryProvider!.addSingularToCache(
        input as ReplicadObject,
        context,
        "code-transient-",
        [context.nextId++],
      ),
    };
  } else {
    // If it's something else, we throw an error
    throw new Error(
      name + " value cannot be interpreted as geometry: " + input,
    );
  }
}

/**
 * Check if a value is a primitive type (number, string, boolean, null, undefined).
 */
function isPrimitive(value: any): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  );
}

/**
 * Executes the given JavaScript user code with the provided arguments list.
 * Can return geometry (AbundanceObject) or primitive values (number, string, boolean, null, undefined).
 */
async function executeCode(
  code: string,
  argumentsArray: { [key: string]: any },
  context: RequestContext,
  atomUniqueId?: string | number,
): Promise<AbundanceObject | number | string | boolean | null | undefined> {
  // Report progress for the otherwise-silent phases (loading inputs, passing
  // assemblies between helpers, saving output) so a big assembly isn't
  // mistaken for a stalled worker.
  const progress = {
    report: createProgressReporter(atomUniqueId),
    counts: new Map<string, number>(),
  };
  trackProgress(context, progress);
  let startedBatch = false;
  let finishedBatch = false;
  let batchContext: RequestContext | null = null;
  try {
    // Validate input parameters
    if (typeof code !== "string") {
      throw new Error("Code must be a string");
    }
    if (code.length > 50000) {
      throw new Error("Code too long (maximum 50,000 characters)");
    }

    // Make a copy of the necessary entries in the library where all geometries are de-cached.
    // This library copy will be in focus for the user. Has the side effect that direct assignments
    // to the library by the user code will not affect the main library.
    const userLib: { [key: string]: RealizedAssembly } = {};
    let i = 0;
    const argsSignature: string[] = [];
    for (const [key, value] of Object.entries(argumentsArray)) {
      // Convert NO_GEOMETRY sentinel back to null for user code
      const actualValue = inputValueForUserCode(value, code);

      if (util.isAbundanceObject(actualValue)) {
        const newKey = `userlib_${i++}`;
        const realized = await realizeAssembly(actualValue, context);
        userLib[newKey] = realized;
        argumentsArray[key] = newKey;
        // Not JSON.stringify: the key mustn't depend on property order.
        argsSignature.push(util.stableStringify(actualValue));
      } else {
        // Use original value for signature (NO_GEOMETRY object or primitive)
        argsSignature.push(String(value));
        // But replace in argumentsArray with null for user code if it's NO_GEOMETRY
        argumentsArray[key] = actualValue;
      }
    }

    // check cache for existing result (only geometry results are cached)
    const cacheId = composeID(code, argsSignature);
    const cached = await util.geometryProvider!.getAssembly(cacheId, context);
    if (cached) {
      return cached;
    }

    const batchId = "code-atom-" + cacheId;
    const batch: RequestContext | AbundanceObject =
      await util.geometryProvider!.startBatchOperation(context, batchId);

    // Full assembly cache hit. No work to do.
    if (util.isAbundanceObject(batch)) {
      return batch;
    }

    context = batch;
    context.nextId = 0;
    startedBatch = true;
    batchContext = context;
    trackProgress(context, progress);

    // Catch calls Code atoms don't support (a lint, not a security check)
    lintUserCode(code);

    // Create wrapper functions that handle library ID to geometry conversion
    const wrappedMove = async (
      geom: UserGeometryObj,
      x: number,
      y: number,
      z: number,
    ) => {
      return realizeAssembly(
        await move(
          await toGeometry(geom, "move-geometry", userLib, context),
          x,
          y,
          z,
          context,
        ),
        context,
      );
    };

    const wrappedRotate = async (
      geom: string | RealizedAssembly,
      x: number,
      y: number,
      z: number,
    ) => {
      return realizeAssembly(
        await rotate(
          await toGeometry(geom, "rotate-geometry", userLib, context),
          x,
          y,
          z,
          context,
        ),
        context,
      );
    };

    const wrappedScale = async (geom: UserGeometryObj, scaleFactor: number) => {
      return realizeAssembly(
        await scale(
          await toGeometry(geom, "scale-geometry", userLib, context),
          scaleFactor,
          context,
        ),
        context,
      );
    };

    const wrappedFillet = async (geom: UserGeometryObj, radius: number) => {
      return realizeAssembly(
        await fillet(
          await toGeometry(geom, "fillet-geometry", userLib, context),
          radius,
          context,
        ),
        context,
      );
    };

    const wrappedChamfer = async (geom: UserGeometryObj, size: number) => {
      return realizeAssembly(
        await chamfer(
          await toGeometry(geom, "chamfer-geometry", userLib, context),
          size,
          context,
        ),
        context,
      );
    };

    const wrappedIntersect = async (
      input1: UserGeometryObj,
      input2: UserGeometryObj,
    ) => {
      return realizeAssembly(
        await intersect(
          await toGeometry(input1, "intersect-geometry1", userLib, context),
          await toGeometry(input2, "intersect-geometry2", userLib, context),
          context,
        ),
        context,
      );
    };

    const wrappedAssembly = async (inputIDs: UserGeometryObj[]) => {
      const ids = await Promise.all(
        inputIDs.map(
          async (id) =>
            await toGeometry(id, "assembly-geometry", userLib, context),
        ),
      );
      const res = await assembly(ids, context);
      return realizeAssembly(res, context);
    };

    const wrappedCutAssembly = async (
      input1: UserGeometryObj,
      input2Array: UserGeometryObj[],
    ) => {
      return realizeAssembly(
        await cutAssembly(
          await toGeometry(input1, "cut-geometry1", userLib, context),
          await Promise.all(
            input2Array.map(
              async (id) =>
                await toGeometry(id, "cut-geometry", userLib, context),
            ),
          ),
          context,
        ),
        context,
      );
    };

    const wrappedGetBounds = async (geom: UserGeometryObj) => {
      return util.getBounds(
        await toGeometry(geom, "bounds-geometry", userLib, context),
        context,
      );
    };

    const keys1: string[] = [
      "Rotate",
      "Move",
      "Scale",
      "Assembly",
      "Intersect",
      "CutAssembly",
      "AssemblyMap",
      "AssemblyAsIterable",
      "GetBounds",
      "Fillet",
      "Chamfer",
      "library",
      "replicad",
      // Legacy code used to run inside the worker module, where these
      // replicad classes were imported by name, so older atoms use them bare.
      "Plane",
      "Solid",
    ];
    const inputValues: any[] = [
      wrappedRotate,
      wrappedMove,
      wrappedScale,
      wrappedAssembly,
      wrappedIntersect,
      wrappedCutAssembly,
      assemblyMap,
      assemblyAsIterable,
      wrappedGetBounds,
      wrappedFillet,
      wrappedChamfer,
      userLib, // TODO(tristan): I think we should deprecate this but it'll require passing the actual geom.
      util.replicad,
      util.replicad.Plane,
      util.replicad.Solid,
    ];
    for (const [key, value] of Object.entries(argumentsArray)) {
      // Sanitize parameter names to prevent injection
      if (!/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)) {
        throw new Error(`Invalid parameter name: ${key}`);
      }
      keys1.push(key);
      inputValues.push(value);
    }

    // Use Function constructor instead of eval - still allows code execution but safer than eval
    const body = `return (async () => { ${code} })();`;
    const userFunction = new Function(...keys1, body);

    // Execute with timeout protection
    const timeoutPromise = new Promise((_, reject) => {
      setTimeout(() => reject(new Error("Code execution timed out")), 60000); // 1 min timeout
    });

    // Get the raw result from user code
    progress.report("running code");
    const rawResult = await Promise.race([
      userFunction(...inputValues),
      timeoutPromise,
    ]);

    // If the result is a primitive value or an array (e.g., point), clean up batch and return directly (don't cache)
    if (isPrimitive(rawResult) || Array.isArray(rawResult)) {
      // Clean up the warm cache without caching the result
      // Primitive and array (point) results are not cached - only geometry results are cached
      util.geometryProvider!.cleanupBatchWithoutCaching(context);
      finishedBatch = true;
      return rawResult;
    }

    // Otherwise, process as geometry
    progress.report("saving output");
    const processedResult = await ensureDimension(rawResult);
    const abundanceObj = await addAssemblyPartsToCache(
      processedResult as RealizedAssembly,
      context,
      cacheId,
    );
    await util.geometryProvider!.endBatchOperation(context, abundanceObj);
    finishedBatch = true;
    return abundanceObj;
  } catch (error) {
    if (startedBatch && !finishedBatch && batchContext?.operationId) {
      try {
        util.geometryProvider!.cleanupBatchWithoutCaching(batchContext);
      } catch (cleanupError) {
        console.warn(
          "Failed to cleanup legacy code batch operation",
          cleanupError,
        );
      }
    }
    console.error("Code execution error:", error);
    // OpenCascade failures arrive as WebAssembly.Exception, which has no message
    const reason = (util.toCloneableError(error) as Error).message ?? error;
    throw new Error(`Code execution failed: ${reason}`);
  }
}

export async function ensureDimension(
  assembly: RealizedAssembly | Promise<RealizedAssembly>,
): Promise<RealizedAssembly> {
  return Promise.resolve(assembly).then(async (resolvedAssembly) => {
    // User code may set `dimension`, or (since the rename) `geometryType`
    const named = legacyDimensionOf(resolvedAssembly);
    delete (resolvedAssembly as any).geometryType;
    if (isRealizedLeaf(resolvedAssembly)) {
      resolvedAssembly.dimension =
        named ?? ("_wrapped" in resolvedAssembly.geometry[0] ? "3D" : "2D");
    } else {
      resolvedAssembly.geometry = await Promise.all(
        resolvedAssembly.geometry.map((child) => ensureDimension(child)),
      );
      resolvedAssembly.dimension = resolvedAssembly.geometry[0].dimension;
    }
    return resolvedAssembly;
  });
}

/**
 * AssemblyMap
 *
 * Maps the given callbackFn to each leaf in the specified assembly. And returns
 * a new assembly of the same structure and metadata, but with transformed leafs.
 * If the provided assembly is a single entity, returns a transformed singular entity.
 *
 * @param {*} assemblyId
 * @param {*} callbackFn - A function that takes a leaf and returns a new leaf.
 * @returns a new assembly with the same structure and metadata as assemblyId,
 * but where each leaf is the result of applying callbackFn to the
 * corresponding leaf in the input assembly.
 */
async function assemblyMap(
  assembly: RealizedAssembly,
  callbackFn: (
    node: RealizedLeaf,
    depth: number,
  ) => RealizedAssembly | Promise<RealizedAssembly>,
): Promise<RealizedAssembly | undefined> {
  try {
    // Helper function to process nodes recursively
    async function processNode(
      node: RealizedAssembly,
      depth: number,
    ): Promise<RealizedAssembly | undefined> {
      if (isRealizedLeaf(node)) {
        return ensureDimension(callbackFn(node, depth));
      }
      // This is a branch node
      else {
        const newGeometry = await Promise.all(
          node.geometry.map(async (child) => {
            return await processNode(child, depth + 1);
          }),
        );

        // Filter out any undefined results (in case callbackFn filters some nodes)
        const filteredGeometry = newGeometry.filter(
          (item) => item !== undefined,
        );

        if (filteredGeometry.length === 0) {
          return undefined;
        }

        // Return a new node with the same metadata but transformed children
        return {
          geometry: filteredGeometry,
          tags: node.tags || [],
          color: node.color,
          plane: node.plane,
          bom: node.bom || [],
          dimension: filteredGeometry[0].dimension,
        };
      }
    }

    // Start processing from the root
    const result = await processNode(assembly, 0);
    return result;
  } catch (error) {
    logError(error as Error, "AssemblyMap");
    throw error;
  }
}

async function assemblyAsIterable(assembly: RealizedAssembly) {
  const result: RealizedAssembly[] = [];
  const helper = (assembly: RealizedAssembly) => {
    if (isRealizedLeaf(assembly)) {
      result.push(assembly);
    } else {
      assembly.geometry.forEach((child) => helper(child));
    }
  };
  helper(assembly);
  return result;
}

function logError(error: Error, context: string) {
  console.warn("error from context: ", context);
  if (error instanceof SyntaxError) {
    console.error("SyntaxError encountered:", error.message);
  } else if (error instanceof ReferenceError) {
    console.error("ReferenceError encountered:", error.message);
  } else {
    console.error("An error occurred:", error.message);
  }

  // Log additional error details if available
  if (error.stack) {
    console.error("Stack trace:", error.stack);
  }
  if ("lineNumber" in error) {
    console.error("Line number:", error.lineNumber);
  }
  if ("columnNumber" in error) {
    console.error("Column number:", error.columnNumber);
  }
  console.error("full error:");
  console.error(error);
}

export async function realizeAssembly(
  assembly: AbundanceObject,
  context: RequestContext,
): Promise<RealizedAssembly> {
  if (util.isLeaf(assembly)) {
    const geometry = await util.geometryProvider!.get(
      assembly.geometry,
      context,
    );
    tickProgress(context, "loading part");
    const { geometryType, ...rest } = assembly;
    return {
      ...rest,
      geometry: [geometry],
      plane: util.asReplicadPlane(assembly.plane),
      dimension: legacyDimensionOf({ geometryType })!,
    };
  } else {
    const children = await Promise.all(
      (assembly.geometry as AbundanceObject[]).map(async (child) => {
        return await realizeAssembly(child, context);
      }),
    );
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { geometryType, ...rest } = assembly;
    return {
      ...rest,
      geometry: children,
      plane: util.asReplicadPlane(assembly.plane),
      dimension: children[0].dimension,
    } as RealizedBranch;
  }
}

export function isRealizedLeaf(node: RealizedAssembly): node is RealizedLeaf {
  return (
    Array.isArray(node.geometry) &&
    node.geometry.every((item) => "geometry" in item === false)
  );
}

export function composeID(code: string, argsSignature: string[]): string {
  return [util.hashString(code), ...argsSignature].join("-");
}

export async function addAssemblyPartsToCache(
  assembly: RealizedAssembly,
  context: RequestContext,
  cacheId: string,
): Promise<AbundanceObject> {
  const helperFunc = async (
    assembly: RealizedAssembly,
  ): Promise<AbundanceObject> => {
    if (isRealizedLeaf(assembly)) {
      const geometry = await util.geometryProvider!.addSingularToCache(
        assembly.geometry[0],
        context,
        cacheId,
        [context.nextId++], // Cache under the code atom's id + an offset within the result structure
      );
      tickProgress(context, "caching part");
      // Back to current names: the type of the shape actually returned
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { dimension: _dimension, ...rest } = assembly as any;
      return {
        ...rest,
        bom: Array.isArray(assembly.bom) ? assembly.bom : [],
        geometry,
        plane: assembly.plane
          ? util.asSimplePlane(assembly.plane)
          : util.XYPlane,
        geometryType:
          util.normalizeGeometryType(assembly as any) ??
          util.dimensionLabel(assembly.geometry[0]),
      };
    } else {
      const children = await Promise.all(
        (assembly.geometry as RealizedAssembly[]).map(async (child) => {
          return await helperFunc(child);
        }),
      );
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { dimension: _dimension, ...rest } = assembly as any;
      return {
        ...rest,
        bom: Array.isArray(assembly.bom) ? assembly.bom : [],
        geometry: children,
        plane: assembly.plane
          ? util.asSimplePlane(assembly.plane)
          : util.XYPlane,
        geometryType: children[0]?.geometryType,
      };
    }
  };
  return helperFunc(assembly);
}

export { executeCode };
