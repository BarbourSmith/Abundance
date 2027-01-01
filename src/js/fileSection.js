import { sectionTitle } from "./BOM.js";

/** The groups of parts a Pick Parts atom takes from. */
function groupsPicked(pick) {
  if (pick.byName) return pick.namedPart ? [pick.namedPart] : [];
  const group = pick.isGroupChosen ? [pick] : [];
  return [...group, ...(pick.added ?? [])];
}

/**
 * The sections of the parts list a file has parts of, such as "Cut from 18 mm
 * plywood": those its Pick Parts atoms take parts from.
 * @param {object} atom - An Export or Gcode atom
 * @returns {string[]}
 */
export function sectionsPickedFor(atom) {
  const found = new Set();
  const seen = new Set();
  const visit = (source) => {
    if (!source || seen.has(source)) return;
    seen.add(source);
    if (source.atomType === "PickParts") {
      groupsPicked(source).forEach((group) => found.add(sectionTitle(group)));
      return;
    }
    source.inputs?.forEach((input) =>
      input.connectors.forEach((wire) =>
        visit(wire.attachmentPoint1?.parentMolecule),
      ),
    );
  };
  visit(atom);
  return [...found];
}

/** The one section a file is for, or null when it has none or several. */
export function sectionPickedFor(atom) {
  const sections = sectionsPickedFor(atom);
  return sections.length === 1 ? sections[0] : null;
}
