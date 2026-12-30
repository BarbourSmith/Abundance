import { isNewerFile } from "./fileVersion.js";

/**
 * Atoms in a project file that this version of Abundance can't create, most
 * often because the project was saved by a newer version. Each molecule keeps
 * the saved form of its own (molecule.unknownAtoms) and their wires, and writes
 * them back when it's serialized, so nothing is lost by copying, undoing,
 * recomputing or recovering. Nothing after them can compute, though, so the
 * project isn't saved while it has any.
 */

// Types that were removed on purpose. Older projects still contain them; they
// are left out on load, and don't mean that the app is out of date.
const RETIRED_ATOM_TYPES = new Set([
  "CutList",
  "GeneticAlgorithm",
  "Group",
  "Hull",
  "Join",
  "Step",
  "Stl",
  "Svg",
  "Translate",
  "Union",
  "UploadSVG",
]);

/** Whether a saved atom of a type that can't be created must be kept. */
export function isFromNewerVersion(atomType) {
  return !!atomType && !RETIRED_ATOM_TYPES.has(atomType);
}

/** How many atoms of each unknown type a molecule holds, at any depth. */
export function countUnknownAtoms(molecule, counts = new Map()) {
  for (const { atomType } of molecule?.unknownAtoms ?? []) {
    counts.set(atomType, (counts.get(atomType) ?? 0) + 1);
  }
  for (const atom of molecule?.nodesOnTheScreen ?? []) {
    countUnknownAtoms(atom, counts);
  }
  return counts;
}

/**
 * What to tell the user about a project's unknown atoms, or about a file from
 * a newer version of the app without any, which may hold other things this one
 * would drop. Null if there's nothing to tell.
 */
export function unknownAtomsMessage(molecule) {
  const counts = countUnknownAtoms(molecule);
  if (counts.size === 0) {
    return isNewerFile(molecule)
      ? "This project was saved by a newer version of Abundance. Saving is off so nothing in it is lost. Reload the page to get the latest version."
      : null;
  }
  const types = [...counts].map(([type, n]) => `${type} (${n})`).join(", ");
  return `This project uses atoms that this version of Abundance doesn't have: ${types}. Parts of it can't be built, and saving is off so they aren't lost. Reload the page to get the latest version.`;
}
