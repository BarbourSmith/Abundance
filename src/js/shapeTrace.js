/**
 * Finding which parts of a finished model came from one atom.
 *
 * Nothing in a shape says which atom made it, and assemblies cut and move
 * what goes into them. So this follows the atom's solids through the atoms
 * after it: unchanged ones by their geometry, others by their place in the
 * list, which moving, coloring, cutting and assembling keep.
 */
import { isLeaf } from "../worker/util";

/** The solids and drawings in a shape, in order. */
export function leavesOf(shape, leaves = []) {
  if (!shape?.geometry) return leaves;
  if (isLeaf(shape)) leaves.push(shape);
  else shape.geometry.forEach((part) => leavesOf(part, leaves));
  return leaves;
}

/** Where the leaves of a shape at `places` are in what `atom` made of it. */
function followInto(atom, input, places) {
  const after = leavesOf(atom.value);
  const inputs = atom.inputs.map((point) =>
    leavesOf(point.connectors[0]?.attachmentPoint1.parentMolecule.value),
  );
  const index = atom.inputs.indexOf(input);
  const before = inputs[index];
  const total = inputs.reduce((sum, leaves) => sum + leaves.length, 0);

  let offset = null;
  if (after.length === before.length) offset = 0;
  else if (after.length === total) {
    offset = inputs
      .slice(0, index)
      .reduce((sum, leaves) => sum + leaves.length, 0);
  }
  return places.flatMap((place) => {
    const same = after.flatMap(({ geometry }, i) =>
      geometry === before[place].geometry ? [i] : [],
    );
    if (same.length > 0) return same;
    if (offset !== null) return [place + offset];
    return after.length === 1 ? [0] : []; // all fused into one
  });
}

/**
 * The leaves of a molecule's output that came from an atom directly in it.
 * @param {object} atom
 * @param {object} molecule - Computed
 * @returns {Set<object>} Empty if there are none, or it can't be told
 */
export function traceToOutput(atom, molecule) {
  const output = molecule.getOutputAtom();
  const found = new Set();
  const start = leavesOf(atom.value).map((_, place) => place);
  const toFollow = [[atom, start]];
  const seen = new Set();
  while (toFollow.length) {
    const [at, places] = toFollow.pop();
    for (const { attachmentPoint2: input } of at.output?.connectors ?? []) {
      const next = input?.parentMolecule;
      if (!next) continue;
      if (next === output) {
        const leaves = leavesOf(molecule.value);
        places.forEach((place) => leaves[place] && found.add(leaves[place]));
        continue;
      }
      const reached = followInto(next, input, places).filter((place) => {
        const key = `${next.uniqueID} ${place}`;
        return !seen.has(key) && seen.add(key);
      });
      if (reached.length > 0) toFollow.push([next, reached]);
    }
  }
  return found;
}
