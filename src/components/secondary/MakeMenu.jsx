import React, { useEffect, useRef, useState } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel.jsx";
import { useControls } from "../../hooks/useControls";
import { useMeasuredParts } from "../../hooks/useMeasuredParts.js";
import { useAppState } from "../../contexts/index.js";

/**
 * Run mode's "Make it": what to buy, what to cut and print with the
 * files for it, and how to put it together.
 * @prop {boolean} isOwner - Also shows what only the project's owner can fix
 * @prop {string} readme - Used when the design has no readme of its own
 * @prop {string} [startAt] - The kind of parts ("Buy", "Cut") to open at
 */
export default function MakeMenu({ id, isOwner, readme = "", startAt }) {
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
      // The other tabs have no files, so they show the model
      project.stopPreview();
    };
  }, [project]);

  const listRef = useRef(null);
  useEffect(() => {
    if (!startAt) return;
    [...listRef.current.querySelectorAll(".scp-heading")]
      .find((heading) => heading.textContent.startsWith(startAt))
      ?.closest(".scp-section")
      .scrollIntoView({ block: "start" });
  }, [startAt]);

  return (
    <div ref={listRef}>
      <SimpleControlPanel
        embedded
        controls={controls}
        id={id}
        activeAtom={project}
      />
    </div>
  );
}
