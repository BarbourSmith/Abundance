import { useNavigate } from "react-router-dom";

function DuplicateCompleteDialog({
  isOpen,
  onClose,
  newProjectName,
  newProjectOwner,
  newProjectRepoName,
}) {
  const navigate = useNavigate();

  const handleNavigateToNew = () => {
    onClose();
    navigate(`/${newProjectOwner}/${newProjectRepoName}`);
    // Reload the page to load the new project
    window.location.reload();
  };

  const handleStay = () => {
    onClose();
  };

  if (!isOpen) return null;

  return (
    <dialog
      open={isOpen}
      className="share-dialog dialog-shell"
    >
      <h3>Project Duplicated Successfully!</h3>
      
      <p>
        Your project has been duplicated as <strong>{newProjectName}</strong>.
      </p>
      
      <p className="dialog-note">
        Would you like to open the new project or stay in the current one?
      </p>
      
      <div className="dialog-actions">
        <button
          onClick={handleStay}
          className="abundance-button abundance-button-secondary"
        >
          Stay Here
        </button>
        <button
          onClick={handleNavigateToNew}
          autoFocus
          className="abundance-button abundance-button-primary"
        >
          Open New Project
        </button>
      </div>
      
      <a
        className="close-button"
        onClick={handleStay}
      >
        {"\u00D7"}
      </a>
    </dialog>
  );
}

export default DuplicateCompleteDialog;
