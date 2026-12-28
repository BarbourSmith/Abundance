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
