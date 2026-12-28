import { f32, u8 } from "./types";

/**
 * Where one layout puts a part. `id` is the index of the part's polygon in
 * the list given to `start()`, and `rotation` is in degrees.
 */
export type JudgedPart = { id: number; rotation: number; x: f32; y: f32 };

/**
 * Looks at every layout the engine tries, before the engine ranks it, and
 * returns how much worse the layout should score: 0 to leave it alone.
 *
 * The engine keeps the layout with the lowest score and breeds its next
 * attempts from the lowest scorers. Its own score is about 1 for each sheet
 * used plus 2 for each part it could not place, so a layout that is wrong in
 * a way the engine can't see (parts on top of each other, say) should be
 * given at least what leaving the offending parts out would have cost.
 */
export type PlacementJudge = (sheets: JudgedPart[][]) => f32;

/** Reads one layout as the engine's placement step returns it. */
function readLayout(
  values: Float32Array,
  bits: Uint32Array,
  start: number,
  angleSplit: u8,
): JudgedPart[][] {
  // [score, sheet count, one word per sheet, then each sheet's parts]. A
  // sheet's word holds where its parts start (high half) and how many there
  // are (low half); the parts are one word each (id high, rotation step low)
  // followed by an x, y pair each.
  const sheetCount = values[start + 1];
  const sheets: JudgedPart[][] = [];
  for (let i = 0; i < sheetCount; i++) {
    const info = bits[start + 2 + i];
    const offset = start + (info >>> 16);
    const size = info & 0xffff;
    const sheet: JudgedPart[] = [];
    for (let j = 0; j < size; j++) {
      const part = bits[offset + j];
      sheet.push({
        id: part >>> 16,
        // Whole degrees, as the engine turns the part and as
        // PlacementWrapper reports it.
        rotation: Math.round(((part & 0xffff) * 360) / angleSplit),
        x: values[offset + size + (j << 1)],
        y: values[offset + size + (j << 1) + 1],
      });
    }
    sheets.push(sheet);
  }
  return sheets;
}

/**
 * Lets `judge` raise the score of the layouts in `placements`, the buffers
 * the placement step returned, before they go back to the engine. Each buffer
 * holds layouts one after another, each behind a word giving its length.
 */
export function judgePlacements(
  placements: ArrayBuffer[],
  angleSplit: u8,
  judge: PlacementJudge,
): void {
  for (const buffer of placements) {
    const values = new Float32Array(buffer);
    const bits = new Uint32Array(buffer);
    let offset = 0;
    while (offset < values.length) {
      const size = bits[offset];
      const start = offset + 1;
      offset = start + size;
      // The shortest layout is a score and a sheet count.
      if (size < 2 || offset > values.length) continue;
      const penalty = judge(readLayout(values, bits, start, angleSplit));
      if (penalty > 0) {
        values[start] += penalty;
      }
    }
  }
}
