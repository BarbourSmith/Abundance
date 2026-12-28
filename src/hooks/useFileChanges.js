import { useEffect } from "react";

/**
 * Rebuild a panel with a project's files when one of them changes: they wait
 * for other atoms, and don't tell the panel.
 * @param {object|null} project - The project's top-level molecule, or null
 *   when the panel has no files
 * @param {() => void} refresh
 * @param {() => void} onLeave - Called when the panel stops showing the files
 */
export function useFileChanges(project, refresh, onLeave) {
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
      onLeave();
    };
  }, [project]);
}
