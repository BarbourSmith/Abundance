import { useEffect } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel";
import { useControls } from "../../hooks/useControls";
import { useAppState } from "../../contexts/index.js";
import { COMPARISON_PARTS } from "../../js/versionComparison.js";

/** What each part of the comparison is called here: what merging would do. */
const PART_LABELS = {
  added: "Adding",
  removed: "Removing",
  unchanged: "Unchanged",
};

// Pull Request icon for PullModeMenu
const PullRequestIcon = ({ size = 22 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <circle cx="6" cy="6" r="2" fill="#c4a3d5" />
    <circle cx="6" cy="18" r="2" fill="#c4a3d5" />
    <line x1="8" y1="6" x2="18" y2="6" stroke="#a18fcf" strokeWidth="2" />
    <line x1="8" y1="18" x2="18" stroke="#a18fcf" strokeWidth="2" />
    <line x1="6" y1="8" x2="6" y2="16" stroke="#a18fcf" strokeWidth="2" />
  </svg>
);

export default function PullModeMenu({
  position,
  id,
  contentCollapsed,
  collapsedOffset,
  setContentCollapsed,
  closeMenu,
  baseRepo,
  headRepo,
  // The branch on each side, and what to call the sides if not by repository
  baseBranch = "main",
  headBranch = "main",
  baseLabel = baseRepo,
  headLabel = headRepo,
  prOwner,
  createPullRequest,
  mergePullRequest,
  closePullRequest,
  isMergeSuccessful,
  canMerge = true,
  isCreatingPR,
  shown = null, // which parts of the comparison show; null until there is one
  onShownChange,
  status = null, // what's going on: { text, isError? } or null
}) {
  const { activeAtom } = useAppState();

  // Ensure the menu is expanded when opened
  useEffect(() => {
    setContentCollapsed(false);
  }, []);

  const headUser = headRepo.split("/")[0];
  const comparisonOnGitHub = `https://github.com/${baseRepo}/compare/${encodeURIComponent(baseBranch)}...${headUser}:${encodeURIComponent(headBranch)}`;

  // What's going on, then a toggle for each part of the comparison
  const statusControls = status?.text
    ? { status: { type: "note", value: status.text } }
    : {};
  const partControls = {};
  if (shown) {
    COMPARISON_PARTS.forEach(({ key }) => {
      partControls[`part-${key}`] = {
        type: "boolean",
        label: PART_LABELS[key],
        value: shown[key],
        onChange: (isShown) => onShownChange({ ...shown, [key]: isShown }),
      };
    });
  }
  const labelControls = {
    "label-Head": {
      label: "Head",
      type: "string",
      value: headLabel,
      disabled: true,
    },
    Arrow: {
      type: "string",
      value: "→",
    },
    "label-Base": {
      type: "string",
      label: "Base",
      value: baseLabel,
      disabled: true,
    },
    space: {
      type: "spacer",
    },
  };

  const spacer = {
    type: "spacer",
  };

  const prHeadButtons = {
    gitcompare: {
      type: "button",
      label: "View GitHub Comparison",
      onClick: () => {
        window.open(comparisonOnGitHub);
      },
    },
    prButton: {
      type: "button",
      label: "Open Pull Request",
      title:
        "Open a new pull request on GitHub to merge changes from the Adding repository into the Removing repository.",
      onClick: () => {
        console.log("Open Pull Request button clicked");
        createPullRequest();
      },
    },
  };
  const prBaseButtons = {
    prOpen: {
      type: "button",
      label: "Open on GitHub",
      onClick: () => {
        window.open(comparisonOnGitHub);
      },
    },
    mergeButton: {
      type: "button",
      label: "Merge Changes",
      // Can't merge until the preview is tied to an exact commit
      disabled: isMergeSuccessful || !canMerge,
      onClick: () => {
        mergePullRequest();
      },
    },
    closeButton: {
      type: "button",
      label: "Close Pull Request",
      onClick: () => {
        closePullRequest();
      },
    },
  };

  // Show merge options only if prOwner is specified (indicating this is the base repo owner)
  const prButtons = prOwner ? { ...prBaseButtons } : { ...prHeadButtons };
  const inputParamsConfig = {
    ...labelControls,
    ...statusControls,
    ...partControls,
    spacer,
    ...prButtons,
  };

  // The controls are made again from inputParamsConfig when any of these change
  const [, , { controls }] = useControls(inputParamsConfig, [
    activeAtom,
    status?.text,
    shown,
    prOwner,
    isMergeSuccessful,
    canMerge,
    baseBranch,
    headBranch,
    baseLabel,
    headLabel,
  ]);

  const screenHeight = window.innerHeight;
  const place = position || { top: screenHeight / 2 - 10, left: 10 };

  return (
    <div>
      <SimpleControlPanel
        controls={controls}
        id={id}
        position={place}
        title={"Pull Request Comparison"}
        minWidth={280}
        initialCollapsed={false}
        // Down to the window's bottom edge: with the status, the toggles and
        // the owner's buttons, half the window hid Merge and Close
        maxHeight={screenHeight - place.top - 30}
        contentCollapsed={contentCollapsed}
        setContentCollapsed={setContentCollapsed}
        closeMenu={closeMenu}
        collapsedOffset={collapsedOffset || [45, 0]}
        collapsedIcon={PullRequestIcon}
        activeAtom={activeAtom}
      />
    </div>
  );
}
