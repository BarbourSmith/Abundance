import { unitAbbreviation } from "./units.js";

/** Flags a GitHub molecule made in other units than the project. */
export function unitsBadge(atom) {
  if (atom?.atomType !== "GitHubMolecule" || !atom.hasUnitMismatch()) {
    return undefined;
  }
  const source = atom.unitsKey;
  const host = atom.getHostUnits();
  return {
    label: unitAbbreviation(source),
    title: atom.scaleToProjectUnits
      ? `This molecule takes inputs in ${source}. Its output is scaled to ${host}.`
      : `This molecule takes inputs in ${source}. Its output is not scaled to ${host}.`,
  };
}
