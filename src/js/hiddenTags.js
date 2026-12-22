/**
 * Which tags and tagged parts (see viewTagsOf) the user hid, by project.
 *
 * Kept apart from the ones that are shown, because a project's tags come and
 * go while it computes. Opening a project makes a new molecule, which shows
 * everything.
 */
const hidden = new WeakMap(); // top-level molecule -> Set of tags

/** @returns {Set<string>} */
export const hiddenTagsOf = (top) => hidden.get(top) ?? new Set();

export function hideTag(top, tag, isHidden) {
  if (!top) return;
  const tags = new Set(hiddenTagsOf(top));
  if (isHidden) tags.add(tag);
  else tags.delete(tag);
  hidden.set(top, tags);
}

/** The tags a project has now, without the hidden ones. */
export const shownTagsOf = (top) => {
  const tags = hiddenTagsOf(top);
  return new Set(
    (top?.projectAvailableTags ?? []).filter((tag) => !tags.has(tag)),
  );
};
