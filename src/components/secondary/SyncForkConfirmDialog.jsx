import { useEffect } from "react";

const commits = (n) => (n === 1 ? "1 commit" : `${n} commits`);

/**
 * Asks before changing a fork to match its parent, since both replace the open
 * project:
 * - "sync" brings the parent's changes in, and can drop changes made only in
 *   the fork where both changed the same thing
 * - "reset" (Reload from Github) makes the fork identical to its parent,
 *   dropping every commit made only in the fork
 */
function SyncForkConfirmDialog({
  isOpen,
  mode = "sync",
  onClose,
  onConfirm,
  parentName,
  behindBy,
  aheadBy = 0,
}) {
  // Escape closes the dialog before anything else on the page sees it
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <dialog open={isOpen} className="share-dialog dialog-shell">
      {mode === "reset" ? (
        <>
          <h3>Reload from {parentName}</h3>
          <p>
            This makes this project identical to <strong>{parentName}</strong>{" "}
            and reopens it.
          </p>
          {aheadBy > 0 ? (
            <p className="dialog-warning">
              <strong>
                You will lose {aheadBy === 1 ? "your" : "all"}{" "}
                {commits(aheadBy)} made in this fork.
              </strong>{" "}
              {aheadBy === 1 ? "It is" : "They are"} removed from the
              project&apos;s history, along with any changes that haven&apos;t
              been saved yet.
            </p>
          ) : (
            <p className="dialog-note">
              This fork has no commits of its own. Changes that haven&apos;t
              been saved yet will be lost.
            </p>
          )}
          {aheadBy > 0 && (
            <p className="dialog-note">
              To keep your changes and still get {parentName}&apos;s, cancel and
              use Sync instead.
            </p>
          )}
        </>
      ) : (
        <>
          <h3>Sync with {parentName}</h3>

          <p>
            This brings {commits(behindBy).replace("commit", "new commit")} from{" "}
            <strong>{parentName}</strong> into this project and reloads it.
          </p>

          <p className="dialog-note">
            Changes that haven&apos;t been saved yet will be lost. Where this
            fork and {parentName} changed the same thing, {parentName}&apos;s
            version is kept and this fork&apos;s change is lost.
          </p>
        </>
      )}

      <div className="dialog-actions">
        {/* Cancel has focus so pressing Enter doesn't confirm by accident */}
        <button
          onClick={onClose}
          autoFocus
          className="abundance-button abundance-button-secondary"
        >
          Cancel
        </button>
        <button
          onClick={onConfirm}
          className="abundance-button abundance-button-primary"
        >
          {mode === "reset"
            ? aheadBy > 0
              ? `Discard ${commits(aheadBy)} and reload`
              : "Reload"
            : "Sync"}
        </button>
      </div>

      <button
        className="close-button"
        onClick={onClose}
        aria-label="Close dialog"
      >
        {"×"}
      </button>
    </dialog>
  );
}

export default SyncForkConfirmDialog;
