import { partOfTag, viewTagsOf } from "../utils/geometryFilterByTags.js";

/**
 * Which parts and tags of a project the user shows in the model.
 *
 * A shape is shown when it has one of the `only` tags, if that is set, and
 * none of the `hidden` ones. Both are view tags (see viewTagsOf).
 * @typedef {{hidden: Set<string>, only: Set<string>|null}} ViewFilter
 */

/** @type {ViewFilter} */
export const SHOW_ALL = Object.freeze({ hidden: new Set(), only: null });

// Kept apart from a project's tags, which come and go while it computes.
// Opening a project makes a new molecule, which shows everything.
const filters = new WeakMap(); // top-level molecule -> ViewFilter

/** @returns {ViewFilter} */
export const viewFilterOf = (top) => filters.get(top) ?? SHOW_ALL;

export function setViewFilter(top, filter) {
  if (top) filters.set(top, filter);
}

const isShown = (tags, { hidden, only }) =>
  (!only || tags.some((tag) => only.has(tag))) &&
  !tags.some((tag) => hidden.has(tag));

/** Calls action with the tags of every shape, and the ones around it. */
function forEachShape(node, action, outerTags = []) {
  const tags = [...outerTags, ...viewTagsOf(node)];
  if (!Array.isArray(node.geometry)) action(tags);
  else node.geometry.forEach((child) => forEachShape(child, action, tags));
}

/**
 * Leaves out the shapes the filter doesn't show.
 * @param {AbundanceLeaf|AbundanceBranch} geometry
 * @param {ViewFilter} filter
 * @returns {AbundanceLeaf|AbundanceBranch|null} null if nothing is left
 */
export function filterGeometry(geometry, filter) {
  if (!geometry || (!filter.only && filter.hidden.size === 0)) return geometry;

  let hasTags = false;
  forEachShape(geometry, (tags) => {
    if (tags.length > 0) hasTags = true;
  });
  // Nothing in the list to show it again with, once its tags are deleted
  if (!hasTags) return geometry;

  // By the tags on the way to a shape, as one shape can be in several places
  const keep = (node, outerTags) => {
    const tags = [...outerTags, ...viewTagsOf(node)];
    if (!Array.isArray(node.geometry))
      return isShown(tags, filter) ? node : null;
    const children = node.geometry
      .map((child) => keep(child, tags))
      .filter(Boolean);
    return children.length > 0 ? { ...node, geometry: children } : null;
  };
  return keep(geometry, []);
}

const byName = new Intl.Collator("en", { numeric: true }).compare;

/**
 * What to list as shown or hidden: the parts and the tags, each by name.
 * Materials are left out, as they only matter in fabrication.
 * @param {AbundanceLeaf|AbundanceBranch} geometry
 * @returns {{parts: string[], tags: string[], shapes: string[][]}} View tags,
 *   and the ones each shape has
 */
export function viewListOf(geometry) {
  const shapes = [];
  const materials = new Set();
  const visit = (node) => {
    if (Array.isArray(node.bom))
      node.bom.flat().forEach((item) => materials.add(item?.material));
    if (Array.isArray(node.geometry)) node.geometry.forEach(visit);
  };
  if (geometry) {
    visit(geometry);
    forEachShape(geometry, (tags) => shapes.push(tags));
  }
  const all = [...new Set(shapes.flat())].sort(byName);
  return {
    parts: all.filter((tag) => partOfTag(tag) !== null),
    tags: all.filter((tag) => partOfTag(tag) === null && !materials.has(tag)),
    shapes,
  };
}

/** Whether any shape with the tag is shown. */
export const isTagShown = ({ shapes }, filter, tag) =>
  shapes.some((tags) => tags.includes(tag) && isShown(tags, filter));

/** The filter with some tags shown too. */
export const withShown = ({ hidden, only }, tags) => ({
  hidden: new Set([...hidden].filter((tag) => !tags.includes(tag))),
  only: only && new Set([...only, ...tags]),
});

/** The filter with some tags hidden. */
export const withHidden = ({ hidden, only }, tags) => ({
  hidden: new Set([...hidden, ...tags]),
  only,
});

/** Only the shapes with one of the tags. */
export const onlyTags = (tags) => ({ hidden: new Set(), only: new Set(tags) });

/**
 * Whether the filter shows what onlyTags(tags) does. Others may have been
 * shown and hidden again since.
 */
export function isOnlyTags({ shapes }, filter, tags) {
  if (!filter.only || !tags.every((tag) => filter.only.has(tag))) return false;
  const alone = onlyTags(tags);
  return shapes.every(
    (shape) => isShown(shape, filter) === isShown(shape, alone),
  );
}
