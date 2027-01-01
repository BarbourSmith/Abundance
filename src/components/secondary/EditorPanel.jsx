import React, { useEffect, useReducer, useRef } from "react";
import { useRendering } from "../../contexts/index.js";
import { unitsBadge } from "../../js/unitsBadge.js";
import MenuIcon from "../icons/MenuIcons.jsx";
import "../../styles/RunPanel.css";
import "../../styles/EditorPanel.css";

/**
 * The editor's panel beside the 3D view, or under it on a phone: a tab for the
 * selected atom and one for the parts list. Searching for a molecule to add
 * takes the place of both.
 * @prop {{pane: object, shown: boolean, tab: string}} panel - From
 *   useEditorPanel
 * @prop {(menu: string) => void} setExpandedMenu
 * @prop {object} activeAtom
 * @prop {React.ReactNode} children - What the open tab shows
 */
export default function EditorPanel({
  panel: { pane, shown, tab },
  setExpandedMenu,
  activeAtom,
  children,
}) {
  const { outdatedMesh } = useRendering();
  const bodyRef = useRef(null);
  // Another atom's controls start at the top
  useEffect(() => {
    bodyRef.current.scrollTop = 0;
  }, [activeAtom]);
  // Fabricate's title follows the part that was clicked
  const [, update] = useReducer((n) => n + 1, 0);
  useEffect(() => activeAtom?.onChanged?.(update), [activeAtom]);
  const badge = unitsBadge(activeAtom);
  const tabButton = (id, label) => (
    <button
      id={`editor-tab-${id}`}
      type="button"
      role="tab"
      aria-selected={tab === id}
      aria-controls="editor-tab-content"
      onClick={() => setExpandedMenu(id)}
    >
      {label}
    </button>
  );

  return (
    <aside
      id="atom-create-params-panel"
      className={`editor-panel${pane.docked ? " is-docked" : ""}${
        outdatedMesh ? " is-outdated" : ""
      }`}
      style={{ width: pane.width, height: pane.height }}
      hidden={!shown}
      aria-label="Controls"
    >
      <div className="editor-panel-bubble">
        {tab === "git-search" ? (
          <div key="search" className="editor-search-title">
            <h2>Add a GitHub molecule</h2>
            <button
              type="button"
              aria-label="Close the search"
              title="Close the search (Alt)"
              onClick={() => setExpandedMenu("params")}
            >
              <MenuIcon name="close" size={16} />
            </button>
          </div>
        ) : (
          <div
            key="tabs"
            className="editor-tabs"
            role="tablist"
            aria-label="Controls"
          >
            {tabButton(
              "params",
              <>
                <span className="editor-tab-name">
                  {activeAtom?.panelTitle || activeAtom?.name || "Controls"}
                </span>
                {badge && (
                  <span className="scp-badge" title={badge.title}>
                    {badge.label}
                  </span>
                )}
              </>,
            )}
            {tabButton("bom", "Parts List")}
          </div>
        )}
        <div
          key={tab}
          ref={bodyRef}
          id="editor-tab-content"
          className="editor-panel-body"
          role={tab === "git-search" ? undefined : "tabpanel"}
          aria-labelledby={
            tab === "git-search" ? undefined : `editor-tab-${tab}`
          }
        >
          {children}
        </div>
      </div>
    </aside>
  );
}
