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

/** What is cut from a sheet, seen from above. A button if it can be shown. */
function SheetPicture({ picture, fileName, shown, disabled, onClick }) {
  const [, , width, height] = picture.viewBox;
  const drawing = (
    <svg viewBox={picture.viewBox.join(" ")} aria-hidden="true">
      {picture.sheet && <rect width={width} height={height} />}
      <path d={picture.path} />
    </svg>
  );
  if (!onClick) return <div className="file-row-picture">{drawing}</div>;
  return (
    <button
      type="button"
      className="file-row-picture"
      disabled={disabled}
      aria-label={`Show what ${fileName} cuts in the 3D view`}
      aria-pressed={shown}
      title={`Show what ${fileName} cuts in the 3D view`}
      onClick={onClick}
    >
      {drawing}
    </button>
  );
}

/**
 * The buttons that download a file and send it to the Maslow (after confirming
 * the machine's address). config is as for FileRow, and `disabledTitle` says
 * why they can't be used.
 */
export function FileActions({ config }) {
  const [confirming, setConfirming] = useState(false);
  const disabled = Boolean(config.disabled);
  const fileName = config.label;
  const why = disabled && config.disabledTitle;
  return (
    <>
      {config.onDownload && (
        <button
          type="button"
          className="file-row-icon"
          disabled={disabled}
          aria-label={config.downloadTitle || `Download ${fileName}`}
          title={why || config.downloadTitle || `Download ${fileName}`}
          onClick={() => config.onDownload()}
        >
          <DownloadIcon />
          <span className="file-row-action">Download</span>
        </button>
      )}
      {config.send && (
        <button
          type="button"
          className="file-row-icon"
          disabled={disabled}
          aria-label={`Send ${config.send.what || fileName} to Maslow`}
          aria-haspopup="dialog"
          title={why || config.send.title || `Send ${fileName} to Maslow`}
          onClick={() => setConfirming(true)}
        >
          <SendIcon />
          <span className="file-row-action">Send to Maslow</span>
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
    </>
  );
}

/**
 * One generated file in the parameters panel: its name, then icon buttons to
 * download it and to send it to the Maslow (after confirming the machine's
 * address), and optionally to preview it.
 *
 * config: {label (the file name), disabled, onDownload, send: {title,
 * getAddress, saveAddress, onSend}, eyeIcon, eyeActive, onEye, and for
 * choosing which of several files to preview: onSelect, selected,
 * selectTitle. `picture` is a sheet's from toolpathPicture, which previews it
 * when clicked, if there's a choice}
 */
function FileRow({ config }) {
  const disabled = Boolean(config.disabled);
  const fileName = config.label;

  return (
    <div
      className={
        "file-row" +
        (config.picture ? " file-row-pictured" : "") +
        (config.selected ? " file-row-selected" : "") +
        (config.summary ? " file-row-summary" : "")
      }
    >
      {config.picture && (
        <SheetPicture
          picture={config.picture}
          fileName={fileName}
          shown={Boolean(config.selected || config.eyeActive)}
          disabled={disabled}
          onClick={config.onSelect ?? (config.eyeIcon && config.onEye)}
        />
      )}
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
      <FileActions config={config} />
    </div>
  );
}

export default FileRow;
