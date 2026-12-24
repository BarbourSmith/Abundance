import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import MenuIcon from "../icons/MenuIcons.jsx";
import { Row } from "./AppWindow.jsx";

/**
 * Asks the user to confirm the Maslow's address before sending a G-code file
 * to it. The address can be corrected here; it's saved for next time.
 *
 * send.getAddress() gives the saved address, send.saveAddress(text) returns
 * {address} or {error}, and send.onSend() sends the file. onSend runs inside
 * the Send button's click, because the browser only lets a click open the
 * machine's tab.
 */
function SendToMaslowDialog({ fileName, count = 1, send, onClose }) {
  const [address, setAddress] = useState(() => send.getAddress());
  const [error, setError] = useState("");
  const boxRef = useRef(null);
  const inputRef = useRef(null);

  const confirm = () => {
    const saved = send.saveAddress(address);
    if (saved?.error) {
      setError(saved.error);
      inputRef.current?.focus();
      return;
    }
    onClose();
    send.onSend();
  };

  // Keep typing here away from the editor's keyboard shortcuts, which listen
  // on window, and handle Enter and Escape ourselves.
  const keys = useRef({});
  keys.current = { confirm, onClose };
  useEffect(() => {
    const box = boxRef.current;
    const onKeyDown = (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        keys.current.onClose();
      } else if (e.key === "Enter" && e.target.tagName === "INPUT") {
        e.preventDefault();
        keys.current.confirm();
      }
    };
    box.addEventListener("keydown", onKeyDown);
    inputRef.current?.select();
    return () => box.removeEventListener("keydown", onKeyDown);
  }, []);

  return createPortal(
    <div
      className="app-window-overlay"
      onMouseDown={(e) => {
        // Clicking outside the box cancels
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={boxRef}
        className="app-window app-window-single app-window-compact"
        role="dialog"
        aria-modal="true"
        aria-labelledby="send-to-maslow-title"
      >
        <div className="app-window-head">
          <h2 id="send-to-maslow-title">Send to Maslow</h2>
          <button
            type="button"
            className="top-bar-button"
            aria-label="Close Send to Maslow"
            title="Close"
            onClick={onClose}
          >
            <MenuIcon name="close" />
          </button>
        </div>
        <div className="app-window-main">
          <div className="app-window-body">
            <p>
              Send <strong>{fileName}</strong> to the Maslow at this address?
              Its page opens in a new tab, or the Maslow tab already open from
              here, and puts{" "}
              {count > 1 ? "the files, one after another," : "the file"} on the
              SD card. Nothing cuts until you press Play there.
            </p>
            <Row
              label="Maslow address"
              htmlFor="send-to-maslow-address"
              stacked
            >
              <input
                id="send-to-maslow-address"
                ref={inputRef}
                type="text"
                value={address}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={error ? "true" : undefined}
                aria-describedby={error ? "send-to-maslow-error" : undefined}
                onChange={(e) => {
                  setAddress(e.target.value);
                  setError("");
                }}
              />
            </Row>
            {error && (
              <div
                id="send-to-maslow-error"
                className="app-window-errors"
                role="alert"
              >
                {error}
              </div>
            )}
          </div>
          <div className="app-window-foot">
            <button
              type="button"
              className="app-window-button"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="app-window-button app-window-button-primary"
              onClick={confirm}
            >
              Send
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default SendToMaslowDialog;
