import React, { useState } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel.jsx";
import { useControls } from "../../hooks/useControls";
import { useFileChanges } from "../../hooks/useFileChanges.js";
import { useMeasuredParts } from "../../hooks/useMeasuredParts.js";
import { useAppState } from "../../contexts/index.js";

/**
 * Run mode's "Make it": what to buy, what to cut and print with the
 * files for it, and how to put it together.
 * @prop {boolean} isOwner - Also shows what only the project's owner can fix
 * @prop {string} readme - Used when the design has no readme of its own
 */
export default function MakeMenu({ id, isOwner, readme = "" }) {
  const { activeAtom, projectLoadCount } = useAppState();
  const project = activeAtom?.atomType === "Molecule" ? activeAtom : null;
  const [changed, setChanged] = useState(0);
  const refresh = () => setChanged((count) => count + 1);

  const ownReadme = project?.compiledReadme
    ?.map((item) => item.readMeText)
    .join("\n\n");
  const params =
    project?.createMakeParams(refresh, {
      isOwner,
      readme: ownReadme || readme,
    }) ?? {};
  const [, , { controls }] = useControls(params, [
    project,
    isOwner,
    changed,
    projectLoadCount,
    project?.compiledBom,
    project?.measuredParts,
    ownReadme || readme,
  ]);
  useMeasuredParts(project, true, refresh);

  // The other tabs have no files, so they show the model
  useFileChanges(project, refresh, () => project.stopPreview());

  return (
    <SimpleControlPanel
      embedded
      controls={controls}
      id={id}
      activeAtom={project}
    />
  );
}
