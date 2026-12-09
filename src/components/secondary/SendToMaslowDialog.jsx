import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import "../../styles/SendToMaslowDialog.css";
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
      className="gcode-high-edges-dialog"
      onMouseDown={(e) => {
        // Clicking outside the box cancels
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={boxRef}
        className="gcode-high-edges-dialog-box send-to-maslow-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="send-to-maslow-title"
      >
        <h3 id="send-to-maslow-title" className="send-to-maslow-title">
          Send to Maslow
        </h3>
        <p className="send-to-maslow-message">
          Send <strong>{fileName}</strong> to the Maslow at this address? Its
          page opens in a new tab, or the Maslow tab already open from here, and
          puts {count > 1 ? "the files, one after another," : "the file"} on the
          SD card. Nothing cuts until you press Play there.
        </p>
        <label
          className="send-to-maslow-label"
          htmlFor="send-to-maslow-address"
        >
          Maslow address
        </label>
        <input
          id="send-to-maslow-address"
          ref={inputRef}
          className="send-to-maslow-input"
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
        {error && (
          <div
            id="send-to-maslow-error"
            className="send-to-maslow-error"
            role="alert"
          >
            {error}
          </div>
        )}
        <div className="send-to-maslow-buttons dialog-actions">
          <button
            type="button"
            className="abundance-button abundance-button-secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="abundance-button abundance-button-primary"
            onClick={confirm}
          >
            Send
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default SendToMaslowDialog;
