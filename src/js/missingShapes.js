/**
 * Building again the shapes that left the geometry cache.
 *
 * Atoms keep the ids of the shapes they computed, and the shapes themselves
 * are in the CAD worker's cache (IndexedDB), which every tab shares. A shape
 * an atom still names can be deleted: another tab evicting or sweeping it
 * (GeometryProvider.holdProject stops most of that), the browser clearing
 * storage, a "Recompute Project" in another tab. An atom that reads it then
 * fails with "Geometry with ID … not found in cache".
 *
 * The atoms upstream are the recipe for the shape. Every worker operation
 * looks in the cache first and builds what isn't there, so computing again
 * the atoms that made the shape stores it again, and the atoms after them,
 * the one that failed included, compute again as they do after an edit.
 */
import GlobalVariables from "./globalvariables.js";
import { Status } from "../prototypes/observableEntity.js";
import { storedKey } from "../worker/references";

const MISSING_SHAPE = /Geometry with ID ([\s\S]+?) not found in cache/;

// The shapes each atom has had made again since it last computed
const rebuilt = new WeakMap();

/** The id of the shape an error says is missing from the cache, or null. */
export function missingShapeId(error) {
  const message = typeof error === "string" ? error : error?.message;
  if (typeof message !== "string") return null;
  return message.match(MISSING_SHAPE)?.[1] ?? null;
}

/** The ids of the shapes in an atom's result (an assembly of parts). */
function shapeIds(value, into = new Set()) {
  if (!value || typeof value !== "object") return into;
  const stack = [value];
  while (stack.length) {
    const node = stack.pop();
    if (Array.isArray(node?.geometry)) {
      stack.push(...node.geometry);
    } else if (typeof node?.geometry === "string") {
      into.add(node.geometry);
    }
  }
  return into;
}

/** Whether an atom's result names the stored shape `id`. */
function names(value, id) {
  // A moved part names the shape it was moved from
  for (const shape of shapeIds(value)) {
    if (storedKey(shape) === id) return true;
  }
  return false;
}

/**
 * The atoms upstream of `atom` that made the stored shape `id`: their result
 * names it and none of the results they were computed from do. The atoms in
 * between only passed it on: a Move, a Color, a molecule and its Output.
 * @param {object} atom
 * @param {string} id
 * @returns {object[]}
 */
export function shapeMakers(atom, id) {
  const makers = [];
  const seen = new Set([atom]);
  const stack = [...(atom.demandedDependencies?.() ?? [])];
  while (stack.length) {
    const source = stack.pop();
    if (seen.has(source)) continue;
    seen.add(source);
    if (!names(source.value, id)) continue;
    const passedOn = (source.demandedDependencies?.() ?? []).filter(
      (upstream) => names(upstream.value, id),
    );
    if (passedOn.length > 0) {
      stack.push(...passedOn);
    } else {
      makers.push(source);
    }
  }
  return makers;
}

/** Computes `makers` again, to make the shape `id` that `atom` reads. */
function remake(atom, id, makers) {
  console.warn(
    `[${atom.getAtomPath?.() ?? atom.name}] ${id} is no longer in the geometry cache. Computing ${makers
      .map((maker) => maker.getAtomPath?.() ?? maker.name)
      .join(", ")} again to make it.`,
  );
  makers.forEach((maker) => maker.onUpstreamChange());
}

const computing = (maker) => maker.status !== Status.DISABLED;

/**
 * Called when `atom` failed to compute. If the error is a shape missing from
 * the cache, starts the atoms that made it computing again and returns true:
 * `atom` computes again once they are done, and needs no error of its own.
 *
 * A shape is made again once for each atom until the atom computes: if it
 * fails for the same shape again, making it again didn't help, and this
 * returns false to let the error show.
 */
export function rebuildMissingShape(atom, error) {
  const id = missingShapeId(error);
  if (!id) return false;
  const tried = rebuilt.get(atom) ?? new Set();
  if (tried.has(id)) return false;
  const makers = shapeMakers(atom, id).filter(computing);
  if (makers.length === 0) return false;
  tried.add(id);
  rebuilt.set(atom, tried);
  // The shape that failed is seldom the only one gone: whatever deleted it
  // took the others too. Each would fail on its own, one compute of this
  // atom after another, so the rest it reads are checked now (before the
  // atoms after the makers lose their results) and made at once.
  const read = new Set();
  for (const source of atom.demandedDependencies?.() ?? []) {
    shapeIds(source.value, read);
  }
  const others = [...read].filter((other) => storedKey(other) !== id);
  remake(atom, id, makers);
  if (others.length > 0) {
    void remakeMissing(atom, others, tried, new Set(makers));
  }
  return true;
}

/** Makes again those of `ids`, the shapes `atom` reads, that are missing. */
async function remakeMissing(atom, ids, tried, started) {
  let missing;
  try {
    missing = await GlobalVariables.cad.missingShapes(ids, atom.getContext());
  } catch (error) {
    console.warn("Couldn't check the geometry cache for missing shapes", error);
    return;
  }
  for (const id of missing ?? []) {
    if (tried.has(id)) continue;
    const makers = shapeMakers(atom, id).filter(
      (maker) => computing(maker) && !started.has(maker),
    );
    if (makers.length === 0) continue;
    tried.add(id);
    makers.forEach((maker) => started.add(maker));
    remake(atom, id, makers);
  }
}

/** Called when `atom` computed: missing shapes may be made again for it. */
export function computedWithoutMissingShapes(atom) {
  rebuilt.delete(atom);
}
