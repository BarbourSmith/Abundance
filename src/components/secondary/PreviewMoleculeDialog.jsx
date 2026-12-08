import { useNavigate } from "react-router-dom";
import GlobalVariables from "../../js/globalvariables.js";

/**
 * Dialog to preview a GitHub molecule project (for non-owners)
 * @param {boolean} isOpen - Whether the dialog is open
 * @param {function} onClose - Function to close the dialog
 * @param {string} owner - The owner of the GitHub molecule
 * @param {string} repoName - The repository name of the GitHub molecule
 * @param {string} moleculeName - The name of the molecule being previewed
 */
function PreviewMoleculeDialog({
  isOpen,
  onClose,
  owner,
  repoName,
  moleculeName,
}) {
  const navigate = useNavigate();

  const handlePreview = () => {
    // Store the current project info so we can return to it from preview
    if (
      GlobalVariables.currentAWSnode?.owner &&
      GlobalVariables.currentAWSnode?.repoName
    ) {
      sessionStorage.setItem(
        "previewOriginProject",
        JSON.stringify({
          owner: GlobalVariables.currentAWSnode.owner,
          repoName: GlobalVariables.currentAWSnode.repoName,
        }),
      );
    }
    GlobalVariables.currentAWSnode = { owner, repoName };
    onClose();
    navigate(`/preview/${owner}/${repoName}`);
  };

  const handleClose = () => {
    onClose();
  };

  if (!isOpen) return null;

  return (
    <dialog
      open={isOpen}
      className="share-dialog dialog-shell"
    >
      <h3>Preview Project?</h3>

      <p>
        View the project <strong>{moleculeName || repoName}</strong> in preview
        mode.
      </p>

      <p className="dialog-note">
        This will take you to a read-only preview of{" "}
        <strong>
          {owner}/{repoName}
        </strong>
        . You won't be able to edit it, but you can explore its structure. Would
        you like to continue?
      </p>

      <div className="dialog-actions">
        <button
          onClick={handleClose}
          autoFocus
          className="abundance-button abundance-button-secondary"
        >
          Cancel
        </button>
        <button
          onClick={handlePreview}
          className="abundance-button abundance-button-primary"
        >
          Preview Project
        </button>
      </div>

      <a
        className="close-button"
        onClick={handleClose}
      >
        {"\u00D7"}
      </a>
    </dialog>
  );
}

export default PreviewMoleculeDialog;
