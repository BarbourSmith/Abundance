/** How the difference between two versions of a model is shown. */
import { KEEP_OUT_COLOR, KEEP_OUT_TAG } from "./materials.js";
import { EMPTY_ASSEMBLY } from "../worker/util";

/**
 * The parts of a comparison and the color each is drawn in: green and grey as
 * in the pull request view, and the see-through red of a keep out for what is
 * gone, so it doesn't hide what's left.
 */
export const COMPARISON_PARTS = [
  { key: "added", label: "Added", color: "#a1f908" },
  { key: "removed", label: "Removed", color: KEEP_OUT_COLOR },
  { key: "unchanged", label: "Unchanged", color: "#BABABA" },
];

/**
 * The geometry that shows a comparison.
 * @param {{added: object[], removed: object[], unchanged: object[]}} comparison
 *   What compareShapes found (see src/worker/compare.ts)
 * @param {{added: boolean, removed: boolean, unchanged: boolean}} shown
 *   Which parts to include
 */
export function comparisonGeometry(comparison, shown) {
  const { added, removed, unchanged } = comparison;
  const parts = {
    added,
    removed,
    // A keep out would hide the parts it's around, and says nothing new
    unchanged: unchanged.filter((leaf) => !leaf.tags.includes(KEEP_OUT_TAG)),
  };
  const leaves = COMPARISON_PARTS.filter(({ key }) => shown[key]).flatMap(
    ({ key, color }) =>
      parts[key].map((leaf) => {
        // Drawn flat in the comparison's colour, whatever its material
        const { material: _material, ...metadata } = leaf.metadata || {};
        return { ...leaf, color, tags: [], bom: [], metadata };
      }),
  );
  return { ...EMPTY_ASSEMBLY, boundingBox: undefined, geometry: leaves };
}

/**
 * What to say about a comparison: null when the colors say it all.
 * @param {{added: object[], removed: object[], unchanged: object[], uncut: number}} comparison
 * @returns {{text: string}|null}
 */
export function describeComparison({ added, removed, unchanged, uncut }) {
  if (uncut > 0) {
    return {
      text: "So many parts changed that some are shown whole, not just what's different about them.",
    };
  }
  if (added.length > 0 || removed.length > 0) return null;
  return {
    text:
      unchanged.length > 0
        ? "The shape is the same in both versions."
        : "Neither version has a shape to show.",
  };
}
