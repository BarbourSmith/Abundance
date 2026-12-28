import React, { memo, useEffect, useRef, useState } from "react";
import GlobalVariables from "../../js/globalvariables.js";
import SaveVersionDialog from "./SaveVersionDialog.jsx";
import ShareDialog from "./ShareDialog.jsx";
import DuplicateCompleteDialog from "./DuplicateCompleteDialog.jsx";
import ProjectNameDialog from "./ProjectNameDialog.jsx";
import { useNavigate } from "react-router-dom";
import SettingsPopUp from "./SettingsPopUp.jsx";
import {
  useAuth,
  useAppState,
  useRendering,
  useProject,
} from "../../contexts/index.js";
import useUnsavedChanges, {
  hasUnsavedChanges,
} from "../../hooks/useUnsavedChanges.js";
import useWaiting from "../../hooks/useWaiting.js";
import { useProgressBar } from "./ProgressBarManager.jsx";
import TopBar from "./TopBar.jsx";
import CanvasSwitch from "./CanvasSwitch.jsx";
import PullRequestNotice from "./PullRequestNotice.jsx";
import { AgentButton } from "./AgentBridge.jsx";
import BarMenu from "./BarMenu.jsx";
import MenuIcon from "../icons/MenuIcons.jsx";
import BugReportDialog from "./BugReportDialog.jsx";
import { openBugReport, OPEN_BUG_REPORT_EVENT } from "../../js/bugReport.js";
import { namedVersionMessage } from "../../js/projectVersions.js";
import { arrangeOpenMolecule } from "../../js/arrangeAtoms.js";
import { OPEN_COLLABORATE_EVENT } from "../../js/collaboration.js";
import { branchQuery } from "../../js/projectBranches.js";
import useOpenBranch from "../../hooks/useOpenBranch.js";

/** Changes color while the project has changes to save. */
export function SaveButton({ onClick }) {
  const unsaved = useUnsavedChanges();
  return (
    <button
      type="button"
      className={`top-bar-button top-bar-save${unsaved ? " is-unsaved" : ""}`}
      aria-label={unsaved ? "Save (unsaved changes)" : "Save"}
      title={unsaved ? "Save your changes (Ctrl+S)" : "Save (Ctrl+S)"}
      onClick={onClick}
    >
      <MenuIcon name="save" />
    </button>
  );
}

/**
 * The editor's top bar with its menus (Project, Share, Help) and buttons (Save,
 * Settings), and the dialogs they open.
 */
function TopMenu({
  setExpandedMenu,
  savePopUp,
  setSavePopUp,
  saveProject,
  saveState,
  setSaveState,
  settingsPopUp,
  setSettingsPopUp,
  settingsInitialTab,
  duplicateDialog,
  setDuplicateDialog,
  recomputeVisible,
  setRecomputeVisible,
  recomputeProgress,
  setRecomputeProgress,
}) {
  const { authorizedUserOcto, authRedirectHandler, setIsReturningFromMode } =
    useAuth();
  const {
    setActiveAtom,
    shortCutsOn,
    setShortCuts,
    setExportPopUp,
    setNotification,
  } = useAppState();
  const {
    gridParam,
    axesParam,
    wireParam,
    solidParam,
    setGrid,
    setAxes,
    setWire,
    setSolid,
  } = useRendering();
  const { duplicateProject, renameProject, loadProject, waitForSave } =
    useProject();

  // Shown in the bar only when the project is open on a branch of its own
  const openBranch = useOpenBranch();

  let [shareDialog, setShareDialog] = useState(false);
  let [saveVersionDialog, setSaveVersionDialog] = useState(false);
  let [duplicateProgress, setDuplicateProgress] = useState(0);
  let [duplicatingProject, setDuplicatingProject] = useState(false);
  let [duplicateCompleteDialog, setDuplicateCompleteDialog] = useState(false);
  let [duplicatedProjectInfo, setDuplicatedProjectInfo] = useState(null);
  let [renameDialog, setRenameDialog] = useState(false);
  let [renamingProject, setRenamingProject] = useState(false);
  let [renameProgress, setRenameProgress] = useState(0);
  let [bugReport, setBugReport] = useState(null);

  useEffect(() => {
    const open = (e) => setBugReport(e.detail ?? {});
    window.addEventListener(OPEN_BUG_REPORT_EVENT, open);
    return () => window.removeEventListener(OPEN_BUG_REPORT_EVENT, open);
  }, []);

  const navigate = useNavigate();
  const waiting = useWaiting(authorizedUserOcto);

  // Register progress bars with the manager
  useProgressBar("save", savePopUp, saveState, "Saving", false);
  useProgressBar(
    "duplicate",
    duplicatingProject,
    duplicateProgress,
    "Duplicating",
    false,
  );
  useProgressBar("rename", renamingProject, renameProgress, "Renaming", false);

  // Auto-hide save bar when complete
  useEffect(() => {
    if (saveState === 100 && savePopUp) {
      const timer = setTimeout(() => {
        setSavePopUp(false);
      }, 2000);
      return () => clearTimeout(timer);
    }
  }, [saveState, savePopUp]);

  /**
   * Handle the duplicate project action - show dialog first
   */
  const handleDuplicateProject = () => {
    if (!authorizedUserOcto) {
      window.alert("You must be authenticated to duplicate a project.");
      return;
    }

    // Generate default name
    const currentRepo = GlobalVariables.currentRepo;
    if (!currentRepo) {
      window.alert("No active project to duplicate.");
      return;
    }

    // Show the dialog to get the name
    setDuplicateDialog(true);
  };

  /**
   * Save the project's changes, if it has any, before something that works
   * from GitHub's copy. If they can't be saved, says so after `otherwise`.
   * @returns {Promise<boolean>} Whether to go ahead
   */
  const saveChangesFirst = async (otherwise) => {
    // Someone else's project can't be saved to
    const owner = GlobalVariables.currentRepo?.owner.login;
    if (owner !== GlobalVariables.currentUser) return true;

    await waitForSave();
    if (!hasUnsavedChanges()) return true;
    await save();
    if (!hasUnsavedChanges()) return true;
    setNotification(
      `${otherwise}, because your changes couldn't be saved first. Save them, then try again.`,
      "error",
    );
    return false;
  };

  /**
   * Execute the actual duplication with the user-provided name
   */
  const executeDuplication = async (customName) => {
    setDuplicateDialog(false);

    // The copy is made from what's on GitHub
    if (!(await saveChangesFirst("The project wasn't duplicated"))) return;

    setDuplicatingProject(true);
    setDuplicateProgress(0);

    const newProject = await duplicateProject(
      authorizedUserOcto,
      setDuplicateProgress,
      customName,
    );

    if (newProject) {
      // Show completion dialog
      setTimeout(() => {
        setDuplicatingProject(false);
        setDuplicatedProjectInfo(newProject);
        setDuplicateCompleteDialog(true);
      }, 500);
    } else {
      setDuplicatingProject(false);
    }
  };

  /**
   * Handle the rename project action - show dialog first
   */
  const handleRenameProject = () => {
    if (!authorizedUserOcto) {
      window.alert("You must be authenticated to rename a project.");
      return;
    }

    const currentRepo = GlobalVariables.currentRepo;
    if (!currentRepo) {
      window.alert("No active project to rename.");
      return;
    }

    // Check if user owns the project
    if (currentRepo.owner.login !== GlobalVariables.currentUser) {
      window.alert("You can only rename projects that you own.");
      return;
    }

    // Show the dialog to get the new name
    setRenameDialog(true);
  };

  /**
   * Execute the actual rename with the user-provided name
   */
  const executeRename = async (newName) => {
    setRenameDialog(false);

    // Renaming reloads the page, which drops whatever isn't saved
    if (!(await saveChangesFirst("The project wasn't renamed"))) return;

    setRenamingProject(true);
    setRenameProgress(0);

    const updatedProject = await renameProject(
      authorizedUserOcto,
      newName,
      setRenameProgress,
    );

    setRenamingProject(false);

    if (updatedProject) {
      // Navigate to the new URL
      window.alert(`Project successfully renamed to "${newName}"`);
      navigate(`/${updatedProject.owner}/${newName}`);
      // Reload the project with the new name
      setTimeout(() => {
        window.location.reload();
      }, 100);
    }
  };

  const openVersionHistory = async () => {
    if (GlobalVariables.projectIsLoading) {
      setNotification(
        "Wait for the project to finish loading, then open its version history.",
        "warning",
      );
      return;
    }
    const { pathname } = window.location;
    await waitForSave(); // a save works from the open project until it's done
    if (window.location.pathname !== pathname) return; // left in the meantime
    // The project stays open in the background, so coming back is instant
    setIsReturningFromMode(true);
    const { owner, repoName } = GlobalVariables.currentAWSnode;
    navigate(
      `/history/${owner}/${repoName}${branchQuery(GlobalVariables.currentBranch)}`,
    );
  };

  const save = () =>
    saveProject(setSaveState, "User Save", false, () => setSavePopUp(true));

  /** Save under a name, even if there's nothing new to save */
  const saveVersion = async (name) => {
    setSaveVersionDialog(false);
    await waitForSave(); // an auto save may be under way
    saveProject(setSaveState, namedVersionMessage(name), true, () =>
      setSavePopUp(true),
    );
  };

  /** Sign in to GitHub again, keeping the project's unsaved changes */
  const handleReauthenticate = () => {
    const projectState = GlobalVariables.topLevelMolecule.serialize();
    projectState.filetypeVersion = 1;

    const currentProjectRep = JSON.stringify({
      atoms: projectState,
      timestamp: Date.now(),
      source: "reauthentication-recovery",
      lastSaveAttempt: null,
      deserializedProject: projectState,
    });

    authRedirectHandler({
      authType: "reauth",
      currentProjectRep,
      returnTo: `/${GlobalVariables.currentAWSnode.owner}/${GlobalVariables.currentAWSnode.repoName}`,
      privateRepo: GlobalVariables.currentAWSnode.privateRepo || false,
    });
  };

  const recomputeProject = () => {
    GlobalVariables.currentMolecule = GlobalVariables.topLevelMolecule;
    GlobalVariables.topLevelMolecule.recomputeAll(
      setRecomputeVisible,
      setRecomputeProgress,
    );
    setRecomputeVisible(true);
    setRecomputeProgress(0);
  };

  /** Compare with the original or look at what others sent */
  const openCollaborate = async () => {
    if (GlobalVariables.projectIsLoading) {
      setNotification(
        "Wait for the project to finish loading, then open Collaborate.",
        "warning",
      );
      return;
    }
    const { pathname } = window.location;
    // Everything there works from what's on GitHub
    if (!(await saveChangesFirst("Collaborate wasn't opened"))) return;
    if (window.location.pathname !== pathname) return; // left in the meantime
    // The project stays open in the background, so coming back is instant
    setIsReturningFromMode(true);
    const { owner, repoName } = GlobalVariables.currentAWSnode;
    navigate(`/collaborate/${owner}/${repoName}`);
  };

  /**
   * Propose this project's changes to the one it's a copy of, in Collaborate,
   * or those of a branch of its own to its default branch.
   */
  const openPullRequest = async () => {
    const repo = GlobalVariables.currentRepo;
    const branch = GlobalVariables.currentBranch;
    if (!branch || branch === repo.default_branch) {
      openCollaborate();
      return;
    }
    const { pathname } = window.location;
    // That page works from what's on GitHub
    if (!(await saveChangesFirst("The pull request wasn't opened"))) return;
    if (window.location.pathname !== pathname) return; // left in the meantime
    const own = `${repo.owner.login}/${repo.name}`;
    const branches = new URLSearchParams({
      base: repo.default_branch,
      head: branch,
    });
    navigate(`/pull/${own}/${own}?${branches}`);
  };
  const openCollaborateRef = useRef();
  openCollaborateRef.current = openCollaborate;
  useEffect(() => {
    const open = () => openCollaborateRef.current();
    window.addEventListener(OPEN_COLLABORATE_EVENT, open);
    return () => window.removeEventListener(OPEN_COLLABORATE_EVENT, open);
  }, []);

  const openOnGitHub = (path = "") =>
    window.open(GlobalVariables.currentRepo.html_url + path);

  const openFileOnGitHub = (file) => {
    const branch =
      GlobalVariables.currentBranch ||
      GlobalVariables.currentRepo.default_branch ||
      "master";
    openOnGitHub(`/blob/${branch}/${file}`);
  };

  // Entries that act on the GitHub repository wait until it has loaded
  const projectMenu = () => {
    const disabled = !GlobalVariables.currentRepo;
    return [
      {
        label: "Save version\u2026",
        icon: "save",
        onClick: () => setSaveVersionDialog(true),
      },
      { label: "All projects", icon: "grid", onClick: () => navigate("/") },
      {
        label: "Duplicate",
        icon: "copy",
        onClick: handleDuplicateProject,
        disabled,
      },
      {
        label: "Rename",
        icon: "pencil",
        onClick: handleRenameProject,
        disabled,
      },
      {
        label: "Version history",
        icon: "history",
        onClick: openVersionHistory,
      },
      // The selected atoms, or all of them. Undo puts them back.
      { label: "Arrange atoms", icon: "arrange", onClick: arrangeOpenMolecule },
      { label: "Recompute", icon: "refresh", onClick: recomputeProject },
      {
        // GitHub asks for confirmation there
        label: "Delete on GitHub\u2026",
        icon: "trash",
        onClick: () => openOnGitHub("/settings"),
        external: true,
        danger: true,
        disabled,
      },
    ];
  };

  /** The project as anyone with its link sees it */
  const openRunMode = () => {
    const { owner, repoName } = GlobalVariables.currentAWSnode;
    // The project stays open in the background, so coming back is instant
    setIsReturningFromMode(true);
    navigate(`/run/${owner}/${repoName}`);
  };

  const shareMenu = () => {
    const disabled = !GlobalVariables.currentRepo;
    return [
      { label: "Run mode", icon: "play", onClick: openRunMode, disabled },
      {
        label: "Share link",
        icon: "link",
        onClick: () => setShareDialog(true),
        disabled,
      },
      {
        label: "Pull request",
        icon: "pullRequest",
        onClick: openPullRequest,
        disabled,
      },
      {
        label: "Export molecule to GitHub",
        icon: "upload",
        onClick: () => setExportPopUp(true),
      },
      { heading: "View on GitHub" },
      {
        label: "Repository",
        icon: "branch",
        onClick: () => openOnGitHub(),
        external: true,
        disabled,
      },
      {
        label: "Read Me",
        icon: "book",
        onClick: () => openFileOnGitHub("README.md"),
        external: true,
        disabled,
      },
      {
        label: "Bill of materials",
        icon: "list",
        onClick: () => openFileOnGitHub("BillOfMaterials.md"),
        external: true,
        disabled,
      },
    ];
  };

  const helpMenu = () => [
    {
      label: "User guide",
      icon: "book",
      onClick: () => navigate("/user-guide"),
    },
    { label: "Report a bug", icon: "bug", onClick: () => openBugReport() },
  ];

  return (
    <>
      <TopBar
        branch={openBranch}
        onBranchClick={openVersionHistory}
        canvasSwitch={
          <>
            <CanvasSwitch
              setExpandedMenu={setExpandedMenu}
              onCollaborate={openCollaborate}
              waiting={waiting.count}
            />
            <AgentButton />
          </>
        }
      >
        <PullRequestNotice
          project={waiting.key}
          requests={waiting.requests}
          onReview={openCollaborate}
        />
        <BarMenu id="top-menu-button" label="Project" items={projectMenu}>
          <MenuIcon name="folder" />
        </BarMenu>
        <SaveButton onClick={save} />
        <BarMenu id="share-menu-button" label="Share" items={shareMenu}>
          <MenuIcon name="share" />
        </BarMenu>
        <BarMenu label="Help" items={helpMenu}>
          <MenuIcon name="help" />
        </BarMenu>
        <button
          id="settings-button"
          type="button"
          className="top-bar-button"
          aria-label="Settings"
          title="Settings"
          onClick={() => setSettingsPopUp(true)}
        >
          <MenuIcon name="settings" />
        </button>
      </TopBar>
      {settingsPopUp ? (
        <SettingsPopUp
          {...{
            setSettingsPopUp,
            initialTab: settingsInitialTab,
            shortCutsOn,
            setShortCuts,
            gridParam,
            axesParam,
            wireParam,
            solidParam,
            setGrid,
            setAxes,
            setWire,
            setSolid,
            saveProject,
            setSaveState,
            setSavePopUp,
            handleRenameProject,
            handleReauthenticate,
          }}
        />
      ) : null}
      {saveVersionDialog ? (
        <SaveVersionDialog
          onClose={() => setSaveVersionDialog(false)}
          onSave={saveVersion}
        />
      ) : null}
      {shareDialog ? (
        <ShareDialog onClose={() => setShareDialog(false)} />
      ) : null}
      {duplicateDialog ? (
        <ProjectNameDialog
          title="Duplicate project"
          action="Duplicate"
          initialName={GlobalVariables.currentRepo?.name + "-copy"}
          onClose={() => setDuplicateDialog(false)}
          onConfirm={executeDuplication}
        />
      ) : null}
      {renameDialog ? (
        <ProjectNameDialog
          title="Rename project"
          action="Rename"
          initialName={GlobalVariables.currentRepo?.name}
          onClose={() => setRenameDialog(false)}
          onConfirm={executeRename}
        />
      ) : null}
      {duplicateCompleteDialog && duplicatedProjectInfo ? (
        <DuplicateCompleteDialog
          onClose={() => setDuplicateCompleteDialog(false)}
          beforeOpening={() =>
            saveChangesFirst("The new project wasn't opened")
          }
          newProjectName={duplicatedProjectInfo.repoName}
          newProjectOwner={duplicatedProjectInfo.owner}
          newProjectRepoName={duplicatedProjectInfo.repoName}
        />
      ) : null}
      {bugReport && authorizedUserOcto ? (
        <BugReportDialog
          onClose={() => setBugReport(null)}
          octokit={authorizedUserOcto}
          reason={bugReport.reason}
          details={bugReport.details}
        />
      ) : null}
    </>
  );
}

// Memoize TopMenu with custom comparison to ignore progress-related props
export default memo(TopMenu, (prevProps, nextProps) => {
  // Return true if props are equal (should NOT re-render)
  // Return false if props are different (should re-render)

  // Ignore changes to progress-related props
  const propsToIgnore = [
    "saveState",
    "savePopUp",
    "setSavePopUp",
    "setSaveState",
  ];

  // Check all other props for changes
  for (const key in nextProps) {
    if (!propsToIgnore.includes(key) && prevProps[key] !== nextProps[key]) {
      return false; // Props changed, should re-render
    }
  }

  return true; // Props are equal (ignoring progress props), should NOT re-render
});
