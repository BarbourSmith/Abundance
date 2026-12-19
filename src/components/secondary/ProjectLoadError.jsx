import React from "react";
import { Link } from "react-router-dom";
import "../../styles/projectLoadError.css";

/** Covers the page when a project couldn't be opened, with a way to retry. */
function ProjectLoadError({ projectKey, message, onRetry }) {
  return (
    <div className="project-load-error" role="alert">
      <h1>Couldn't open {projectKey}</h1>
      <p>{message}</p>
      <div className="project-load-error-actions">
        <button type="button" onClick={onRetry}>
          Try again
        </button>
        <Link to="/">Back to projects</Link>
      </div>
    </div>
  );
}

export default ProjectLoadError;
