import { useNavigate } from "react-router-dom";
import GlobalVariables from "../../js/globalvariables.js";
import AppWindow from "./AppWindow.jsx";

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

  if (!isOpen) return null;

  return (
    <AppWindow
      id="open-molecule-project"
      title="Open another project?"
      onClose={onClose}
      compact
    >
      <div className="app-window-main">
        <div className="app-window-body">
          <p>
            This leaves your current project and opens{" "}
            <strong>{moleculeName || repoName}</strong>.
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
            onClick={handleNavigate}
          >
            Open project
          </button>
        </div>
      </div>
    </AppWindow>
  );
}

export default NavigateToMoleculeDialog;
