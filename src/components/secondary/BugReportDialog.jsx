import React, { useState } from "react";
import AppWindow, { Row } from "./AppWindow.jsx";
import { submitBugReport } from "../../js/bugReport.js";

function BugReportDialog({ onClose, octokit, reason, details }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState(details || "");
  const [submitting, setSubmitting] = useState(false);
  const [issueUrl, setIssueUrl] = useState(null);
  const [error, setError] = useState("");

  const handleSubmit = async (event) => {
    event.preventDefault();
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
    <AppWindow id="bug-report" title="Report a bug" onClose={onClose} single>
      {issueUrl ? (
        <div className="app-window-main">
          <div className="app-window-body">
            <p>Thanks! Your report was filed:</p>
            <p>
              <a href={issueUrl} target="_blank" rel="noreferrer">
                {issueUrl}
              </a>
            </p>
          </div>
          <div className="app-window-foot">
            <button
              type="button"
              className="app-window-button"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
      ) : (
        <form className="app-window-main" onSubmit={handleSubmit}>
          <div className="app-window-body">
            {error && (
              <div className="app-window-errors" role="alert">
                {error}
              </div>
            )}
            <Row label="Title" htmlFor="bug-title" stacked>
              <input
                id="bug-title"
                type="text"
                autoComplete="off"
                data-autofocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="What went wrong?"
                disabled={submitting}
              />
            </Row>
            <Row label="Description" htmlFor="bug-description" stacked>
              <textarea
                id="bug-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What were you doing, and what did you expect to happen?"
                rows={6}
                disabled={submitting}
              />
            </Row>
            <p className="app-window-note">
              This opens a public issue on BarbourSmith/Abundance under your
              GitHub account. A snapshot of this project and diagnostic logs
              (with credentials and email addresses removed) will be pushed to a
              new <code>bug-report/…</code> branch in this project&apos;s repo.
            </p>
          </div>
          <div className="app-window-foot">
            <button
              type="button"
              className="app-window-button"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="app-window-button app-window-button-primary"
              disabled={submitting}
            >
              {submitting ? "Submitting…" : "Submit report"}
            </button>
          </div>
        </form>
      )}
    </AppWindow>
  );
}

export default BugReportDialog;
