/**
 * Pointing at a part in a list shows which one it is in the 3D view: it is
 * drawn over the rest of the model, which fades (see PartHighlight.jsx).
 *
 * Kept outside the React contexts, as every component that uses the 3D
 * view's state would draw again on each move of the mouse.
 */
import GlobalVariables from "./globalvariables.js";
import { unusedParts } from "./BOM.js";
import { meshKey, splitDisplayMesh } from "./displayScheduler.js";
import { filterAssembly } from "../worker/util";

/**
 * @typedef {object} Highlight
 * @property {object[]} meshes
 * @property {boolean} alone - Not in the model, so shown without it
 * @property {boolean} faint - In the model, but not picked
 */

/** @type {Highlight|null} */
let shown = null;
/** The last thing asked for, as its mesh can take a moment */
let wanted = null;
const listeners = new Set();

const show = (highlight) => {
  if (highlight === shown) return;
  shown = highlight;
  listeners.forEach((listener) => listener());
};

export const currentHighlight = () => shown;

export function onHighlightChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearHighlight() {
  wanted = null;
  GlobalVariables.displayScheduler?.cancel("highlight");
  show(null);
}

/**
 * Highlight the copies of a part.
 * @param {object} design - What to look in: a molecule, or anything with a
 *   value and a getContext()
 * @param {(entry: import("./BOM").BOMEntry) => boolean} isPart - Picks the
 *   part by its entry in the parts list
 * @param {{extra?: boolean, faint?: boolean}} [options] - `extra` for a part
 *   that is only listed, which is looked for at its tag
 */
export function highlightPart(design, isPart, { extra, faint = false } = {}) {
  const matches = (node) =>
    Array.isArray(node?.bom) && node.bom.some((entry) => isPart(entry));
  const placed =
    !extra && design.value?.geometry
      ? filterAssembly(design.value, matches)
      : undefined;
  const shape =
    placed ??
    unusedParts(design).extras.find((part) => matches(part.value))?.value;
  highlightShape(shape, design.getContext(), { alone: !placed, faint });
}

/**
 * Highlight part of what the 3D view shows.
 * @param {object} [shape] - Nothing is highlighted without one
 * @param {object} context - The project it belongs to
 * @param {{alone?: boolean, faint?: boolean}} [options] - See Highlight
 */
export function highlightShape(
  shape,
  context,
  { alone = false, faint = false } = {},
) {
  if (!shape) {
    clearHighlight();
    return;
  }
  const request = {};
  wanted = request;
  GlobalVariables.displayScheduler?.request("highlight", {
    args: [shape, context],
    key: meshKey(shape, context),
    onResult: ({ mesh }) => {
      if (wanted !== request) return;
      const { meshes } = splitDisplayMesh(mesh);
      show(meshes.length ? { meshes, alone, faint } : null);
    },
    onError: (e) => console.warn("Couldn't highlight the part:", e),
  });
}
