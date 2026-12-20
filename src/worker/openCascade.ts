/**
 * Starting OpenCascade in a worker.
 *
 * Its WebAssembly file is about 7 MB compressed, which a slow connection can
 * take minutes to fetch. Every piece that arrives is reported as a sign of
 * life, so the watchdogs on the main thread only act when the download stops,
 * and a download that does stop is started again here.
 */

import opencascade from "replicad-opencascadejs";
import opencascadeWasm from "replicad-opencascadejs/wasm?url";
import { heartbeat } from "./progress";

/**
 * How long the download may go without sending anything. Longer than the 20 s
 * Chrome can hold a request back while another worker fetches the same file.
 */
const STALL_MS = 30000;

/** Waits before each new try at a download that failed. */
const RETRY_DELAYS_MS = [1000, 3000];

/** Compiles the file as it arrives, giving up if it stops arriving. */
async function download(
  imports: WebAssembly.Imports,
): Promise<WebAssembly.Instance> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const keepWaiting = () => {
    heartbeat("loading the geometry engine");
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new Error("the download stalled")),
      STALL_MS,
    );
  };
  keepWaiting();
  try {
    const response = await fetch(opencascadeWasm, {
      credentials: "same-origin",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    // A copy is read only to see the pieces arrive. The browser compiles the
    // original, so it can still keep the compiled code for the next visit.
    const pieces = response.clone().body?.getReader();
    const arrived = (async () => {
      while (pieces && !(await pieces.read()).done) keepWaiting();
      clearTimeout(timer);
    })();
    // A failed download fails the compilation too, which reports it
    arrived.catch(() => {});
    const type = response.headers.get("content-type") ?? "";
    const { instance } = type.startsWith("application/wasm")
      ? await WebAssembly.instantiateStreaming(response, imports)
      : await WebAssembly.instantiate(await response.arrayBuffer(), imports);
    return instance;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadWithRetries(
  imports: WebAssembly.Imports,
): Promise<WebAssembly.Instance> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await download(imports);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (attempt >= RETRY_DELAYS_MS.length) {
        throw new Error(`Couldn't load the geometry engine: ${reason}`);
      }
      console.warn(`Retrying the geometry engine: ${reason}`);
      await new Promise((resolve) =>
        setTimeout(resolve, RETRY_DELAYS_MS[attempt]),
      );
    }
  }
}

/** Downloads and starts OpenCascade. */
export function loadOpenCascade(): Promise<any> {
  return new Promise((resolve, reject) => {
    (opencascade as any)({
      // The module waits for the callback and never hears of a failure, so
      // that is reported from here.
      instantiateWasm: (
        imports: WebAssembly.Imports,
        started: (instance: WebAssembly.Instance) => void,
      ) => {
        downloadWithRetries(imports).then(started).catch(reject);
        return {};
      },
    }).then(resolve, reject);
  });
}
