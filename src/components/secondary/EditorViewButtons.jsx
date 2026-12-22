import React from "react";
import { useRendering } from "../../contexts/index.js";
import GlobalVariables from "../../js/globalvariables.js";
import { ViewButton, ViewOptions } from "./RunViewButtons.jsx";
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

  return (
    <>
      <div className="editor-view-options" style={{ bottom: dockHeight }}>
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
        <ViewButton
          className="run-panel-toggle editor-panel-toggle"
          icon={panel.shown ? "panelClose" : "panelOpen"}
          label={panel.shown ? "Hide panel" : "Show panel"}
          aria-expanded={panel.shown}
          onClick={panel.toggle}
        />
      )}
    </>
  );
}
