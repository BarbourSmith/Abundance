import React from "react";
import { useNavigate } from "react-router-dom";
import AppWindow from "./AppWindow.jsx";

function DuplicateCompleteDialog({
  onClose,
  beforeOpening,
  newProjectName,
  newProjectOwner,
  newProjectRepoName,
}) {
  const navigate = useNavigate();

  const handleNavigateToNew = async () => {
    onClose();
    // Opening it reloads the page, which drops edits made while it was copied
    if (!(await beforeOpening())) return;
    navigate(`/${newProjectOwner}/${newProjectRepoName}`);
    // Reload the page to load the new project
    window.location.reload();
  };

  return (
    <AppWindow
      id="duplicate-complete"
      title="Project duplicated"
      onClose={onClose}
      compact
    >
      <div className="app-window-main">
        <div className="app-window-body">
          <p>
            Your project has been duplicated as{" "}
            <strong>{newProjectName}</strong>.
          </p>
          <p className="app-window-note">
            Would you like to open the new project or stay in the current one?
          </p>
        </div>
        <div className="app-window-foot">
          <button type="button" className="app-window-button" onClick={onClose}>
            Stay here
          </button>
          <button
            type="button"
            className="app-window-button app-window-button-primary"
            data-autofocus
            onClick={handleNavigateToNew}
          >
            Open new project
          </button>
        </div>
      </div>
    </AppWindow>
  );
}

export default DuplicateCompleteDialog;
