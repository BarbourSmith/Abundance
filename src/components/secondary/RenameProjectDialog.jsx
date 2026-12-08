import { useState, useEffect } from "react";
import { convertToGithubName } from "../../js/projectNameUtils.js";

function RenameProjectDialog({
  isOpen,
  onClose,
  onConfirm,
  currentName,
}) {
  const [projectName, setProjectName] = useState(currentName);
  const [error, setError] = useState("");

  const validateProjectName = (name) => {
    if (!name || name.trim() === "") {
      return "Project name cannot be empty";
    }
    
    // Convert spaces to underscores for GitHub compatibility
    const githubName = convertToGithubName(name);
    
    // Check for invalid characters (GitHub allows alphanumeric, dots, underscores, and hyphens)
    if (!/^[a-zA-Z0-9._-]+$/.test(githubName)) {
      return "Project name can only contain letters, numbers, dots, underscores, and hyphens";
    }
    
    // Check if starts/ends with hyphen
    if (githubName.startsWith("-") || githubName.endsWith("-")) {
      return "Project name cannot start or end with a hyphen";
    }
    
    // Check length
    if (githubName.length > 100) {
      return "Project name must be 100 characters or less";
    }
    
    return null;
  };

  const handleConfirm = () => {
    const validationError = validateProjectName(projectName);
    if (validationError) {
      setError(validationError);
      return;
    }
    // Convert to GitHub format before confirming
    onConfirm(convertToGithubName(projectName));
  };

  const handleKeyPress = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      handleConfirm();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  // Add document-level keyboard event listener with priority
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === "Enter" || e.key === "Escape") {
        handleKeyPress(e);
      }
    };

    // Add listener with capture phase to get priority
    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen, projectName, error]);

  if (!isOpen) return null;

  return (
    <dialog
      open={isOpen}
      className="share-dialog dialog-shell"
    >
      <h3>Rename Project</h3>
      
      <label>
        New project name:
      </label>
      
      <input
        type="text"
        value={projectName}
        onChange={(e) => {
          setProjectName(e.target.value);
          setError("");
        }}
        onKeyDown={handleKeyPress}
        placeholder={currentName}
        autoFocus
        aria-invalid={error ? "true" : undefined}
      />
      
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      
      <div className="dialog-actions">
        <button
          onClick={onClose}
          className="abundance-button abundance-button-secondary"
        >
          Cancel
        </button>
        <button
          onClick={handleConfirm}
          className="abundance-button abundance-button-primary"
        >
          Rename
        </button>
      </div>
      
      <a
        className="close-button"
        onClick={onClose}
      >
        {"\u00D7"}
      </a>
    </dialog>
  );
}

export default RenameProjectDialog;
