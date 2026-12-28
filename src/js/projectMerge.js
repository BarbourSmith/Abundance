/**
 * Three-way merge of Abundance project files (project.abundance).
 *
 * Git merges project.abundance line by line, so two unrelated edits on nearby
 * lines conflict. This merges the JSON structurally instead: atoms are matched
 * by uniqueID, inputs by name, and connectors by their endpoints. A conflict is
 * only reported when the same value was changed differently on both sides.
 */

import { ITEM_FIELDS } from "./BOM.js";

const ID_FIELDS = ["uniqueID", "ap1ID", "ap2ID"];

// Structural keys left out of the conflict labels shown to users
const UNLABELED_KEYS = ["allAtoms", "allConnectors", "ioValues", "ioValue"];

// An atom's position in the node editor. Moving the same atom on both sides
// doesn't change the design, so it isn't a conflict: head's position wins.
const LAYOUT_KEYS = ["x", "y"];

// What atoms save as several fields that only make sense together: the first,
// and the ones that go with it
const FIELD_GROUPS = [
  ["placements", "placementsVersion", "placedParts", "placedSizes"],
  ["orientations", "orientationsForHashed"],
];

// The version of the file format each side was saved in. The newest wins.
const VERSION_KEYS = ["filetypeVersion", "fileTypeVersion"];

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** JSON.stringify with sorted keys, so key order doesn't affect equality */
function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return value === undefined ? "undefined" : JSON.stringify(value);
}

const deepEqual = (a, b) => stableStringify(a) === stableStringify(b);

/** Identity of an array element, or null if it has none */
function elementKey(item) {
  if (!isPlainObject(item)) return null;
  if (item.uniqueID !== undefined) return `id:${item.uniqueID}`;
  if (item.ap1ID !== undefined && item.ap2ID !== undefined) {
    return `connector:${stableStringify(item)}`;
  }
  if (typeof item.name === "string") return `name:${item.name}`;
  return null;
}

/** Map of key -> element, or null if the array can't be merged by key */
function keyArray(array) {
  if (array === undefined) return new Map();
  if (!Array.isArray(array)) return null;
  const map = new Map();
  for (const item of array) {
    const key = elementKey(item);
    if (key === null || map.has(key)) return null;
    map.set(key, item);
  }
  return map;
}

function elementLabel(item, key) {
  if (!isPlainObject(item)) return key;
  if (item.ap1ID !== undefined) {
    return `connection ${item.ap1ID} → ${item.ap2ID} (${item.ap2Name})`;
  }
  if (item.name && item.atomType && item.name !== item.atomType) {
    return `${item.name} (${item.atomType})`;
  }
  return item.name || item.atomType || key;
}

/** Notes that both sides changed something, and returns the side to use. */
function resolve(id, labels, base, main, head, context) {
  context.conflicts.push({ id, label: labels.join(" › "), base, main, head });
  return context.resolutions[id] === "main" ? "main" : "head";
}

/** An input's value as the user set it: what they typed, if an equation. */
const setValue = (io) =>
  typeof io?.currentEquation === "string" && io.currentEquation.trim() !== ""
    ? io.currentEquation
    : io?.ioValue;

/** Merges an input, whose value and equation are one thing to the user. */
function mergeInput(base, main, head, path, labels, context) {
  const [was, mine, theirs] = [base, main, head].map(setValue);
  // The same equation can have come to something else
  if (deepEqual(mine, theirs)) return head;
  const id = [...path, "ioValue"].join("/");
  const side = resolve(id, labels, was, mine, theirs, context);
  return side === "main" ? main : head;
}

/** Merges fields of an atom that go together. Returns them in an object. */
function mergeGroup(fields, base, main, head, path, labels, context) {
  const [was, mine, theirs] = [base, main, head].map((atom) =>
    Object.fromEntries(
      fields
        .filter((field) => atom?.[field] !== undefined)
        .map((field) => [field, atom[field]]),
    ),
  );
  if (deepEqual(was, theirs)) return mine;
  const [first] = fields;
  if (deepEqual(was, mine) || deepEqual(mine[first], theirs[first])) {
    return theirs;
  }
  const side = resolve(
    [...path, first].join("/"),
    [...labels, first],
    was[first],
    mine[first],
    theirs[first],
    context,
  );
  return side === "main" ? mine : theirs;
}

/**
 * Merges a Part's entry for the parts list. It's a copy of the inputs, so it
 * follows what they were merged to and only asks about what they don't have.
 */
function mergeItem(base, main, head, merged, path, labels, context) {
  const own = { ...context, conflicts: [] };
  const item = merge3(
    base?.BOMitem,
    main.BOMitem,
    head.BOMitem,
    [...path, "BOMitem"],
    [...labels, "BOMitem"],
    own,
  );
  const inputs = new Map();
  for (const side of [main, head]) {
    side.ioValues?.forEach(({ name }) => inputs.set(ITEM_FIELDS[name], name));
  }
  const settled = {};
  for (const conflict of own.conflicts) {
    const field = conflict.id.split("/").at(-1);
    if (!inputs.has(field)) {
      context.conflicts.push(conflict);
      continue;
    }
    const input = merged.ioValues?.find(
      ({ name }) => name === inputs.get(field),
    );
    if (input?.ioValue != null) settled[field] = input.ioValue;
  }
  return isPlainObject(item) ? { ...item, ...settled } : item;
}

const chainKey = ({ madeBy, material }) => `${madeBy}|${material}`;

/** Merges the Fabrication canvas's notes of which materials have a row. */
function mergeChains(base = [], main = [], head = []) {
  const [was, mine, theirs] = [base, main, head].map(
    (chains) => new Map(chains.map((chain) => [chainKey(chain), chain])),
  );
  return [...new Map([...mine, ...theirs])]
    .filter(([key]) => (mine.has(key) && theirs.has(key)) || !was.has(key))
    .map(([key]) =>
      mine.has(key) && deepEqual(was.get(key), theirs.get(key))
        ? mine.get(key)
        : (theirs.get(key) ?? mine.get(key)),
    );
}

function merge3(base, main, head, path, labels, context) {
  if (deepEqual(main, head)) return main;
  if (deepEqual(base, main)) return head;
  if (deepEqual(base, head)) return main;

  if (isPlainObject(main) && isPlainObject(head)) {
    if ("ioValue" in main && "ioValue" in head) {
      return mergeInput(base, main, head, path, labels, context);
    }
    const baseObject = isPlainObject(base) ? base : {};
    const result = {};
    const keys = [...Object.keys(main)];
    for (const key of Object.keys(head)) {
      if (!keys.includes(key)) keys.push(key);
    }
    const isAtom = "atomType" in main || "atomType" in head;
    const groups = isAtom
      ? FIELD_GROUPS.filter(([first]) => keys.includes(first))
      : [];
    const separately = new Set(groups.flat());
    const hasInputs = isAtom && main.ioValues && head.ioValues;
    if (hasInputs && main.BOMitem && head.BOMitem) separately.add("BOMitem");
    if (main.isFabrication && head.isFabrication) separately.add("chains");
    for (const key of keys) {
      if (separately.has(key)) continue;
      if (VERSION_KEYS.includes(key)) {
        result[key] = Math.max(main[key] ?? 1, head[key] ?? 1);
        continue;
      }
      const value =
        isAtom && LAYOUT_KEYS.includes(key)
          ? deepEqual(baseObject[key], head[key])
            ? main[key]
            : head[key]
          : merge3(
              baseObject[key],
              main[key],
              head[key],
              [...path, key],
              UNLABELED_KEYS.includes(key) ? labels : [...labels, key],
              context,
            );
      if (value !== undefined) result[key] = value;
    }
    for (const fields of groups) {
      Object.assign(
        result,
        mergeGroup(fields, baseObject, main, head, path, labels, context),
      );
    }
    if (separately.has("BOMitem")) {
      result.BOMitem = mergeItem(
        baseObject,
        main,
        head,
        result,
        path,
        labels,
        context,
      );
    }
    if (separately.has("chains")) {
      result.chains = mergeChains(baseObject.chains, main.chains, head.chains);
    }
    return result;
  }

  if (Array.isArray(main) && Array.isArray(head)) {
    const baseMap = keyArray(Array.isArray(base) ? base : undefined);
    const mainMap = keyArray(main);
    const headMap = keyArray(head);
    if (baseMap && mainMap && headMap) {
      const keys = [...mainMap.keys()];
      for (const key of headMap.keys()) {
        if (!mainMap.has(key)) keys.push(key);
      }
      const result = [];
      for (const key of keys) {
        const item = mainMap.get(key) ?? headMap.get(key) ?? baseMap.get(key);
        const value = merge3(
          baseMap.get(key),
          mainMap.get(key),
          headMap.get(key),
          [...path, key],
          [...labels, elementLabel(item, key)],
          context,
        );
        if (value !== undefined) result.push(value);
      }
      return result;
    }
  }

  // Changed differently on both sides
  const side = resolve(path.join("/"), labels, base, main, head, context);
  return side === "main" ? main : head;
}

/** A Fabrication canvas's note of a material's row, with fn applied to IDs */
function mapChainIds(chain, fn) {
  let { made } = chain;
  try {
    // As Fabrication.signature() writes it: each atom, what it's wired to and
    // what is wired to it
    made = JSON.stringify(
      JSON.parse(made).map((entry) => {
        if (!entry) return entry;
        const [atom, ...wires] = entry;
        visitIdFields(atom, fn);
        return [atom, ...wires.map((ids) => ids.map((id) => id && fn(id)))];
      }),
    );
  } catch {
    // Without it the row counts as changed by the user, and is kept
  }
  return { ...chain, atoms: chain.atoms.map(fn), made };
}

/** Applies fn to every atom ID reference in a project, recursively */
function visitIdFields(node, fn) {
  if (Array.isArray(node)) {
    node.forEach((item) => visitIdFields(item, fn));
  } else if (isPlainObject(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (ID_FIELDS.includes(key) && typeof value === "string") {
        node[key] = fn(value);
      } else if (key === "chains" && node.isFabrication) {
        node.chains = value.map((chain) => mapChainIds(chain, fn));
      } else {
        visitIdFields(value, fn);
      }
    }
  }
}

/** Map of uniqueID -> object for every object with a uniqueID */
function collectIds(node, map = new Map()) {
  if (Array.isArray(node)) {
    node.forEach((item) => collectIds(item, map));
  } else if (isPlainObject(node)) {
    if (typeof node.uniqueID === "string") map.set(node.uniqueID, node);
    Object.values(node).forEach((value) => collectIds(value, map));
  }
  return map;
}

const idNumber = (id) => {
  const match = /^id-(\d+)$/.exec(id);
  return match ? parseInt(match[1], 10) : 0;
};

/**
 * IDs come from a counter, so both sides can create different atoms with the
 * same ID. Renumbers those atoms on the head side so they don't get mixed up.
 * Returns a renumbered copy of head.
 */
function renumberCollidingIds(base, main, head) {
  const baseIds = collectIds(base);
  const mainIds = collectIds(main);
  const headIds = collectIds(head);

  let nextId =
    Math.max(
      0,
      ...[...baseIds.keys(), ...mainIds.keys(), ...headIds.keys()].map(
        idNumber,
      ),
    ) + 1;

  const remap = new Map();
  for (const [id, headObject] of headIds) {
    if (baseIds.has(id) || !mainIds.has(id)) continue;
    if (deepEqual(mainIds.get(id), headObject)) continue;
    remap.set(id, `id-${nextId++}`);
  }
  if (remap.size === 0) return head;

  const renumbered = structuredClone(head);
  visitIdFields(renumbered, (id) => remap.get(id) ?? id);
  return renumbered;
}

const fabricationOf = (project) =>
  project?.allAtoms?.find?.((atom) => atom.isFabrication);

/**
 * A project has one Fabrication canvas, with a row for each material. If both
 * sides made it, or a row for the same material, they made the same thing
 * under different IDs. Gives head's the IDs they have in main, so that they
 * are merged rather than both kept. Returns a changed copy of head.
 */
function matchFabrication(base, main, head) {
  const [was, mine] = [base, main].map(fabricationOf);
  if (!mine || !fabricationOf(head)) return head;
  const result = structuredClone(head);
  const theirs = fabricationOf(result);

  const byId = (molecule) =>
    new Map(molecule.allAtoms?.map((atom) => [atom.uniqueID, atom]));
  const [myAtoms, theirAtoms] = [mine, theirs].map(byId);
  const ids = new Map();
  if (!was) {
    ids.set(theirs.uniqueID, mine.uniqueID);
    const [myStart, theirStart] = [mine, theirs].map(({ allAtoms }) =>
      allAtoms?.find(({ atomType }) => atomType === "FinishedDesign"),
    );
    if (myStart && theirStart) ids.set(theirStart.uniqueID, myStart.uniqueID);
  }

  const old = new Set((was?.chains ?? []).map(chainKey));
  const myChains = new Map(
    (mine.chains ?? []).map((chain) => [chainKey(chain), chain]),
  );
  const rowOf = (atoms, chain) =>
    chain.atoms.map((id) => atoms.get(id)).filter(Boolean);
  // Where the rows only head has can go without covering one of main's
  let nextY = Math.max(
    0,
    ...[...myAtoms.values()]
      .filter(({ atomType }) => atomType !== "FinishedDesign")
      .map(({ y }) => y || 0),
  );
  for (const chain of theirs.chains ?? []) {
    if (old.has(chainKey(chain))) continue;
    const same = myChains.get(chainKey(chain));
    if (!same) {
      nextY += 0.2;
      const row = rowOf(theirAtoms, chain);
      const top = Math.min(...row.map(({ y }) => y));
      row.forEach((atom) => {
        atom.y += nextY - top;
      });
      continue;
    }
    const typesOf = (atoms, { atoms: row }) =>
      row.map((id) => atoms.get(id)?.atomType ?? "gone").join();
    if (typesOf(myAtoms, same) === typesOf(theirAtoms, chain)) {
      chain.atoms.forEach((id, i) => {
        ids.set(id, same.atoms[i]);
        // In the place it has in main, or it could cover another of its rows
        const [mine, theirs] = [myAtoms.get(same.atoms[i]), theirAtoms.get(id)];
        if (mine && theirs) Object.assign(theirs, { x: mine.x, y: mine.y });
      });
    }
  }
  visitIdFields(result, (id) => ids.get(id) ?? id);
  return result;
}

/**
 * Removes connectors left pointing at an atom that the merge deleted
 * (one side deleted the atom while the other wired something to it).
 */
function dropDanglingConnectors(node, deletedIds) {
  if (Array.isArray(node)) {
    node.forEach((item) => dropDanglingConnectors(item, deletedIds));
  } else if (isPlainObject(node)) {
    if (Array.isArray(node.allConnectors)) {
      node.allConnectors = node.allConnectors.filter(
        (connector) =>
          !deletedIds.has(connector.ap1ID) && !deletedIds.has(connector.ap2ID),
      );
    }
    Object.values(node).forEach((value) =>
      dropDanglingConnectors(value, deletedIds),
    );
  }
}

/**
 * Removes input values' currentEquation when it is just a number. Saves add and
 * drop these copies, and loading ignores them (see Atom.deserialize), so they
 * would otherwise look like edits.
 */
function dropNumericEquations(node) {
  if (Array.isArray(node)) {
    node.forEach(dropNumericEquations);
  } else if (isPlainObject(node)) {
    if (
      "ioValue" in node &&
      "currentEquation" in node &&
      Number.isFinite(Number(node.currentEquation))
    ) {
      delete node.currentEquation;
    }
    Object.values(node).forEach(dropNumericEquations);
  }
}

/** A copy of a project without what saving adds and drops on its own. */
export const normalizeProject = (project) => {
  if (project === undefined) return undefined;
  const copy = structuredClone(project);
  dropNumericEquations(copy);
  return copy;
};

/**
 * Three-way merges project.abundance JSON.
 *
 * @param {object|undefined} base - Project at the merge base (undefined if the file is new on both sides)
 * @param {object} main - Project on the branch being merged into
 * @param {object} head - Project on the branch being merged
 * @param {object} [resolutions] - Conflict id -> "main" | "head". Unresolved conflicts take head's value.
 * @returns {{merged: object, conflicts: Array<{id, label, base, main, head}>}}
 */
export function mergeProjects(base, main, head, resolutions = {}) {
  base = normalizeProject(base);
  main = normalizeProject(main);
  head = normalizeProject(head);
  const renumberedHead = matchFabrication(
    base,
    main,
    renumberCollidingIds(base, main, head),
  );
  const context = { conflicts: [], resolutions };
  const merged = merge3(base, main, renumberedHead, [], [], context);

  const mergedIds = collectIds(merged);
  const deletedIds = new Set(
    [
      ...collectIds(base).keys(),
      ...collectIds(main).keys(),
      ...collectIds(renumberedHead).keys(),
    ].filter((id) => !mergedIds.has(id)),
  );
  dropDanglingConnectors(merged, deletedIds);

  return { merged, conflicts: context.conflicts };
}

/** Short display text for one side of a conflict */
export function describeConflictValue(value) {
  if (value === undefined) return "(deleted)";
  if (value === null || typeof value !== "object") return String(value);
  return "(changed)";
}
