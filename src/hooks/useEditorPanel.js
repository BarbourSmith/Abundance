import { useEffect, useRef } from "react";
import { editorPanelPane } from "../js/editorLayout.js";
import { useViewExpanded } from "./useViewExpanded.js";

/**
 * Where the editor's panel goes and what's open in it.
 * @param {{width: number, height: number}} windowSize
 * @param {number} dockHeight - From panelDockHeight
 * @param {"params"|"bom"|"git-search"|"none"} expandedMenu
 * @param {(menu: string) => void} setExpandedMenu
 * @returns {{pane: object, shown: boolean, tab: string, toggle: function}}
 */
export function useEditorPanel(
  windowSize,
  dockHeight,
  expandedMenu,
  setExpandedMenu,
) {
  const expanded = useViewExpanded();
  // What to open again after hiding the panel
  const last = useRef("params");
  useEffect(() => {
    if (expandedMenu === "params" || expandedMenu === "bom") {
      last.current = expandedMenu;
    }
  }, [expandedMenu]);

  // Under the 3D view it has a place of its own, so it's always there
  const shown = dockHeight > 0 || expandedMenu !== "none";
  return {
    pane: editorPanelPane(windowSize, expanded, dockHeight, shown),
    shown,
    tab: expandedMenu === "none" ? last.current : expandedMenu,
    toggle: () => setExpandedMenu(shown ? "none" : last.current),
  };
}
