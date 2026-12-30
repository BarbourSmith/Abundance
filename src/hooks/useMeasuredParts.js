import { useEffect } from "react";

/**
 * Measures the parts on a molecule's parts list while the list is open, and
 * again when the design changes.
 * @param {object} molecule
 * @param {boolean} isOpen
 * @param {function} onMeasured
 */
export function useMeasuredParts(molecule, isOpen, onMeasured) {
  const parts = molecule?.compiledBom;
  useEffect(() => {
    if (!isOpen || molecule?.atomType !== "Molecule") return;
    molecule.measureParts().then(onMeasured, (err) => {
      console.warn("Couldn't measure the parts on the list:", err);
    });
  }, [molecule, parts, isOpen]);
}
