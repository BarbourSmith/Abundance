// Before a Part tag's name, which could be the same as a material or a tag
const PART = "part:";

/** The name of the part a view tag stands for, or null for any other tag. */
export const partOfTag = (tag) =>
  tag.startsWith(PART) ? tag.slice(PART.length) : null;

/**
 * What a node can be shown or hidden by: its tags, with the material a Part
 * tag adds, and the names of the parts it was tagged as.
 * @param {AbundanceLeaf|AbundanceBranch} node
 * @returns {string[]}
 */
export function viewTagsOf(node) {
  const parts = Array.isArray(node.bom) ? node.bom.flat() : [];
  return [
    ...(node.tags || []),
    ...parts
      .filter((item) => item?.BOMitemName)
      .map((item) => PART + item.BOMitemName),
  ].filter(Boolean);
}

/**
 * Leaves out the parts and assemblies with a tag that isn't active. The ones
 * without tags always stay.
 * @param {AbundanceLeaf|AbundanceBranch} geometry - The geometry tree to filter
 * @param {Set<string>} activeTags - The view tags (viewTagsOf) that are shown
 * @returns {AbundanceLeaf|AbundanceBranch|null} null if nothing is left
 */
export function filterGeometryByTags(geometry, activeTags) {
  if (!geometry) return null;
  if (viewTagsOf(geometry).some((tag) => !activeTags.has(tag))) return null;
  if (!Array.isArray(geometry.geometry)) return geometry;

  const shown = geometry.geometry
    .map((child) => filterGeometryByTags(child, activeTags))
    .filter((child) => child !== null);
  return shown.length > 0 ? { ...geometry, geometry: shown } : null;
}
