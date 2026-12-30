import React, { useState } from "react";
import AppWindow from "../secondary/AppWindow.jsx";
import "../../styles/ThumbnailDialog.css";

/**
 * ThumbnailDialog Component
 * Displays a screenshot preview and allows user to set it as the default project thumbnail
 */
export default function ThumbnailDialog({
  isOpen,
  imageDataUrl,
  onClose,
  onSetAsThumbnail,
  projectName,
}) {
  const [isLoading, setIsLoading] = useState(false);

  const handleSetAsThumbnail = async () => {
    setIsLoading(true);
    try {
      if (onSetAsThumbnail) {
        await onSetAsThumbnail(imageDataUrl);
      }
    } finally {
      setIsLoading(false);
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <AppWindow
      id="project-thumbnail"
      title="Set the project's picture"
      onClose={onClose}
      single
    >
      <div className="app-window-main">
        <div className="app-window-body">
          <img
            src={imageDataUrl}
            alt="Screenshot preview"
            className="thumbnail-preview-image"
          />
          <p>
            Use this as the picture for{" "}
            <strong>{projectName || "this project"}</strong>?
          </p>
          <p className="app-window-note">
            For another angle, turn the model and take the picture again.
          </p>
        </div>
        <div className="app-window-foot">
          <button
            type="button"
            className="app-window-button"
            data-autofocus
            onClick={onClose}
            disabled={isLoading}
          >
            Cancel
          </button>
          <button
            type="button"
            className="app-window-button app-window-button-primary"
            onClick={handleSetAsThumbnail}
            disabled={isLoading}
          >
            {isLoading ? "Setting..." : "Set picture"}
          </button>
        </div>
      </div>
    </AppWindow>
  );
}
