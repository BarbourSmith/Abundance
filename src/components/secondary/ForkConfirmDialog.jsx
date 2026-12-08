import { useEffect } from "react";

function ForkConfirmDialog({ isOpen, onClose, onConfirm, projectName, projectOwner }) {
  // Add document-level keyboard event listener with priority
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        onConfirm();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    // Add listener with capture phase to get priority
    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen, onConfirm, onClose]);

  if (!isOpen) return null;

  return (
    <dialog
      open={isOpen}
      className="share-dialog dialog-shell"
    >
      <h3>Fork Project</h3>

      <p>
        Are you sure you want to fork <strong>{projectName}</strong> by{" "}
        <strong>{projectOwner}</strong>?
      </p>

      <p className="dialog-note">
        This will create a copy of the project in your account.
      </p>

      <div className="dialog-actions">
        <button
          onClick={onClose}
          className="abundance-button abundance-button-secondary"
        >
          Cancel
        </button>
        <button
          onClick={onConfirm}
          autoFocus
          className="abundance-button abundance-button-primary"
        >
          Fork
        </button>
      </div>

      <button
        className="close-button"
        onClick={onClose}
        aria-label="Close dialog"
      >
        {"\u00D7"}
      </button>
    </dialog>
  );
}

export default ForkConfirmDialog;
