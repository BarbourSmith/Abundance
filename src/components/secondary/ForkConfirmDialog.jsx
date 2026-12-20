import React from "react";
import AppWindow from "./AppWindow.jsx";

/** Asks before copying someone else's project (forking it on GitHub). */
export default function ForkConfirmDialog({
  onClose,
  onConfirm,
  projectName,
  projectOwner,
}) {
  return (
    <AppWindow id="fork-dialog" title="Make a copy" onClose={onClose} compact>
      <div className="app-window-main">
        <div className="app-window-body">
          <p>
            Copy <strong>{projectName}</strong> by {projectOwner} to your GitHub
            account, so you can change it. The original stays as it is.
          </p>
        </div>
        <div className="app-window-foot">
          <button type="button" className="app-window-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="app-window-button app-window-button-primary"
            data-autofocus
            onClick={onConfirm}
          >
            Make a copy
          </button>
        </div>
      </div>
    </AppWindow>
  );
}
