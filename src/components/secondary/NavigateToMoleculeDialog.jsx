import { useNavigate } from "react-router-dom";
import GlobalVariables from "../../js/globalvariables.js";

/**
 * Dialog to confirm navigation to an owned GitHub molecule project
 * @param {boolean} isOpen - Whether the dialog is open
 * @param {function} onClose - Function to close the dialog
 * @param {string} owner - The owner of the GitHub molecule
 * @param {string} repoName - The repository name of the GitHub molecule
 * @param {string} moleculeName - The name of the molecule being navigated to
 */
function NavigateToMoleculeDialog({
  isOpen,
  onClose,
  owner,
  repoName,
  moleculeName,
}) {
  const navigate = useNavigate();

  const handleNavigate = () => {
    GlobalVariables.currentAWSnode = { owner, repoName };
    onClose();
    navigate(`/${owner}/${repoName}`);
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
      <h3>Navigate to Another Project?</h3>

      <p>
        You are about to navigate to the project{" "}
        <strong>{moleculeName || repoName}</strong>.
      </p>

      <p className="dialog-note">
        This will leave your current project and take you to{" "}
        <strong>
          {owner}/{repoName}
        </strong>
        . Would you like to continue?
      </p>

      <div className="dialog-actions">
        <button
          onClick={handleStay}
          autoFocus
          className="abundance-button abundance-button-secondary"
        >
          Cancel
        </button>
        <button
          onClick={handleNavigate}
          className="abundance-button abundance-button-primary"
        >
          Navigate to Project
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

export default NavigateToMoleculeDialog;
