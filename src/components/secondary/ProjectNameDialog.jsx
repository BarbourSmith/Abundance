import React, { useState } from "react";
import AppWindow, { Row } from "./AppWindow.jsx";
import { convertToGithubName } from "../../js/projectNameUtils.js";

/** What's wrong with a project name, or null if GitHub will take it. */
function validateProjectName(name) {
  if (!name || name.trim() === "") {
    return "Project name cannot be empty";
  }
  const githubName = convertToGithubName(name);
  if (!/^[a-zA-Z0-9._-]+$/.test(githubName)) {
    return "Project name can only contain letters, numbers, dots, underscores, and hyphens";
  }
  if (githubName.startsWith("-") || githubName.endsWith("-")) {
    return "Project name cannot start or end with a hyphen";
  }
  if (githubName.length > 100) {
    return "Project name must be 100 characters or less";
  }
  return null;
}

/**
 * Asks for a project's new name, to rename or duplicate it.
 * @prop {string} action - The main button's label, e.g. "Rename"
 * @prop {(name: string) => void} onConfirm - Called with the name as GitHub
 *   will have it, spaces replaced
 */
export default function ProjectNameDialog({
  title,
  action,
  initialName,
  onClose,
  onConfirm,
}) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState(null);

  const handleSubmit = (event) => {
    event.preventDefault();
    const problem = validateProjectName(name);
    setError(problem);
    if (!problem) onConfirm(convertToGithubName(name));
  };

  return (
    <AppWindow id="project-name-dialog" title={title} onClose={onClose} compact>
      <form className="app-window-main" onSubmit={handleSubmit}>
        <div className="app-window-body">
          <Row label="New project name" htmlFor="new-project-name" stacked>
            <input
              id="new-project-name"
              type="text"
              autoComplete="off"
              data-autofocus
              value={name}
              placeholder={initialName}
              aria-invalid={error ? true : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
            />
          </Row>
          {error && (
            <div className="app-window-errors" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="app-window-foot">
          <button type="button" className="app-window-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="app-window-button app-window-button-primary"
          >
            {action}
          </button>
        </div>
      </form>
    </AppWindow>
  );
}
