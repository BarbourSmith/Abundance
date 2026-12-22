import React, { useState } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel";
import { useControls } from "../../hooks/useControls";
import { useMeasuredParts } from "../../hooks/useMeasuredParts.js";
import { useAppState } from "../../contexts/index.js";
import GlobalVariables from "../../js/globalvariables.js";

/** The parts list of the open molecule, in the editor's panel. */
export default function BomMenu() {
  const { activeAtom: shown } = useAppState();
  // On the Fabrication canvas it is always the list of the project
  const fabrication = [shown, shown?.parent].find(
    (atom) => atom?.isFabrication,
  );
  // Another atom has no list, so it's the open molecule's
  const activeAtom =
    fabrication?.parent ??
    (shown?.atomType === "Molecule" ? shown : GlobalVariables.currentMolecule);
  const [inputChanged, setInputChanged] = useState("");
  let bomParams = {};

  if (activeAtom?.atomType == "Molecule") {
    bomParams = activeAtom.createBom(setInputChanged);
    if (Object.keys(bomParams).length === 0) {
      bomParams.nothing = {
        type: "note",
        value: `${activeAtom.name} has no tagged parts yet.`,
      };
    }
  }
  const [
    values,
    setControlValue,
    { controls, registerControl, removeControl },
  ] = useControls(bomParams, [
    activeAtom,
    inputChanged,
    // The other panels also ask the molecule to call them back, and it only
    // calls the last one, so inputChanged can miss a new list
    activeAtom?.compiledBom,
    activeAtom?.measuredParts,
  ]);

  useMeasuredParts(activeAtom, true, setInputChanged);

  return (
    <SimpleControlPanel embedded id="atom-bom-panel" controls={controls} />
  );
}
