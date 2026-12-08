import { useState } from "react";
import SendToMaslowDialog from "./SendToMaslowDialog.jsx";

import "../../styles/FileRow.css";
const DownloadIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M10 3v10" />
    <path d="M5.5 8.5 10 13l4.5-4.5" />
    <path d="M3.5 16.5h13" />
  </svg>
);

const SendIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M17.5 2.5 8.5 11.5" />
    <path d="M17.5 2.5 12 17.5l-3.5-6-6-3.5z" />
  </svg>
);

const EyeIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 20 20"
    fill="none"
    aria-hidden="true"
  >
    <ellipse
      cx="10"
      cy="10"
      rx="8"
      ry="5"
      stroke="currentColor"
      strokeWidth="2"
    />
    <circle cx="10" cy="10" r="2.5" fill="currentColor" />
  </svg>
);

/**
 * One generated file in the parameters panel: its name, then icon buttons to
 * download it and to send it to the Maslow (after confirming the machine's
 * address), and optionally to preview it.
 *
 * config: {label (the file name), disabled, onDownload, send: {title,
 * getAddress, saveAddress, onSend}, eyeIcon, eyeActive, onEye, and for
 * choosing which of several files to preview: onSelect, selected,
 * selectTitle}
 */
function FileRow({ config }) {
  const [confirming, setConfirming] = useState(false);
  const disabled = Boolean(config.disabled);
  const fileName = config.label;

  return (
    <div
      className={
        "file-row" +
        (config.selected ? " file-row-selected" : "") +
        (config.summary ? " file-row-summary" : "")
      }
    >
      {config.onSelect ? (
        <button
          type="button"
          className="file-row-name file-row-select"
          disabled={disabled}
          aria-pressed={Boolean(config.selected)}
          title={config.selectTitle || `Preview ${fileName}`}
          onClick={() => config.onSelect()}
        >
          {fileName}
        </button>
      ) : (
        <span className="file-row-name" title={fileName}>
          {fileName}
        </span>
      )}
      {config.eyeIcon && (
        <button
          type="button"
          className={
            "file-row-icon" + (config.eyeActive ? " file-row-icon-active" : "")
          }
          disabled={disabled}
          aria-label={`Preview ${fileName}`}
          aria-pressed={Boolean(config.eyeActive)}
          title={`Preview ${fileName}`}
          onClick={config.onEye}
        >
          <EyeIcon />
        </button>
      )}
      {config.onDownload && (
        <button
          type="button"
          className="file-row-icon"
          disabled={disabled}
          aria-label={config.downloadTitle || `Download ${fileName}`}
          title={config.downloadTitle || `Download ${fileName}`}
          onClick={() => config.onDownload()}
        >
          <DownloadIcon />
        </button>
      )}
      {config.send && (
        <button
          type="button"
          className="file-row-icon"
          disabled={disabled}
          aria-label={`Send ${config.send.what || fileName} to Maslow`}
          aria-haspopup="dialog"
          title={config.send.title || `Send ${fileName} to Maslow`}
          onClick={() => setConfirming(true)}
        >
          <SendIcon />
        </button>
      )}
      {confirming && (
        <SendToMaslowDialog
          fileName={config.send.what || fileName}
          count={config.send.count || 1}
          send={config.send}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

export default FileRow;
