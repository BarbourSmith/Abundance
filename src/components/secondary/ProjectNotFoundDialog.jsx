import React from "react";
import AppWindow from "./AppWindow.jsx";

/**
 * Dialog component that displays when a user tries to open a project that was not found on GitHub
 * @param {boolean} isOpen - Whether the dialog is visible
 * @param {function} onClose - Callback when user closes the dialog
 * @param {function} onRetry - Callback when user clicks "Try Again"
 * @param {string} projectName - Name of the project that wasn't found
 */
function ProjectNotFoundDialog({ isOpen, onClose, onRetry, projectName }) {
  if (!isOpen) return null;

  return (
    <AppWindow
      id="project-not-found"
      title="Project not found"
      onClose={onClose}
      compact
    >
      <div className="app-window-main">
        <div className="app-window-body">
          <p>
            <strong>{projectName}</strong> couldn't be found on GitHub. Its
            owner may have deleted it or made it private.
          </p>
        </div>
        <div className="app-window-foot">
          <button
            type="button"
            className="app-window-button"
            data-autofocus
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="app-window-button app-window-button-primary"
            onClick={() => {
              onRetry();
              onClose();
            }}
          >
            Try again
          </button>
        </div>
      </div>
    </AppWindow>
  );
}

export default ProjectNotFoundDialog;
