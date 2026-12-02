/**
 * Where Cut Layout puts each sheet, and how a laid-out part records its sheet.
 * Shared by the worker, which moves parts onto their sheet, the Cut Layout
 * atom, which draws the sheets, and the Gcode atom, which makes one file per
 * sheet. Keep this file free of imports: the UI thread loads it.
 *
 * Sheet 0 is centred on the origin and each later sheet sits above the one
 * before it (+Y), with a gap between them.
 */

/** The gap between sheets, in project units. Only for display. */
export const SHEET_GAP = 10;

/** The centre of sheet `index` (counting from 0) in design coordinates. */
export function sheetCenter(
  index: number,
  sheetHeight: number,
): [number, number] {
  return [0, index * (sheetHeight + SHEET_GAP)];
}

/**
 * What a laid-out part records about its sheet, in
 * `leaf.metadata.cutLayoutSheet`. Metadata survives Move, Rotate and Scale.
 * `center` is the sheet's centre in design coordinates, so a consumer such as
 * the Gcode atom can move the part back to make its sheet's centre the origin.
 */
export interface CutLayoutSheetInfo {
  /** Counting from 0. */
  index: number;
  center: [number, number];
  width: number;
  height: number;
}

/** One sheet's parts, as grouped by groupPartsBySheet. */
export interface SheetGroup<T> {
  /** Counting from 0. */
  index: number;
  center: [number, number];
  parts: T[];
}

/**
 * Group parts by the Cut Layout sheet they were laid out on, in sheet order,
 * keeping each sheet's parts in the order given. Parts without sheet info
 * (they never went through a Cut Layout) go on sheet 0 with its centre at the
 * origin, so input without a layout is one group, unmoved.
 */
export function groupPartsBySheet<
  T extends { metadata?: Record<string, any> } | null | undefined,
>(parts: T[]): SheetGroup<T>[] {
  const byIndex = new Map<number, SheetGroup<T>>();
  for (const part of parts) {
    const info = part?.metadata?.cutLayoutSheet;
    const index = Number.isInteger(info?.index) ? info.index : 0;
    if (!byIndex.has(index)) {
      const center = info?.center;
      byIndex.set(index, {
        index,
        center:
          Array.isArray(center) && center.length >= 2
            ? [Number(center[0]) || 0, Number(center[1]) || 0]
            : [0, 0],
        parts: [],
      });
    }
    byIndex.get(index)!.parts.push(part);
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}
