import React, { useEffect, useState } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel.jsx";
import MenuIcon from "../icons/MenuIcons.jsx";
import { useControls } from "../../hooks/useControls";
import { useMeasuredParts } from "../../hooks/useMeasuredParts.js";
import { useAppState } from "../../contexts/index.js";

const ListIcon = ({ size = 20 }) => (
  <span style={{ display: "flex", color: "var(--control-text-muted)" }}>
    <MenuIcon name="list" size={size} />
  </span>
);

/**
 * Run mode's "Make it" panel: what to buy, what to cut and print with the
 * files for it, and how to put it together.
 * @prop {boolean} isOwner - Also shows what only the project's owner can fix
 * @prop {string} readme - Used when the design has no readme of its own
 */
export default function MakeMenu({
  id,
  isOwner,
  readme = "",
  contentCollapsed,
  setContentCollapsed,
  position,
  collapsedOffset,
  closeMenu,
}) {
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
  useMeasuredParts(project, !contentCollapsed, refresh);

  // Files wait for other atoms, which don't tell this panel when they change
  useEffect(() => {
    if (!project) return;
    let timer;
    const onChange = ({ detail }) => {
      const { exportList, gcodeList } = project.collectExportAndGcodeAtoms();
      const isFile = [...exportList, ...gcodeList].some(
        (atom) => atom.uniqueID === detail.uniqueID,
      );
      if (!isFile) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 50);
    };
    window.addEventListener("observable-entity-changed", onChange);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("observable-entity-changed", onChange);
      // "Change it" has no files, so it shows the model
      project.stopPreview();
    };
  }, [project]);

  return (
    <SimpleControlPanel
      controls={controls}
      id={id}
      position={position}
      title="Make it"
      initialCollapsed={true}
      minWidth={300}
      maxHeight={window.innerHeight / 1.5}
      collapsedIcon={ListIcon}
      collapsedOffset={collapsedOffset}
      contentCollapsed={contentCollapsed}
      setContentCollapsed={setContentCollapsed}
      closeMenu={closeMenu}
      activeAtom={project}
    />
  );
}
