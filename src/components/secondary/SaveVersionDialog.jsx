import React, { useState } from "react";
import AppWindow, { Row } from "./AppWindow.jsx";

/** Asks what to call the version being saved. */
export default function SaveVersionDialog({ onClose, onSave }) {
  const [name, setName] = useState("");
  const [error, setError] = useState(null);

  const handleSubmit = (event) => {
    event.preventDefault();
    if (name.trim()) onSave(name.trim());
    else setError("Give this version a name");
  };

  return (
    <AppWindow id="save-version" title="Save version" onClose={onClose} compact>
      <form className="app-window-main" onSubmit={handleSubmit}>
        <div className="app-window-body">
          <Row label="Version name" htmlFor="version-name" stacked>
            <input
              id="version-name"
              type="text"
              autoComplete="off"
              data-autofocus
              maxLength={100}
              placeholder="First prototype"
              value={name}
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
          <p className="app-window-note">
            It's listed by this name in Version history.
          </p>
        </div>
        <div className="app-window-foot">
          <button type="button" className="app-window-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="app-window-button app-window-button-primary"
          >
            Save version
          </button>
        </div>
      </form>
    </AppWindow>
  );
}
