import { sectionTitle } from "./BOM.js";

/**
 * The section of the parts list a file is for, such as "Cut from 18 mm
 * plywood": the one its Pick Parts atom takes parts from. null when there is
 * no such atom, or it has parts of several sections.
 * @param {object} atom - An Export or Gcode atom
 * @returns {string|null}
 */
export function sectionPickedFor(atom) {
  const found = new Set();
  const seen = new Set();
  const visit = (source) => {
    if (!source || seen.has(source)) return;
    seen.add(source);
    if (source.atomType === "PickParts") {
      const picked = source.byName
        ? source.namedPart
        : source.isGroupChosen && source;
      if (picked) found.add(sectionTitle(picked));
      return;
    }
    source.inputs?.forEach((input) =>
      input.connectors.forEach((wire) =>
        visit(wire.attachmentPoint1?.parentMolecule),
      ),
    );
  };
  visit(atom);
  return found.size === 1 ? [...found][0] : null;
}
