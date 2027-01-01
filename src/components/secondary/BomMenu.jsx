import React, { useState } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel";
import { useControls } from "../../hooks/useControls";
import { useMeasuredParts } from "../../hooks/useMeasuredParts.js";
import { useAppState } from "../../contexts/index.js";
import GlobalVariables from "../../js/globalvariables.js";

/** The parts list of the open molecule, in the editor's panel. */
export default function BomMenu() {
  const { activeAtom: shown } = useAppState();
  // Another atom has no list, so it's the open molecule's
  const activeAtom =
    shown?.atomType === "Molecule" ? shown : GlobalVariables.currentMolecule;
  const [changed, setChanged] = useState(0);
  const refresh = () => setChanged((count) => count + 1);
  let bomParams = {};

  if (activeAtom?.atomType == "Molecule") {
    bomParams = activeAtom.createBom(refresh);
    if (Object.keys(bomParams).length === 0) {
      bomParams.nothing = {
        type: "note",
        value: `${activeAtom.name} has no tagged parts yet.`,
      };
    }
  }
  const [, , { controls }] = useControls(bomParams, [
    activeAtom,
    changed,
    // The other panels also ask the molecule to call them back, and it only
    // calls the last one, so `changed` can miss a new list
    activeAtom?.compiledBom,
    activeAtom?.measuredParts,
  ]);

  useMeasuredParts(activeAtom, true, refresh);

  return (
    <SimpleControlPanel embedded id="atom-bom-panel" controls={controls} />
  );
}
