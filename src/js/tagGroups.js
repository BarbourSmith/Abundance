import { isLeaf } from "../worker/util";

/** @typedef {{tag: string, depth: number, shared: boolean}} TagEntry */

const byName = new Intl.Collator("en", { numeric: true }).compare;

const isSubset = (a, b) => a.size <= b.size && [...a].every((x) => b.has(x));
const isDisjoint = (a, b) => ![...a].some((x) => b.has(x));

/**
 * Finds which parts each tag covers (a tag on an assembly covers every part in
 * it), and which other tags are on the assemblies around it.
 */
function collectTags(geometry) {
  const tags = new Map();
  let partCount = 0;

  const visit = (node, outerTags) => {
    const ownTags = node.tags || [];
    ownTags.forEach((tag) => {
      if (!tags.has(tag))
        tags.set(tag, { parts: new Set(), around: new Set() });
      outerTags.forEach((outer) => tags.get(tag).around.add(outer));
    });

    const activeTags = new Set([...outerTags, ...ownTags]);
    if (isLeaf(node) || node.geometry.length === 0) {
      const part = partCount++;
      activeTags.forEach((tag) => tags.get(tag).parts.add(part));
    } else {
      node.geometry.forEach((child) => visit(child, activeTags));
    }
  };
  visit(geometry, new Set());
  return tags;
}

/**
 * Lists the tags in a geometry so related ones sit together. Each tag goes
 * under the smallest tag covering all of its parts, and siblings are in name
 * order. Tags scattered through separate groups, like "screws", come last and
 * are marked `shared`, unless one tag covers all those groups.
 * @param {object} geometry An abundance object
 * @returns {TagEntry[]} The tags in display order
 */
export function groupTags(geometry) {
  const tags = collectTags(geometry);
  const names = [...tags.keys()].sort(byName);
  const parts = (tag) => tags.get(tag).parts;

  // A tag is scattered if it's partly inside two groups with no parts in common.
  const scattered = new Set(
    names.filter((tag) => {
      const groups = [...tags.get(tag).around].filter(
        (group) =>
          !isSubset(parts(tag), parts(group)) &&
          !isSubset(parts(group), parts(tag)),
      );
      return groups.some((a) =>
        groups.some((b) => isDisjoint(parts(a), parts(b))),
      );
    }),
  );

  const children = new Map();
  names.forEach((tag) => {
    const [parent] = names
      .filter(
        (other) =>
          parts(other).size > parts(tag).size &&
          isSubset(parts(tag), parts(other)) &&
          // Keeps a group from moving under a tag like "screws" or "wood" that
          // happens to cover it.
          (scattered.has(tag) || !scattered.has(other)),
      )
      .sort((a, b) => parts(a).size - parts(b).size);
    children.set(parent, [...(children.get(parent) || []), tag]);
  });

  const list = (tag, depth, shared) => [
    { tag, depth, shared },
    ...(children.get(tag) || []).flatMap((c) => list(c, depth + 1, shared)),
  ];
  const roots = children.get(undefined) || [];
  return [
    ...roots.filter((t) => !scattered.has(t)).flatMap((t) => list(t, 0, false)),
    ...roots.filter((t) => scattered.has(t)).flatMap((t) => list(t, 0, true)),
  ];
}
