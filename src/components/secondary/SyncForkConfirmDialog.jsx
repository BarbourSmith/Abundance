import { useEffect } from "react";

/**
 * Asks before bringing a fork's parent's changes into the fork, since the
 * sync replaces the open project and can drop changes made only in the fork.
 */
function SyncForkConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  parentName,
  behindBy,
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
      <h3>Sync with {parentName}</h3>

      <p>
        This brings{" "}
        {behindBy === 1 ? "1 new commit" : `${behindBy} new commits`} from{" "}
        <strong>{parentName}</strong> into this project and reloads it.
      </p>

      <p className="dialog-note">
        Changes that haven&apos;t been saved yet will be lost. Where this fork
        and {parentName} changed the same thing, {parentName}&apos;s version is
        kept and this fork&apos;s change is lost.
      </p>

      <div className="dialog-actions">
        {/* Cancel has focus so pressing Enter doesn't sync by accident */}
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
          Sync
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
