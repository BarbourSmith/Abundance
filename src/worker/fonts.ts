import * as replicad from "replicad";
import Fonts from "../js/fonts.js";
// @ts-ignore: plain JS module shared with the main thread
import { fetchUnlessStalled } from "../js/patientFetch.js";
import { heartbeat } from "./progress";

/** How long to wait before each retry of a failed font download. */
const RETRY_DELAYS_MS = [500, 1000, 2000];

const loading = new Map<string, Promise<void>>();

/**
 * Whether a font file arrived whole. A download cut short can still parse, then
 * fail later on a letter whose outline is missing.
 */
function isCompleteFont(data: ArrayBuffer): boolean {
  const HEADER_BYTES = 12;
  const TABLE_RECORD_BYTES = 16;
  if (data.byteLength < HEADER_BYTES) return false;
  const view = new DataView(data);
  const tableCount = view.getUint16(4);
  const tablesStart = HEADER_BYTES + tableCount * TABLE_RECORD_BYTES;
  if (tableCount === 0 || data.byteLength < tablesStart) return false;
  for (let i = 0; i < tableCount; i++) {
    const record = HEADER_BYTES + i * TABLE_RECORD_BYTES;
    const end = view.getUint32(record + 8) + view.getUint32(record + 12);
    if (end > data.byteLength) return false;
  }
  return true;
}

async function downloadFont(
  url: string,
  cache: RequestCache,
): Promise<ArrayBuffer> {
  heartbeat("loading a font");
  const response: Response = await fetchUnlessStalled(url, { cache });
  if (!response.ok) throw new Error(`the server answered ${response.status}`);
  const data = await response.arrayBuffer();
  if (!isCompleteFont(data)) throw new Error("the download was incomplete");
  return data;
}

async function downloadAndRegister(fontFamily: string): Promise<void> {
  const url = Fonts[fontFamily as keyof typeof Fonts];
  if (!url) throw new Error(`Unknown font "${fontFamily}"`);

  for (let attempt = 0; ; attempt++) {
    try {
      // Retries skip the browser's cache, which may hold the broken copy.
      const data = await downloadFont(url, attempt ? "reload" : "default");
      await replicad.loadFont(data, fontFamily);
      return;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (attempt >= RETRY_DELAYS_MS.length) {
        throw new Error(
          `Couldn't load the font ${fontFamily}: ${reason}. Check your internet connection, then reload the page.`,
        );
      }
      console.warn(`Retrying the font ${fontFamily}: ${reason}`);
      await new Promise((resolve) =>
        setTimeout(resolve, RETRY_DELAYS_MS[attempt]),
      );
    }
  }
}

/**
 * Makes a font from js/fonts.js available to replicad's drawText, retrying if
 * the download fails.
 */
export async function loadFont(fontFamily: string): Promise<void> {
  let pending = loading.get(fontFamily);
  if (!pending) {
    pending = downloadAndRegister(fontFamily);
    loading.set(fontFamily, pending);
    // Forget a failure, so the next text to use this font tries again.
    pending.catch(() => loading.delete(fontFamily));
  }
  return pending;
}
