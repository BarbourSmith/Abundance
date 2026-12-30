import { useNavigate } from "react-router-dom";
import GlobalVariables from "../../js/globalvariables.js";
import AppWindow from "./AppWindow.jsx";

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

  if (!isOpen) return null;

  return (
    <AppWindow
      id="preview-molecule-project"
      title="Preview this project?"
      onClose={onClose}
      compact
    >
      <div className="app-window-main">
        <div className="app-window-body">
          <p>
            This opens <strong>{moleculeName || repoName}</strong> to look
            around in. You can't edit it.
          </p>
          <p className="app-window-note">
            {owner}/{repoName}
          </p>
        </div>
        <div className="app-window-foot">
          <button
            type="button"
            className="app-window-button"
            data-autofocus
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="app-window-button app-window-button-primary"
            onClick={handlePreview}
          >
            Preview project
          </button>
        </div>
      </div>
    </AppWindow>
  );
}

export default PreviewMoleculeDialog;
