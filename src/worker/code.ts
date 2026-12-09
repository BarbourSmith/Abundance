/**
 * Code atom executor dispatcher.
 *
 * This file is the single entry point from the worker into user-authored
 * Code atom execution. It picks between two mutually-exclusive execution
 * modes based on the atom's `interpreterVersion`:
 *
 *   0 (JavaScript / legacy): delegated to `./code-legacy.ts`. That path
 *     exposes the classic wrapped* helpers (Move, Chamfer, CutAssembly, ...)
 *     and the `userLib` abstraction. Do not add new features there.
 *
 *   1+ (TypeScript): handled in this file. The user authored a `run(...)`
 *     function that was transpiled to JS on the main thread (see
 *     `src/molecules/code.js#transpileTypeScript`). Our job here is to:
 *       - prepare arguments into `AbundanceObj` / primitive form,
 *       - invoke `run(...)` inside a Blob URL module sandbox,
 *       - convert the returned `AbundanceObj` (or array) back to a
 *         RealizedAssembly for downstream cache / render consumption.
 *     TS-mode users do NOT have access to `userLib`, wrapped* helpers, or
 *     anything else carried over from the legacy surface — the only globals
 *     exposed are `replicad`, `context`, `AbundanceObj`, and `AbundanceProps`.
 *     `context` is intentionally a small read-only landing zone for future
 *     execution metadata. User code MAY contain static ES `import` statements for external modules
 *     (e.g. `import * as math from 'https://esm.sh/mathjs'`) because each
 *     atom executes as a real ES module via a Blob URL.
 */
import * as replicad from "replicad";
import * as util from "./util";
import { AbundanceObject } from "./util";
import { RequestContext } from "./geometryProvider";
import {
  isReferenceLeaf,
  parseReferenceId,
  referenceMatrix,
} from "./references";
import { executeCode as executeLegacy, lintUserCode } from "./code-legacy";
import { assembly } from "./interaction";
import { createProgressReporter } from "./progress";
import {
  extractRunSignature,
  splitTopLevelCommas,
} from "../molecules/utils/code-header-parser.js";

// Pre-compiled Runtime JS for the user's code sandbox. Built from ts-framework.ts
// Generated from src/worker/ts-framework.ts — run `npm run build:ts-framework`
// to regenerate after changes to the canonical source.
//
// We pull this in two ways:
//   - As `?raw` text, so the sandbox preamble can inline the factory
//     definition into each user code blob and call it there with the
//     sandbox-scoped `replicad` reference.
//   - As a real ES module, so worker-side code can construct Assembly
//     instances bound to the worker's own replicad WASM module.
import ABUNDANCE_TS_FRAMEWORK_JS from "./generated/ts-framework.generated.js?raw";
import { makeAbundanceFramework } from "./generated/ts-framework.generated.js";

// Worker-side framework instance bound to the worker's replicad namespace.
// `util.replicad` is the same `import * as replicad from "replicad"` object
// throughout module life — `init()` only swaps its internal OC reference —
// so it's safe to bind these at module load time. The factory itself just
// declares the class; replicad is only dereferenced when Assembly methods
// are actually invoked, by which time `init()` has run.
const { Assembly } = makeAbundanceFramework(util.replicad as any);
type Assembly<G = any> = InstanceType<typeof Assembly> & { geometry: G };

type Primitive = number | string | boolean | null | undefined;

type ProjectUnits = "MM" | "Inches" | "Unitless";

function normalizeProjectUnits(unitsKey?: string | null): ProjectUnits {
  if (unitsKey === "MM") return "MM";
  if (unitsKey === "Inches") return "Inches";
  return "Unitless";
}

/**
 * Monotonically-increasing counter used to give each `executeTsCode` call its
 * own unique `globalThis` context key (the "timestamp" approach). Without this,
 * concurrent executions of the same atom (same `atomUniqueId`) would overwrite
 * each other's entry and the earlier blob module would find the key already
 * deleted when it finally ran, producing
 * "TypeError: globalThis['__abundanceCtx_…'] is undefined".
 *
 * The serial also feeds into `_atomLatestSerial` to detect when the result of
 * a completed execution is already stale (a newer call for the same atom
 * started while this one was running). Such calls log a warning so that the
 * frequency and source of rapid re-execution can be investigated.
 */
let _tsExecutionSerial = 0;

/**
 * Maps each `atomUniqueId` → the serial number of the most recent call that
 * started executing for that atom. Used after `import()` returns to detect
 * superseded (stale) executions and emit an observability warning.
 *
 * Memory note: this Map gains one entry per distinct atom ID that runs in the
 * worker session. Atom IDs are stable strings/UUIDs bounded by the number of
 * code atoms in the project, so the Map size is effectively bounded and does
 * not need explicit cleanup.
 */
const _atomLatestSerial = new Map<string | number, number>();

/**
 * Helper function to check if a value means "no geometry": the NO_GEOMETRY
 * sentinel, or the "__GEOMETRY_INPUT__" placeholder that saved projects store
 * for geometry inputs.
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
 * Check if a value is a primitive type.
 */
function isPrimitive(value: any): value is Primitive {
  return (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  );
}

/**
 * Structural test for an Assembly produced inside user code. We can't
 * use `instanceof` because the class lives inside the sandboxed Function
 * scope where user code runs, so identities differ across that boundary.
 */
function isAssembly(value: any): boolean {
  return !!value && value.__abundance === "Assembly";
}

/**
 * Extract the parameter names from the user's `function run(...)` signature
 * in the (already-transpiled) code. This is the authoritative ordering used
 * when invoking `run()` — `argumentsArray` is a plain object and its key
 * order is not guaranteed to match the user's declared parameter order.
 *
 * Transpiling erases type annotations but keeps default values, and
 * Monaco's TypeScript emit also keeps comments inside the parameter list.
 * The list is found and split by the same scanner the header parser uses,
 * which drops those comments and skips commas inside default values such
 * as `[1, 2, 3]` or `"a, b"`.
 *
 * Throws if `run` cannot be located — user code without a `run()` function
 * can't be executed in TS mode.
 */
function extractRunParamNames(code: string): string[] {
  const signature = extractRunSignature(code);
  if (signature === null) {
    throw new Error(
      "TypeScript atom must define a top-level `function run(...)`.",
    );
  }
  return splitTopLevelCommas(signature)
    .map((part) => {
      // Strip default-value expressions (`= 2`, `= [0,0]`, ...).
      const beforeDefault = part.split("=")[0];
      // Strip trailing type annotations that might survive (defensive;
      // Monaco normally erases these, but `noEmitOnError:false` + partial
      // transpile can leave them).
      const beforeType = beforeDefault.split(":")[0];
      return beforeType.trim().replace(/^\.{3}/, ""); // drop `...rest`
    })
    .filter((n) => n.length > 0);
}

/**
 * Default metadata for an Assembly created from a bare replicad
 * shape (user returned `shape` / `drawing` directly with no wrapper).
 * Matches the defaults set by `AbundanceProps` in ts-framework.ts.
 */
function defaultProps() {
  return {
    tags: [] as string[],
    bom: [] as string[],
    plane: util.replicad.makePlane(),
  };
}

/**
 * Convert the raw code atom result into a value the downstream pipeline can
 * consume. Allowed return types from a TS code atom `run()`:
 *   - Primitive values: number, string, boolean (plus null/undefined)
 *   - AbundanceObj
 *   - bare replicad.AnyShape or replicad.Drawing
 *   - An array of any of the above (producing a RealizedBranch)
 *
 * Primitives pass through unchanged. Everything else is normalised into the
 * RealizedAssembly shape (`{ geometry, plane, color, tags, bom }`) that
 * `ensureDimension` + `addAssemblyPartsToCache` expect.
 */
function convertCodeAtomResult(
  value: any,
): Primitive | Primitive[] | Assembly<AnyGeom> {
  if (value == null) return value;
  if (isPrimitive(value)) return value;

  if (Array.isArray(value) && value.every(isPrimitive)) {
    return value;
  }

  if (isAssembly(value)) {
    return value;
  }

  if (Array.isArray(value)) {
    const subassemblies = value.map((item) => convertCodeAtomResult(item));
    if (!subassemblies.every((item) => isAssembly(item))) {
      throw new Error(
        "Invalid mix of types in result: " + JSON.stringify(value),
      );
    }
    return new Assembly({
      geometry: subassemblies as Assembly[],
      ...defaultProps(),
    });
  }

  let simpleReplicadGeomDim = undefined;
  try {
    simpleReplicadGeomDim = util.dimensionLabel(value);
    const isFacelessType =
      simpleReplicadGeomDim === "replicad.Vertex" ||
      simpleReplicadGeomDim === "replicad.Wire";
    return new Assembly({
      geometry: value,
      geometryType: simpleReplicadGeomDim,
      color: isFacelessType ? "#3c5a6e" : util.defaultColor,
      ...defaultProps(),
    });
  } catch (e) {
    console.error(e);
    throw new Error("Unsupported return type: " + value.constructor.name);
  }
}

/**
 * What user code gets to read a reference input (an image, PDF or glTF
 * model): its type, placement, and its file from the geometry cache, plus an
 * image's decoded pixels. Files are read when first asked for.
 */
function referenceHandle(leaf: util.AbundanceLeaf, context: RequestContext) {
  const { fileKey } = parseReferenceId(leaf.geometry)!;
  let filePromise: Promise<Blob> | undefined;
  const file = () =>
    (filePromise ??= util
      .geometryProvider!.getReferenceFile(fileKey, context)
      .then((stored) => {
        if (!stored) {
          throw new Error(
            `${leaf.metadata?.reference?.name ?? "This reference"}'s file isn't in the cache. Recompute its Import atom, then try again.`,
          );
        }
        return stored.file;
      }));
  return {
    type: leaf.geometryType as "image" | "pdf" | "gltf",
    matrix: referenceMatrix(leaf.geometry),
    file,
    async pixels() {
      const bitmap = await createImageBitmap(await file());
      try {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context2d = canvas.getContext("2d")!;
        context2d.drawImage(bitmap, 0, 0);
        const { data } = context2d.getImageData(
          0,
          0,
          bitmap.width,
          bitmap.height,
        );
        return { width: bitmap.width, height: bitmap.height, data };
      } finally {
        bitmap.close();
      }
    },
  };
}

/**
 * Similar to the code-legacy version of this method but takes the
 * new Assembly structure instead of RealizedAssembly.
 */
async function addAssemblyPartsToCache(
  assembly: Assembly<AnyGeom>,
  context: RequestContext,
  cacheId: string,
  onPartCached: () => void = () => {},
): Promise<AbundanceObject> {
  const helperFunc = async (
    assembly: Assembly<AnyGeom>,
  ): Promise<AbundanceObject> => {
    if (assembly.isLeaf() && (assembly as any).__reference) {
      // A reference passed through: its file is already stored.
      const reference = (assembly as any).__reference;
      return {
        geometry: assembly.geometry as unknown as string,
        geometryType: reference.type,
        plane: assembly.plane
          ? util.asSimplePlane(assembly.plane)
          : util.XYPlane,
        color: assembly.color,
        tags: assembly.tags,
        bom: Array.isArray(assembly.bom) ? assembly.bom : [],
        ...(assembly.metadata ? { metadata: { ...assembly.metadata } } : {}),
      };
    }
    if (assembly.isLeaf()) {
      let dimensionLabel;
      try {
        dimensionLabel = util.dimensionLabel(assembly.geometry);
      } catch (e: any) {
        if (assembly.geometry instanceof replicad.Edge) {
          e.message +=
            " Raw Edges not supported. Consider returning a drawing, eg drawCircle instead of makeCircle. " +
            " Or return a wire via replicad.assembleWire([edge, edge2, ...]) instead";
        }
        throw e;
      }
      const geomId = await util.geometryProvider!.addSingularToCache(
        assembly.geometry,
        context,
        cacheId,
        [context.nextId++], // Cache under the code atom's id + an offset within the result structure
      );
      onPartCached();
      // meshOverride gets special treatment, tagged to this ID only.
      const metadata = { ...assembly.metadata };
      if (metadata.meshOverride) {
        metadata.meshOverride.id = geomId;
      }
      return {
        ...assembly,
        bom: Array.isArray(assembly.bom) ? assembly.bom : [],
        metadata,
        geometry: geomId,
        plane: assembly.plane
          ? util.asSimplePlane(assembly.plane)
          : util.XYPlane,
        geometryType: dimensionLabel,
      };
    } else {
      const children = await Promise.all(
        (assembly.geometry as Assembly<AnyGeom>[]).map(async (child) => {
          return await helperFunc(child);
        }),
      );
      return {
        ...assembly,
        bom: Array.isArray(assembly.bom) ? assembly.bom : [],
        geometry: children,
        plane: assembly.plane
          ? util.asSimplePlane(assembly.plane)
          : util.XYPlane,
      };
    }
  };
  return helperFunc(assembly);
}

/**
 * Execute a TypeScript-mode Code atom. `code` is the already-transpiled JS
 * produced by Monaco on the main thread; it defines a `run(...)` function
 * that we invoke with the user's argument values.
 *
 * Execution uses a Blob URL module import (rather than `new Function`) so
 * that user code can contain static ES `import` statements for external
 * libraries (e.g. `import * as math from 'https://esm.sh/mathjs'`).
 * `replicad` and user arguments are handed off via a per-atom slot on
 * `globalThis` (see `CTX_KEY` below).
 */
/**
 * Levels of `console.*` calls captured from inside user code.
 */
export type CodeAtomLogLevel =
  "log" | "info" | "warn" | "error" | "debug" | "trace";

/**
 * Callback invoked once per `console.*` call inside the user's code atom.
 * Arguments are pre-formatted to plain strings on the worker side so they
 * survive the comlink/postMessage boundary safely (replicad shapes etc.
 * are not structured-cloneable). When provided to `executeCode`, this is
 * expected to be a `Comlink.proxy(...)` wrapped function.
 */
export type CodeAtomLogCallback = (
  level: CodeAtomLogLevel,
  message: string,
  stack: string | null,
) => void;

/**
 * Format `console.*` arguments into a single string. Tries JSON for objects
 * (with cycle handling), falls back to `String(value)` when serialisation
 * fails (e.g. replicad shape instances backed by WASM).
 */
function formatLogArg(value: any): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  const t = typeof value;
  if (t === "string") return value;
  if (t === "number" || t === "boolean" || t === "bigint") return String(value);
  if (t === "function") return value.toString();
  if (value instanceof Error) {
    return value.stack || `${value.name}: ${value.message}`;
  }
  try {
    return JSON.stringify(value, (key, val) => {
      if (key === "oc") {
        return "<oc wasm ref>";
      } else {
        return val;
      }
    });
  } catch (e) {
    console.warn(e);
    return "cyclic value";
  }
}

/**
 * The key a Code atom's result is cached under: its code and its arguments.
 * Two runs with the same arguments must get the same key however the
 * arguments' properties happen to be ordered, or the atom runs again and
 * everything downstream of it is recomputed (see util.stableStringify).
 */
function composeCacheKey(code: string, args: { [key: string]: any }) {
  return util.hashString(code + "-" + util.stableStringify(args));
}

async function executeTsCode(
  code: string,
  argumentsArray: { [key: string]: any },
  context: RequestContext,
  atomUniqueId: string | number,
  unitsKey?: string | null,
  onLog?: CodeAtomLogCallback,
): Promise<AbundanceObject | Primitive | Primitive[]> {
  let startedBatch = false;
  let finishedBatch = false;
  let batchContext: RequestContext | null = null;
  try {
    if (typeof code !== "string") {
      throw new Error("Code must be a string");
    }
    if (code.length === 0) {
      throw new Error(
        "TypeScript atom is missing compiled output. Open the code editor and click Save to regenerate.",
      );
    }
    if (code.length > 50000) {
      throw new Error("Code too long (maximum 50,000 characters)");
    }

    // Build a sandbox-side `console` shim. We forward each call to the
    // main-thread `onLog` callback (if any) AFTER formatting args to a
    // string here in the worker — replicad shapes / WASM objects are not
    // structured-cloneable, so we can't pass raw args across the boundary.
    // Fall back to the worker's native console when no callback was given.
    const sandboxConsole: any = onLog
      ? (() => {
          const make =
            (level: CodeAtomLogLevel) =>
            (...args: any[]) => {
              // Mirror to the worker's real console too, so devs running
              // with DevTools open still see output in the worker context.
              (console as any)[level === "trace" ? "log" : level](...args);

              // Process for UI console and onLog callback
              const message = args.map(formatLogArg).join(" ");
              const stack =
                level === "trace"
                  ? (new Error().stack || "").split("\n").slice(2).join("\n")
                  : null;
              onLog(level, message, stack);
            };
          return {
            log: make("log"),
            info: make("info"),
            warn: make("warn"),
            error: make("error"),
            debug: make("debug"),
            trace: make("trace"),
          };
        })()
      : console;

    const passThroughKeys = [
      "geometry",
      "geometryType", // tells references (images, PDFs, glTF) apart
      "plane",
      "tags",
      "bom",
      "color",
      "selection",
      "metadata",
    ];
    const helper = (obj: AbundanceObject): AbundanceObject => {
      if (util.isLeaf(obj)) {
        return Object.fromEntries(
          Object.entries(obj).filter(([key]) => passThroughKeys.includes(key)),
        ) as util.AbundanceLeaf;
      } else {
        // is branch
        const children = obj.geometry.map(helper);
        const filtered = Object.fromEntries(
          Object.entries(obj).filter(([key]) => passThroughKeys.includes(key)),
        );
        return {
          ...filtered,
          geometry: children,
        } as AbundanceObject;
      }
    };

    // filter AbundanceObject arguments down to just the properties which are passed
    // through to code atoms and exclude the rest since differences there are
    // by definition nonimpactful to the result. In particular this is important
    // for bounding boxes which can be in an initialized or uninitialized state.
    argumentsArray = Object.fromEntries(
      Object.entries(argumentsArray).map(([key, val]) => {
        if (util.isAbundanceObject(val)) {
          return [key, helper(val)];
        } else {
          return [key, val];
        }
      }),
    );

    // Check cache for result of this code atom before doing any heavy work like
    // materializing arguments or launching the sandbox.
    const cacheId = composeCacheKey(code, argumentsArray);
    const cached = await util.geometryProvider!.getAssembly(cacheId, context);
    if (cached) return cached;

    // Tagging progress with the atom id lets the UI show the label next to
    // this atom's task even while other calls run concurrently.
    const report = createProgressReporter(atomUniqueId);

    const batchId = "code-atom-" + cacheId;
    const batch: RequestContext | AbundanceObject =
      await util.geometryProvider!.startBatchOperation(context, batchId);
    if (util.isAbundanceObject(batch)) {
      sandboxConsole.info("Cache hit. Execution skipped.");
      return batch;
    }

    context = batch;
    context.nextId = 0;
    startedBatch = true;
    batchContext = context;

    // Convert incoming Abundance geometry arguments into raw POJOs marked
    // with `__isRawAbundanceObj`. The prepended framework's `__promoteInput`
    // helper will wrap these into real AbundanceObj instances inside the
    // sandbox before invoking `run()`.
    // Trim out any empty geometries in the heirarchy.
    let inputPartsLoaded = 0;
    let inputPartsTotal = 0;
    const countLeafs = (assembly: AbundanceObject): number =>
      util.isLeaf(assembly)
        ? 1
        : (assembly.geometry as AbundanceObject[]).reduce(
            (sum, child) => sum + countLeafs(child),
            0,
          );
    const assemblyAsPojo = async (
      assembly: AbundanceObject,
      context: RequestContext,
    ): Promise<any> => {
      if (util.isLeaf(assembly)) {
        if (isReferenceLeaf(assembly)) {
          report(
            `loading input part ${++inputPartsLoaded}/${inputPartsTotal}`,
            false,
          );
          return {
            ...assembly,
            plane: util.asReplicadPlane(assembly.plane),
            __reference: referenceHandle(assembly, context),
            __isRawAbundanceObj: true,
          };
        }
        const geometry = await util.geometryProvider!.get(
          assembly.geometry,
          context,
        );
        report(
          `loading input part ${++inputPartsLoaded}/${inputPartsTotal}`,
          false,
        );
        return {
          ...assembly,
          geometry,
          plane: util.asReplicadPlane(assembly.plane),
          __isRawAbundanceObj: true,
        };
      } else {
        const children = await Promise.all(
          (assembly.geometry as AbundanceObject[]).map(async (child) => {
            return await assemblyAsPojo(child, context);
          }),
        );
        return {
          ...assembly,
          geometry: children,
          plane: util.asReplicadPlane(assembly.plane),
          geometryType: children[0].geometryType,
          __isRawAbundanceObj: true,
        };
      }
    };

    const argsSignature: string[] = [];
    for (const [key, value] of Object.entries(argumentsArray)) {
      const actualValue = inputValueForUserCode(value, code);
      if (util.isAbundanceObject(actualValue)) {
        inputPartsLoaded = 0;
        inputPartsTotal = countLeafs(actualValue);
        report(`loading input ${key}`);
        argumentsArray[key] = await assemblyAsPojo(actualValue, context);
        argsSignature.push(JSON.stringify(actualValue));
      } else {
        argsSignature.push(String(value));
        argumentsArray[key] = actualValue;
      }
    }

    // Catch calls Code atoms don't support (a lint, not a security check)
    lintUserCode(code);

    // Extract the parameter names from the user's `run(...)` signature.
    // The order of args passed to `run()` MUST match the user's declared
    // order — not the (arbitrary) key order of `argumentsArray`.
    const runParamNames = extractRunParamNames(code);

    // Validate parameter names — they become `const` bindings in the blob.
    // We only bind names that (a) appear in the `run()` signature, so user
    // code can reference them, and (b) were supplied in `argumentsArray`.
    for (const key of runParamNames) {
      if (!/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)) {
        throw new Error(`Invalid parameter name: ${key}`);
      }
    }

    // Per-execution context key on `globalThis`. The serial suffix ensures
    // that concurrent executions of the SAME atom (same `atomUniqueId` but
    // different arguments) each have a distinct key, keeping the ctx
    // read/write effectively atomic per call. Without the suffix, a second
    // call racing against the first would overwrite the first call's entry
    // before the first blob module had a chance to read it — the blob module
    // runs asynchronously after `import()` yields, so two overlapping calls
    // produce two overlapping `import()` awaits against the same key.
    const callSerial = ++_tsExecutionSerial;
    const CTX_KEY = `__abundanceCtx_${atomUniqueId}_${callSerial}`;

    // Record this call as the latest for this atom. After import() returns
    // we check this again: if a newer call has since started, this result
    // is stale and we log a warning. Superseded calls are dropped on the main
    // thread by CadWorkerManager, which sends one `code` call per atom at a
    // time, so overlap here means a call bypassed it (e.g. one left running by
    // cancelAll()).
    _atomLatestSerial.set(atomUniqueId, callSerial);

    // `progress()` inside user code. Timeouts are owned by CadWorkerManager's
    // inactivity watchdog, which each posted progress message resets.
    // Throttled so a tight loop calling progress() can't flood the main thread.
    const sandboxProgress = (label?: unknown) =>
      report(label === undefined ? "running code" : String(label), false);

    (globalThis as any)[CTX_KEY] = {
      replicad: util.replicad,
      context: {
        units: normalizeProjectUnits(unitsKey),
      },
      args: { ...argumentsArray },
      console: sandboxConsole,
      progress: sandboxProgress,
    };

    // Build the blob body. Order matters:
    //   1. Extract + delete ctx from globalThis (first line, synchronous).
    //   2. Framework declares AbundanceProps / AbundanceObj / __promoteInput.
    //   3. Promote each named arg into an AbundanceObj via __promoteInput.
    //      Arg bindings are emitted in `run()` declaration order.
    //   4. User code (defines `function run(...)`).
    //   5. Epilogue invokes run(...) positionally, again in declared order.
    const argDecls = runParamNames
      .map((n) => `const ${n} = __promoteInput(__abundanceArgs.${n});`)
      .join("\n");
    const runArgs = runParamNames.join(", ");
    // `console` is shadowed at the top of the module scope so user code's
    // `console.log(...)` calls hit our shim (which forwards to the UI)
    // rather than the worker's native console. `progress` is likewise a
    // sandbox-provided global that reports progress to the UI and watchdog.
    // The framework module exports `makeAbundanceFramework(replicad)`; we
    // inline that source and immediately call it here so the resulting
    // `Assembly` / `__promoteInput` are bound to the sandbox's `replicad`.
    const body =
      `const { replicad, context, args: __abundanceArgs, console, progress } = globalThis[${JSON.stringify(CTX_KEY)}];\n` +
      `delete globalThis[${JSON.stringify(CTX_KEY)}];\n` +
      `${ABUNDANCE_TS_FRAMEWORK_JS}\n` +
      `const { Assembly, __promoteInput } = makeAbundanceFramework(replicad);\n` +
      `${argDecls}\n` +
      `${code}\n` +
      `export default await run(${runArgs});\n`;

    const blob = new Blob([body], { type: "text/javascript" });
    const blobUrl = URL.createObjectURL(blob);

    // Heartbeat at the execution boundary so the worker inactivity watchdog is
    // reset before the (potentially long) user code runs.
    report("running code");
    let rawResult: any;
    try {
      const mod: any = await import(/* @vite-ignore */ blobUrl);
      rawResult = mod.default;
    } finally {
      URL.revokeObjectURL(blobUrl);
      // Defensive: in case user code threw before reaching the delete line,
      // make sure we don't leak the ctx object on globalThis.
      delete (globalThis as any)[CTX_KEY];
    }

    // Stale-execution detection: if a newer call for the same atom has
    // started while this one was running its import(), our result is already
    // out of date. Log a warning for observability so rapid re-execution
    // scenarios can be identified and debugged. The newer call will supply
    // the up-to-date result, so we let this call finish normally; the atom
    // ignores results from its older computes.
    //
    // Defensive check: latestSerial should always be defined here because
    // we called `_atomLatestSerial.set(atomUniqueId, callSerial)` synchronously
    // before the `import()` above, but the undefined guard protects against
    // unexpected code paths where the key might not have been set.
    const latestSerial = _atomLatestSerial.get(atomUniqueId);
    if (latestSerial !== undefined && latestSerial !== callSerial) {
      console.warn(
        `[Abundance] Code atom ${atomUniqueId}: execution #${callSerial} was superseded by ` +
          `a newer call (#${latestSerial}) before it finished. ` +
          `The result of this call is stale.`,
      );
    }

    rawResult = convertCodeAtomResult(rawResult);

    if (isPrimitive(rawResult) || Array.isArray(rawResult)) {
      // Clean up the warm cache without caching the result
      // Primitive and array (point) results are not cached - only geometry results are cached
      await util.geometryProvider!.cleanupBatchWithoutCaching(context);
      finishedBatch = true;
      return rawResult;
    }

    // Ensure not a mix of 2d and 3d parts.
    const leafDims: string[] = [];
    rawResult.onLeafs((leaf: Assembly<LeafGeom>) => {
      // References sit alongside shapes of any kind
      if (!(leaf as any).__reference) leafDims.push(leaf.geometryType);
      return leaf;
    });
    if (new Set(leafDims).size > 1) {
      throw new Error(
        `Assemblies may not mix types. Found: ${leafDims.join(", ")}.`,
      );
    }

    // Promote raw geometries into the cache as singletons.
    const outputPartsTotal = rawResult.leafCount();
    let outputPartsSaved = 0;
    report("saving output");
    const abundanceObj = await addAssemblyPartsToCache(
      rawResult,
      context,
      cacheId,
      () =>
        report(
          `saving output part ${++outputPartsSaved}/${outputPartsTotal}`,
          false,
        ),
    );
    // TODO: should we apply this claimsDisjoint check recursively? I feel like no?
    if (
      util.isAssembly(abundanceObj) &&
      !abundanceObj.metadata?.claimsDisjoint == true
    ) {
      report("enforcing disjointness");
      // Only shapes are cut; references are kept alongside them, uncut.
      const references = util.flattenAssembly(abundanceObj).filter(
        isReferenceLeaf,
      );
      let disjointAssembly: AbundanceObject;
      if (!references.length) {
        disjointAssembly = await assembly(abundanceObj.geometry, context);
      } else {
        const shapes = util.withoutReferences(abundanceObj);
        // An assembly of one part is that part, a leaf
        const cut = shapes.geometry.length
          ? await assembly(shapes.geometry as AbundanceObject[], context)
          : undefined;
        const cutParts = !cut ? [] : util.isLeaf(cut) ? [cut] : cut.geometry;
        disjointAssembly = {
          ...(cut && !util.isLeaf(cut) ? cut : shapes),
          geometry: [...(cutParts as AbundanceObject[]), ...references],
        };
      }

      // Copy all properties from abundanceObj except geometry
      Object.keys(abundanceObj).forEach((key) => {
        if (key !== "geometry") {
          (disjointAssembly as any)[key] = (abundanceObj as any)[key];
        }
      });
      await util.geometryProvider!.endBatchOperation(context, disjointAssembly);
      finishedBatch = true;
      return disjointAssembly;
    } else {
      await util.geometryProvider!.endBatchOperation(context, abundanceObj);
      finishedBatch = true;
      return abundanceObj;
    }
  } catch (error) {
    if (startedBatch && !finishedBatch && batchContext?.operationId) {
      try {
        util.geometryProvider!.cleanupBatchWithoutCaching(batchContext);
      } catch (cleanupError) {
        console.warn("Failed to cleanup TS code batch operation", cleanupError);
      }
    }
    console.error("Code execution error:", error);
    if (Number.isInteger(error)) {
      throw new Error(`OpenCascade kernel error code: ${error}`);
    }
    throw error;
  }
}

/**
 * Top-level Code atom executor. Dispatches on `interpreterVersion`.
 */
export async function executeCode(
  code: string,
  argumentsArray: { [key: string]: any },
  context: RequestContext,
  interpreterVersion: number = 0,
  unitsKey?: string | null,
  atomUniqueId: string | number = "anon",
  onLog?: CodeAtomLogCallback,
): Promise<AbundanceObject | Primitive | Primitive[]> {
  if (interpreterVersion < 1) {
    return executeLegacy(code, argumentsArray, context, atomUniqueId);
  }
  return executeTsCode(
    code,
    argumentsArray,
    context,
    atomUniqueId,
    unitsKey,
    onLog,
  );
}
