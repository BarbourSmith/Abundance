import React, { useRef, useState } from "react";
import GlobalVariables from "../../js/globalvariables.js";
import AppWindow, { Row } from "./AppWindow.jsx";

/** The project's public link, to copy or open. */
export default function ShareDialog({ onClose }) {
  const [copied, setCopied] = useState(false);
  const field = useRef(null);

  const { owner, name } = GlobalVariables.currentRepo;
  const shareUrl = `${window.location.origin}/run/${owner.login}/${name}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
    } catch {
      // Not allowed to use the clipboard: leave it selected, ready to copy
      field.current?.select();
    }
  };

  return (
    <AppWindow
      id="share-dialog"
      title="Share this project"
      onClose={onClose}
      compact
    >
      <div className="app-window-main">
        <div className="app-window-body">
          <Row label="Link" htmlFor="share-link" stacked>
            <input
              id="share-link"
              ref={field}
              type="text"
              readOnly
              value={shareUrl}
              onFocus={(event) => event.target.select()}
            />
          </Row>
        </div>
        <div className="app-window-foot">
          <a
            className="app-window-button"
            href={shareUrl}
            target="_blank"
            rel="noreferrer"
          >
            Open
          </a>
          <button
            type="button"
            className="app-window-button app-window-button-primary"
            data-autofocus
            onClick={copy}
          >
            <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
          </button>
        </div>
      </div>
    </AppWindow>
  );
}
