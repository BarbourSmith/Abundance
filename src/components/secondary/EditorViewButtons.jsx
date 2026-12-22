import React from "react";
import { useRendering } from "../../contexts/index.js";
import GlobalVariables from "../../js/globalvariables.js";
import MenuIcon from "../icons/MenuIcons.jsx";
import { ViewButton, ViewOptions } from "./RunViewButtons.jsx";
import "../../styles/ExpandViewButton.css";
import "../../styles/EditorPanel.css";

/**
 * The buttons over the editor's 3D view: what it shows, and hiding the panel.
 * @prop {{shown: boolean, toggle: function}} panel - From useEditorPanel
 * @prop {number} dockHeight - Of the panel under the view, 0 if it's beside it
 * @prop {boolean} canSetThumbnail
 */
export default function EditorViewButtons({
  panel,
  dockHeight = 0,
  canSetThumbnail = false,
}) {
  const {
    wireParam,
    setWire,
    showTopLevelWireframe,
    setShowTopLevelWireframe,
  } = useRendering();
  const toggleLabel = panel.shown ? "Hide panel" : "Show panel";

  return (
    <>
      <div
        className={`editor-view-options${dockHeight ? " is-docked" : ""}`}
        style={{ bottom: dockHeight }}
      >
        <ViewOptions>
          <ViewButton
            icon="outputContext"
            label="Output context"
            aria-pressed={wireParam}
            onClick={() => setWire(!wireParam)}
          />
          <ViewButton
            icon="layers"
            label="Top level context"
            aria-pressed={showTopLevelWireframe}
            onClick={() => setShowTopLevelWireframe(!showTopLevelWireframe)}
          />
          {canSetThumbnail && (
            <ViewButton
              icon="camera"
              label="Use this view as the project's picture"
              onClick={() =>
                GlobalVariables.captureHighResScreenshot?.(1000, 1000)
              }
            />
          )}
        </ViewOptions>
      </div>
      {!dockHeight && (
        <button
          type="button"
          className="expand-view-button editor-panel-toggle"
          title={toggleLabel}
          aria-label={toggleLabel}
          aria-expanded={panel.shown}
          // Leave the focus on the canvas, where its keyboard shortcuts work
          onMouseDown={(event) => event.preventDefault()}
          onClick={panel.toggle}
        >
          <MenuIcon name={panel.shown ? "panelClose" : "panelOpen"} size={16} />
        </button>
      )}
    </>
  );
}
