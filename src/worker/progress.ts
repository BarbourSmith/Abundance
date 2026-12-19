/**
 * Lightweight worker -> main-thread progress channel.
 *
 * Long-running CAD operations (e.g. `assembly`, which internally cuts many
 * parts) appear as a single opaque comlink call from the UI's perspective. To
 * surface what is happening *inside* such an operation, the worker posts a
 * custom message which CadWorkerManager forwards to the UI as a
 * `cad-worker-task-progress` CustomEvent.
 *
 * The message shape (`{ type: "cad-worker-progress", label }`) does not match
 * comlink's request/response protocol, so comlink ignores it and only our
 * dedicated listener in CadWorkerManager reacts to it.
 */

export const CAD_PROGRESS_MESSAGE_TYPE = "cad-worker-progress";

/**
 * Report intra-operation progress from inside the CAD worker.
 *
 * Safe to call from any context: it is a no-op when not running inside a
 * DedicatedWorkerGlobalScope (e.g. unit tests on the main thread).
 *
 * @param label Short human-readable description of the current sub-step,
 *   e.g. "cutting part 3/5".
 * @param atomId The uniqueID of the atom whose call is reporting. The worker
 *   runs several calls concurrently, so without it CadWorkerManager can only
 *   guess which task the progress belongs to.
 */
export function reportCadProgress(label: string, atomId?: string): void {
  if (
    typeof self !== "undefined" &&
    typeof (self as any).postMessage === "function" &&
    typeof (self as any).document === "undefined"
  ) {
    try {
      (self as any).postMessage({
        type: CAD_PROGRESS_MESSAGE_TYPE,
        label,
        atomId,
      });
    } catch {
      // Posting progress is best-effort; never let it break the operation.
    }
  }
}

let heartbeatListener: (() => void) | null = null;
let lastHeartbeat = -Infinity;

/**
 * Sends heartbeats to `listener` instead of the CAD worker's progress channel.
 * The mesh worker has a channel of its own.
 */
export function onHeartbeat(listener: () => void): void {
  heartbeatListener = listener;
}

/**
 * Tells the main thread this worker is still getting somewhere, so that it
 * isn't taken for stuck. Cheap enough to call in a loop.
 */
export function heartbeat(label: string): void {
  const now = performance.now();
  if (now - lastHeartbeat < 250) return;
  lastHeartbeat = now;
  if (heartbeatListener) heartbeatListener();
  else reportCadProgress(label);
}

/** Message type posted once by a CAD worker that has loaded OpenCascade. */
export const CAD_WORKER_READY_TYPE = "cad-worker-ready";
/** Message type posted by a CAD worker that can't load OpenCascade. */
export const CAD_WORKER_LOAD_FAILED_TYPE = "cad-worker-load-failed";

/** Tell the main thread whether this CAD worker could load OpenCascade. */
export function reportCadWorkerLoaded(failure?: string): void {
  if (
    typeof self !== "undefined" &&
    typeof (self as any).postMessage === "function" &&
    typeof (self as any).document === "undefined"
  ) {
    (self as any).postMessage(
      failure === undefined
        ? { type: CAD_WORKER_READY_TYPE }
        : { type: CAD_WORKER_LOAD_FAILED_TYPE, message: failure },
    );
  }
}

/**
 * Build a progress reporter for one atom's execution. Calls with
 * `force = true` (phase changes) always post; the frequent per-part updates
 * (`force = false`) are throttled to one per `intervalMs` so large assemblies
 * don't flood the main thread.
 */
export function createProgressReporter(
  atomId: string | number | undefined,
  intervalMs = 250,
): (label: string, force?: boolean) => void {
  let lastPost = 0;
  return (label, force = true) => {
    const now = Date.now();
    if (!force && now - lastPost < intervalMs) return;
    lastPost = now;
    reportCadProgress(label, atomId === undefined ? undefined : String(atomId));
  };
}

/**
 * Message type posted by the worker immediately before and after each OCCT
 * boolean `.cut()` call, carrying the two input geometry ids.
 *
 * A synchronous `.cut()` can hang indefinitely and freeze the worker thread; it
 * can only be stopped by terminating the worker. This beacon lets the main
 * thread know *which* cut is executing at any instant, so when the inactivity
 * watchdog fires it can record that exact `(toCut, cutter)` pair as a
 * known-hanging cut (see CadWorkerManager).
 */
export const CAD_BOOLEAN_INFLIGHT_TYPE = "cad-boolean-inflight";

/**
 * Announce that a boolean `.cut(toCut, cutter)` is about to run (`active=true`)
 * or has just finished (`active=false`). If the cut hangs, the `active=false`
 * message never sends (the thread is frozen), so the main thread still sees the
 * cut as in-flight — exactly what we want for pinpointing the hang.
 */
export function reportBooleanInflight(
  toCut: string,
  cutter: string,
  active: boolean,
): void {
  if (
    typeof self !== "undefined" &&
    typeof (self as any).postMessage === "function" &&
    typeof (self as any).document === "undefined"
  ) {
    try {
      (self as any).postMessage({
        type: CAD_BOOLEAN_INFLIGHT_TYPE,
        toCut,
        cutter,
        active,
      });
    } catch {
      // Best-effort; never let it break the operation.
    }
  }
}

/**
 * Message type posted once by a worker whose OpenCascade module has crashed:
 * a WebAssembly trap ("index out of bounds", "indirect call to null",
 * "Aborted()") or OpenCascade running out of memory. Its memory may be
 * corrupt, so every later operation in it can fail. CadWorkerManager restarts
 * the worker and replays the pending calls when it sees this.
 */
export const CAD_WASM_CRASHED_TYPE = "cad-wasm-crashed";

/** Tell the main thread this worker's OpenCascade module has crashed. */
export function reportWasmCrash(message: string): void {
  if (
    typeof self !== "undefined" &&
    typeof (self as any).postMessage === "function" &&
    typeof (self as any).document === "undefined"
  ) {
    try {
      (self as any).postMessage({ type: CAD_WASM_CRASHED_TYPE, message });
    } catch {
      // Best-effort; never let it break the operation.
    }
  }
}
