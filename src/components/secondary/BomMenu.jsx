import React, { useEffect, useState } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel";
import { useControls } from "../../hooks/useControls";
import { useFileChanges } from "../../hooks/useFileChanges.js";
import { useMeasuredParts } from "../../hooks/useMeasuredParts.js";
import { useAppState } from "../../contexts/index.js";
import GlobalVariables from "../../js/globalvariables.js";

/** Show the selected atom again, or the open molecule. */
function showSelected() {
  const open = GlobalVariables.currentMolecule;
  const selected = open?.nodesOnTheScreen.find((atom) => atom.selected);
  (selected ?? open)?.sendToRender();
}

/**
 * The parts list of the open molecule, in the editor's panel. In Fabricate,
 * each material has its files to download.
 */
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
  const project = fabrication?.parent ?? null;
  const [changed, setChanged] = useState(0);
  const refresh = () => setChanged((count) => count + 1);
  let bomParams = {};

  if (activeAtom?.atomType == "Molecule") {
    bomParams = project
      ? project.createFilesParams(refresh, {
          noFile:
            "No file yet. Connect an Export or Gcode atom to these parts.",
        })
      : activeAtom.createBom(refresh);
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
    project,
    changed,
    // The other panels also ask the molecule to call them back, and it only
    // calls the last one, so `changed` can miss a new list
    activeAtom?.compiledBom,
    activeAtom?.measuredParts,
  ]);

  useMeasuredParts(activeAtom, true, refresh);

  // Clicking an atom shows it in place of a previewed file
  useEffect(() => project?.forgetPreview(), [project, shown]);
  useFileChanges(project, refresh, () => {
    if (!project.previewedFile()) return;
    project.forgetPreview();
    if (GlobalVariables.topLevelMolecule === project) showSelected();
  });

  return (
    <SimpleControlPanel embedded id="atom-bom-panel" controls={controls} />
  );
}
