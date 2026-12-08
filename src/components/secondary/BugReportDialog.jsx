import { useState } from "react";
import { submitBugReport } from "../../js/bugReport.js";

function BugReportDialog({ onClose, octokit, reason, details }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState(details || "");
  const [submitting, setSubmitting] = useState(false);
  const [issueUrl, setIssueUrl] = useState(null);
  const [error, setError] = useState("");

  const handleSubmit = async () => {
    if (!title.trim()) {
      setError("Please add a short title.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      setIssueUrl(
        await submitBugReport(octokit, { title, description, reason }),
      );
    } catch (err) {
      console.error("Bug report failed:", err);
      setError(`Could not file the report: ${err?.message || err}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      open
      className="share-dialog dialog-shell dialog-shell-wide"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
      }}
    >
      <h3>Report a Bug</h3>

      {issueUrl ? (
        <>
          <p>Thanks! Your report was filed:</p>
          <a href={issueUrl} target="_blank" rel="noreferrer">
            {issueUrl}
          </a>
          <div className="dialog-actions">
            <button onClick={onClose} className="abundance-button abundance-button-secondary">
              Close
            </button>
          </div>
        </>
      ) : (
        <>
          <label>Title</label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What went wrong?"
            autoFocus
            disabled={submitting}
          />
          <label>
            Description
          </label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What were you doing, and what did you expect to happen?"
            rows={6}
            disabled={submitting}
          />
          <p className="dialog-note">
            This opens a public issue on BarbourSmith/Abundance under your
            GitHub account. A snapshot of this project and diagnostic logs
            (with credentials and email addresses removed) will be pushed to a
            new <code>bug-report/…</code> branch in this project&apos;s repo.
          </p>
          {error && (
            <div className="dialog-error" role="alert">
              {error}
            </div>
          )}
          <div className="dialog-actions">
            <button onClick={onClose} disabled={submitting} className="abundance-button abundance-button-secondary">
              Cancel
            </button>
            <button
              onClick={handleSubmit}
              disabled={submitting}
              className="abundance-button abundance-button-primary"
            >
              {submitting ? "Submitting…" : "Submit Report"}
            </button>
          </div>
        </>
      )}

      <a className="close-button" onClick={onClose}>
        {"\u00D7"}
      </a>
    </dialog>
  );
}

export default BugReportDialog;
