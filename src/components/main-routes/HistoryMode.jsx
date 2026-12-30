import React, { useEffect, useMemo, useRef, useState } from "react";
import useWindowSize from "../../hooks/useWindowSize.js";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import AppWindow from "../secondary/AppWindow.jsx";
import GlobalVariables from "../../js/globalvariables.js";
import { Octokit } from "../../js/githubClient.js";
import {
  branchNameProblem,
  branchTip,
  createBranch,
  listBranches,
  rememberBranch,
  rememberedBranch,
  toBranchName,
} from "../../js/projectBranches.js";
import {
  addVersions,
  fetchVersion,
  listVersions,
  loadNextAt,
  parseVersion,
  pinImportedFiles,
  revertToVersion,
  saveProjectFile,
  SAVED_BEFORE_SWITCHING,
  updateIndexAfterRevert,
  versionName,
} from "../../js/projectVersions.js";
import {
  comparisonGeometry,
  describeComparison,
} from "../../js/versionComparison.js";
import { VersionSession, whenComputed } from "../../js/versionSession.js";
import { Status } from "../../prototypes/observableEntity.js";
import {
  isSideBySide,
  sideMenuSpot,
  TOP_BAR_HEIGHT,
} from "../../js/editorLayout.js";
import ReadmePanel from "../secondary/ReadmePanel.jsx";
import CodeWindow from "../secondary/codeWindow.jsx";
import ParamsMenu from "../secondary/ParamsMenu.jsx";
import { useProgressBar } from "../secondary/ProgressBarManager.jsx";
import TopBar from "../secondary/TopBar.jsx";
import VersionHistoryPanel from "../secondary/VersionHistoryPanel.jsx";
import FlowCanvas from "./flowCanvas.jsx";
import LowerHalf from "./lowerHalf.jsx";

// Import contexts
import {
  useAuth,
  useAppState,
  useFileImport,
  useRendering,
} from "../../contexts/index.js";

import "../../styles/HistoryMode.css";

/** Stands for the editor's unsaved changes in the list of versions. */
const UNSAVED = "unsaved";
/** Stands for the project open in the editor, which needs no loading. */
const LIVE = "live";

// The panel takes this much off the side of the window, or on a narrow one
// this share of the bottom. Both must match HistoryMode.css.
const PANEL_WIDTH = 320;
const NARROW_WINDOW = 700;
const NARROW_PANEL_SHARE = 0.45;

// Project files kept after loading, so going back and forth is quick. A big
// project's is several megabytes.
const KEPT_PROJECT_FILES = 6;

const noop = () => {};
const NO_SHORTCUTS = {};

/**
 * The size of the window, less the panel. On a phone on its side the panel
 * covers the canvas half instead, so nothing is taken off.
 */
function useModelArea() {
  const { width, height } = useWindowSize();
  return useMemo(() => {
    if (isSideBySide({ width, height })) return { width, height };
    return width < NARROW_WINDOW
      ? { width, height: height * (1 - NARROW_PANEL_SHARE) }
      : { width: width - PANEL_WIDTH, height };
  }, [width, height]);
}

const NO_SELECTION = {
  mode: "view",
  viewedId: null,
  comparedIds: [],
  otherBranch: null,
};

/**
 * What the address asks for: ?version=<id>, ?compare=<older>...<newer>, or
 * ?with=<branch> to compare the branch shown with another.
 */
function selectionFromAddress(searchParams) {
  const otherBranch = searchParams.get("with");
  if (otherBranch) return { ...NO_SELECTION, mode: "compare", otherBranch };
  const compared = searchParams.get("compare")?.split("...") ?? [];
  if (compared.length === 2 && compared.every(Boolean)) {
    return { ...NO_SELECTION, mode: "compare", comparedIds: compared };
  }
  return { ...NO_SELECTION, viewedId: searchParams.get("version") };
}

/** The same text, beginning a sentence. */
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** The project's default branch, if the editor has loaded its repository. */
function knownDefaultBranch(owner, repoName) {
  const repo = GlobalVariables.currentRepo;
  const isThisProject =
    repo?.full_name?.toLowerCase() === `${owner}/${repoName}`.toLowerCase();
  return isThisProject ? (repo.default_branch ?? null) : null;
}

/** Said once a version has computed, if there's something to say. */
function describeResult({ value, failure, stuck }) {
  if (value) {
    return failure && { text: `Part of it failed. ${failure}`, isError: true };
  }
  if (failure) {
    return { text: `It couldn't be computed. ${failure}`, isError: true };
  }
  if (stuck) {
    return { text: `It didn't finish computing. ${stuck}`, isError: true };
  }
  return { text: "Nothing is connected to its output, so there's no shape." };
}

/**
 * The version history of one branch of a project: look at the model at any
 * point, see what changed between two versions or from another branch, and go
 * back to a version. Nothing here edits the project; reverting adds a new
 * version on top of the others. For most projects the one branch is all
 * there is, and it's never mentioned.
 *
 * @prop {VersionSession} session - Lasts while the page shows this project
 * @prop {string|null} branch - The branch shown: null for the default one
 * @prop {string|null} defaultBranch - Its name, once known
 * @prop {object[]|null} branches - The project's branches, once listed
 * @prop {Function} reloadBranches - Lists them again; resolves to the list
 * @prop {Function} showBranch - Shows another branch in place of this one
 * @prop {object} asked - What the address asked to see of this branch
 */
function BranchHistory({
  owner,
  repoName,
  session,
  branch,
  defaultBranch,
  branches,
  reloadBranches,
  showBranch,
  asked,
}) {
  const { authorizedUserOcto, isRestoringSession, setIsReturningFromMode } =
    useAuth();
  const { activeAtom, setActiveAtom, setNotification } = useAppState();
  const { renderProgress, renderBarVisible, renderStage, outdatedMesh } =
    useRendering();
  const { fetchFileContent, fetchRawFileContent } = useFileImport();
  const navigate = useNavigate();
  const [, setSearchParams] = useSearchParams();

  const [savedVersions, setSavedVersions] = useState([]);
  const [nextPage, setNextPage] = useState(1); // null when all are listed
  const [listing, setListing] = useState("loading");
  const [listError, setListError] = useState(null);

  const [mode, setMode] = useState(asked.mode);
  // The version viewed, or null for the current one
  const [viewedId, setViewedId] = useState(asked.viewedId);
  // Up to two versions to compare, in the order they were checked
  const [comparedIds, setComparedIds] = useState(asked.comparedIds);
  // The branch this one is compared with, in place of two of its versions
  const [otherBranch, setOtherBranch] = useState(asked.otherBranch);
  // The new branch being named: { text }, or null
  const [naming, setNaming] = useState(null);
  // What's being done about branches, for the dialog and the menu
  const [branchWork, setBranchWork] = useState(null);
  const [status, setStatus] = useState(null);
  const [comparison, setComparison] = useState(null);
  const [shown, setShown] = useState({
    added: true,
    removed: true,
    unchanged: true,
  });
  const [reverting, setReverting] = useState(null); // the version to confirm
  const [isReverting, setIsReverting] = useState(false);
  const [expandedMenu, setExpandedMenu] = useState("none");

  const modelArea = useModelArea();
  const canvasCovered = isSideBySide(modelArea);
  const meshRef = useRef();
  const isOwner =
    authorizedUserOcto != null &&
    GlobalVariables.currentUser?.toLowerCase() === owner.toLowerCase();

  useProgressBar(
    "render-history",
    // A version with no output never reaches 100%
    renderBarVisible && Boolean(status?.isBusy),
    renderProgress,
    renderStage || "Rendering",
    true,
  );

  // -- The list of versions ---------------------------------------------------

  // The project in the editor belongs to the branch it was opened on. On any
  // other branch, every version comes from GitHub.
  const live =
    session.live && session.liveBranch === branch ? session.live : null;
  const unsavedChanges = live?.hasUnsavedChanges;
  const versions = unsavedChanges
    ? [{ id: UNSAVED, unsaved: true }, ...savedVersions]
    : savedVersions;
  const currentId = versions[0]?.id;
  // The project in the editor is the current version, unless it has changes
  // that aren't in any version yet
  const sourceOf = (id) => (live && id === currentId ? LIVE : id);

  const client = () =>
    authorizedUserOcto ??
    new Octokit({ headers: { "X-GitHub-Api-Version": "2022-11-28" } });

  const loadMore = async (wantedIds = []) => {
    if (nextPage === null) return; // they're all listed
    setListing("loading");
    let page = nextPage;
    let found = savedVersions;
    try {
      // A link can point further back than the first page
      do {
        const result = await listVersions(client(), {
          owner,
          repo: repoName,
          branch: branch ?? undefined,
          page,
        });
        found = addVersions(found, result.versions);
        page = result.hasMore ? page + 1 : null;
      } while (
        page !== null &&
        wantedIds.some((id) => !found.some((version) => version.id === id))
      );
      setListing("ready");
    } catch (error) {
      setListError(error.message);
      setListing("failed");
    }
    setSavedVersions(found);
    setNextPage(page);
  };

  // Only once: asked again, it would list the page after
  const listingBegun = useRef(false);
  useEffect(() => {
    if (isRestoringSession || listingBegun.current) return;
    listingBegun.current = true;
    loadMore([asked.viewedId, ...asked.comparedIds].filter(Boolean));
  }, [isRestoringSession]);

  useEffect(() => {
    GlobalVariables.meshRef = meshRef;
    GlobalVariables.fetchFileContent = fetchFileContent;
    GlobalVariables.fetchRawFileContent = fetchRawFileContent;
    return () => {
      GlobalVariables.meshRef = null;
      GlobalVariables.fetchFileContent = null;
      GlobalVariables.fetchRawFileContent = null;
    };
  }, [fetchFileContent, fetchRawFileContent]);

  useEffect(() => {
    const onNotification = ({ detail }) =>
      setNotification(detail.message, detail.type || "error");
    window.addEventListener("user-notification", onNotification);
    return () =>
      window.removeEventListener("user-notification", onNotification);
  }, [setNotification]);

  // -- Showing the chosen version or comparison -------------------------------

  const projectFiles = useRef(new Map()); // promises of their text, by id
  const getProject = async (id) => {
    const files = projectFiles.current;
    if (!files.has(id)) {
      if (files.size >= KEPT_PROJECT_FILES) {
        files.delete(files.keys().next().value);
      }
      files.set(
        id,
        fetchVersion(authorizedUserOcto, { owner, repo: repoName, id }),
      );
    }
    try {
      // Parsed again each time: atoms keep and change parts of what they load
      const project = parseVersion(await files.get(id));
      return pinImportedFiles(project, { owner, repo: repoName, id });
    } catch (error) {
      files.delete(id);
      throw error;
    }
  };

  const viewed = viewedId ?? currentId;
  const viewedSource = viewedId === null && live ? LIVE : sourceOf(viewed);
  const comparing = mode === "compare";
  const [newer, older] = versions.filter(({ id }) => comparedIds.includes(id));

  // What this branch is called, and the one it's compared with, if any
  const branchName = branch ?? defaultBranch;
  const other =
    comparing && otherBranch
      ? (branches?.find(({ name }) => name === otherBranch) ?? null)
      : null;
  // Two branches are compared as a pull request between them would be: the
  // default branch is what the other one's changes are measured against
  const thisIsBase = branch === null;
  const branchSides = other &&
    currentId && {
      base: thisIsBase ? branchName : other.name,
      head: thisIsBase ? other.name : branchName,
    };

  // The two sides of the comparison, the earlier one first: where each comes
  // from, and what to call it
  let sides = null;
  if (branchSides) {
    const here = {
      source: sourceOf(currentId),
      name: `the ${branchName} branch`,
    };
    const there = { source: other.id, name: `the ${other.name} branch` };
    sides = thisIsBase ? [here, there] : [there, here];
  } else if (comparing && !otherBranch && older) {
    sides = [older, newer].map((version) => ({
      source: sourceOf(version.id),
      name: versionName(version),
    }));
  }
  const olderSource = sides?.[0].source ?? null;
  const newerSource = sides?.[1].source ?? null;

  useEffect(() => {
    if (isRestoringSession) return undefined;
    const controller = new AbortController();
    const { signal } = controller;

    const showVersion = async (source) => {
      setComparison(null);
      let top;
      if (source === LIVE) {
        top = session.showLive();
        setActiveAtom(top);
        if (top.status === Status.READY) {
          setStatus(null);
          return;
        }
      } else {
        setStatus({ text: "Loading this version…", isBusy: true });
        top = await session.showVersion(
          source,
          () => getProject(source),
          signal,
        );
        signal.throwIfAborted();
        setActiveAtom(top);
      }
      setStatus({ text: "Computing this version…", isBusy: true });
      const result = await whenComputed(top, signal);
      if (result.value && source !== LIVE) {
        session.outputs.set(source, result.value);
      }
      setStatus(describeResult(result) || null);
    };

    const outputOf = async ({ source, name }) => {
      setStatus({ text: `Computing ${name}…`, isBusy: true });
      try {
        return source === LIVE
          ? await session.liveOutput(signal)
          : await session.outputOf(source, () => getProject(source), signal);
      } catch (error) {
        signal.throwIfAborted();
        throw new Error(
          `${sentence(name)} couldn't be computed. ${error.message}`,
        );
      }
    };

    const showComparison = async () => {
      // No atom is active, so none of them draws over the comparison
      setActiveAtom(null);
      setComparison(null);
      GlobalVariables.resetView();
      const before = await outputOf(sides[0]);
      const after = await outputOf(sides[1]);
      setStatus({ text: "Comparing the two versions…", isBusy: true });
      const result = await session.compare(before, after, signal);
      signal.throwIfAborted();
      setComparison(result);
      setStatus(describeComparison(result));
    };

    let showing;
    if (!comparing && viewedSource) showing = showVersion(viewedSource);
    else if (olderSource) showing = showComparison();
    else {
      setComparison(null);
      setStatus(null);
    }
    showing?.catch((error) => {
      if (signal.aborted) return; // another version was chosen
      console.error("Couldn't show the version:", error);
      setStatus({ text: error.message, isError: true });
    });
    return () => controller.abort();
  }, [
    session,
    isRestoringSession,
    comparing,
    viewedSource,
    olderSource,
    newerSource,
  ]);

  useEffect(() => {
    if (!comparison) return;
    GlobalVariables.writeToDisplay(comparisonGeometry(comparison, shown), {
      project: session.projectId,
    });
  }, [comparison, shown]);

  // Keep the address in step, so it can be shared or reloaded
  useEffect(() => {
    const shareable = (id) => id && id !== UNSAVED;
    const params = {};
    if (branch) params.branch = branch;
    if (!comparing) {
      if (shareable(viewedId)) params.version = viewedId;
    } else if (otherBranch) {
      params.with = otherBranch;
    } else if (older && shareable(newer.id)) {
      params.compare = `${older.id}...${newer.id}`;
    }
    if (listing !== "loading") setSearchParams(params, { replace: true });
  }, [listing, branch, comparing, otherBranch, viewedId, older?.id, newer?.id]);

  // A branch to compare with that the project doesn't have (any more)
  useEffect(() => {
    if (otherBranch && branches && !other && comparing) setOtherBranch(null);
  }, [otherBranch, branches, other, comparing]);

  const changeMode = (nextMode) => {
    if (nextMode === "compare" && !older) {
      // Start with what the viewed version and the current one differ in, or
      // for the current one, what its last save changed
      const index = versions.findIndex(({ id }) => id === viewed);
      const other = index > 0 ? viewed : versions[1]?.id;
      setComparedIds([other, currentId].filter(Boolean));
    }
    setMode(nextMode);
  };

  const pick = (id) => {
    if (!comparing) setViewedId(id);
    else if (comparedIds.includes(id)) {
      setComparedIds(comparedIds.filter((other) => other !== id));
    } else {
      // A third one takes the place of the one checked longest ago
      setComparedIds([...comparedIds, id].slice(-2));
    }
  };

  // -- Reverting --------------------------------------------------------------

  const revert = async (version) => {
    setIsReverting(true);
    try {
      const project = await getProject(version.id);
      const result = await revertToVersion(authorizedUserOcto, {
        owner,
        repo: repoName,
        branch: branch ?? undefined,
        version,
        project,
        unsavedProject: unsavedChanges ? session.unsavedProject() : undefined,
      });
      // The index lists the project as it is on its default branch
      if (result.committed && branch === null) {
        updateIndexAfterRevert({ owner, repo: repoName, project }).catch(
          (error) => console.warn("Couldn't update the project index:", error),
        );
      }
      // Open the project afresh, as it is now, on this branch
      session.discard();
      setIsReturningFromMode(false);
      rememberBranch(owner, repoName, branch);
      loadNextAt(`${owner}/${repoName}`, version.id);
      setNotification(
        result.committed
          ? `Reverted to the version from ${versionName(version)}.`
          : `The project already matches the version from ${versionName(version)}.`,
        "notice",
      );
      navigate(`/${owner}/${repoName}`);
    } catch (error) {
      console.error("Couldn't revert the project:", error);
      setNotification(`Couldn't revert the project: ${error.message}`, "error");
      setIsReverting(false);
      setReverting(null);
    }
  };

  const leave = (path) => {
    // The editor picks the project up where the user left it, if it's there.
    // What it had open is no use to it once another branch was switched to.
    if (session.live && !live) session.discard();
    setIsReturningFromMode(path !== "/" && live !== null);
    navigate(path);
  };

  const backToProject = () => {
    if (!isOwner) return leave(`/run/${owner}/${repoName}`);
    // The editor opens the branch its owner was looking at
    rememberBranch(owner, repoName, branch);
    leave(`/${owner}/${repoName}`);
  };

  // -- Branches ---------------------------------------------------------------

  /**
   * Save what the editor hasn't yet, before this branch is left behind: the
   * editor opens another branch from GitHub, without them.
   * @returns {Promise<boolean>} Whether it's safe to go on
   */
  const saveUnsavedChanges = async () => {
    if (!unsavedChanges || !isOwner) return true;
    try {
      await saveProjectFile(authorizedUserOcto, {
        owner,
        repo: repoName,
        branch: branch ?? undefined,
        content: session.unsavedProject(),
        message: SAVED_BEFORE_SWITCHING,
      });
      session.markLiveSaved();
      return true;
    } catch (error) {
      console.error("Couldn't save before leaving the branch:", error);
      setNotification(
        `Your unsaved changes couldn't be saved, so nothing was changed: ${error.message}`,
        "error",
      );
      return false;
    }
  };

  const switchBranch = async (name) => {
    if (name === branchName || branchWork) return;
    setBranchWork("Switching…");
    try {
      if (!(await saveUnsavedChanges())) return;
      if (unsavedChanges) await reloadBranches(); // this one has a new version
      // Where the editor opens the project from now on
      if (isOwner) {
        rememberBranch(owner, repoName, name === defaultBranch ? null : name);
      }
      showBranch(name);
    } finally {
      setBranchWork(null);
    }
  };

  // A branch starts from the version on screen: an earlier one, or else the
  // newest, with whatever the editor hasn't saved yet
  const viewedVersion = versions.find(({ id }) => id === viewed);
  const viewingEarlier =
    !comparing &&
    viewed !== currentId &&
    viewedVersion !== undefined &&
    !viewedVersion.unsaved;
  const newBranchName = toBranchName(naming?.text ?? "");
  const newBranchProblem = branchNameProblem(
    newBranchName,
    (branches ?? []).map(({ name }) => name),
  );

  const createNewBranch = async () => {
    setBranchWork("Creating…");
    try {
      if (!(await saveUnsavedChanges())) return;
      const from = viewingEarlier
        ? viewed
        : await branchTip(authorizedUserOcto, {
            owner,
            repo: repoName,
            branch: branchName,
          });
      await createBranch(authorizedUserOcto, {
        owner,
        repo: repoName,
        name: newBranchName,
        from,
      });
      await reloadBranches();
      rememberBranch(owner, repoName, newBranchName);
      setNotification(
        `You're now on the new branch "${newBranchName}". Changes you save are kept on it.`,
        "notice",
      );
      showBranch(newBranchName);
    } catch (error) {
      console.error("Couldn't create the branch:", error);
      setNotification(`Couldn't create the branch: ${error.message}`, "error");
    } finally {
      setBranchWork(null);
      setNaming(null);
    }
  };

  /** Open the page that proposes merging one branch into another. */
  const openPullRequest = async ({ base, head }) => {
    if (branchWork) return;
    setBranchWork("Saving…");
    try {
      if (!(await saveUnsavedChanges())) return;
    } finally {
      setBranchWork(null);
    }
    // That page works from GitHub, and leaves no project open
    session.discard();
    setIsReturningFromMode(false);
    const project = `${owner}/${repoName}`;
    navigate(
      `/pull/${project}/${project}?${new URLSearchParams({ base, head })}`,
    );
  };

  // Only the owner makes branches, so anyone else has nothing to choose from
  // until there's a second one
  const branchMenu =
    branches && branchName && (isOwner || branches.length > 1)
      ? {
          name: branchName,
          busy: branchWork,
          items: () => [
            { heading: "Switch to" },
            ...branches.map(({ name }) => ({
              label: name,
              icon: name === branchName ? "check" : "branch",
              onClick: () => switchBranch(name),
            })),
            ...(isOwner
              ? [
                  {
                    label: "New branch\u2026",
                    icon: "plus",
                    onClick: () => setNaming({ text: "" }),
                  },
                ]
              : []),
            ...(isOwner && branch !== null
              ? [
                  {
                    label: `Pull request into ${defaultBranch}\u2026`,
                    icon: "pullRequest",
                    onClick: () =>
                      openPullRequest({ base: defaultBranch, head: branch }),
                  },
                ]
              : []),
          ],
        }
      : null;

  // Offered when comparing, once the project has a branch to compare with
  const otherBranches = (branches ?? [])
    .map(({ name }) => name)
    .filter((name) => name !== branchName);

  return (
    <div className="history-mode">
      <TopBar
        tag="Read only"
        branch={branch}
        showPath={!comparing}
        onLeave={() => leave("/")}
      />
      <div
        className="history-editor"
        hidden={comparing}
        style={{ width: modelArea.width }}
      >
        <ParamsMenu
          position={sideMenuSpot(modelArea, 0)}
          id={"history-params-panel"}
          contentCollapsed={expandedMenu !== "params"}
          setContentCollapsed={() => setExpandedMenu("params")}
          closeMenu={() => setExpandedMenu("none")}
          initialCollapsed={true}
          collapsedOffset={[45, 0]}
          readOnly
        />
        <ReadmePanel
          activeAtom={activeAtom}
          id="history-readme-panel"
          position={sideMenuSpot(modelArea, 1)}
          contentCollapsed={expandedMenu !== "readme"}
          setContentCollapsed={() => setExpandedMenu("readme")}
          closeMenu={() => setExpandedMenu("none")}
          initialCollapsed={true}
          maxHeight={modelArea.height / 2}
          collapsedOffset={[45, -45]}
        />
        <CodeWindow activeAtom={activeAtom} readOnly />
        <FlowCanvas
          {...{
            activeAtom,
            authorizedUserOcto,
            setActiveAtom,
            setSavePopUp: noop,
            setSaveState: noop,
            shortCuts: NO_SHORTCUTS,
            setUserNotification: setNotification,
            setExpandedMenu,
            windowSize: modelArea,
            topInset: TOP_BAR_HEIGHT,
            saveProject: null,
            isPreview: true,
          }}
        />
      </div>
      <div className="parent flex-parent" id="lowerHalf">
        <LowerHalf
          windowSize={
            comparing
              ? {
                  width: canvasCovered
                    ? Math.ceil(modelArea.width / 2)
                    : modelArea.width,
                  height: modelArea.height - TOP_BAR_HEIGHT,
                }
              : modelArea
          }
          fullHeight={comparing}
          canExpand={!canvasCovered}
          ref={meshRef}
        />
      </div>
      <VersionHistoryPanel
        versions={versions}
        mode={mode}
        onModeChange={changeMode}
        selectedIds={comparing ? comparedIds : [viewed]}
        onPick={pick}
        status={
          status ?? (outdatedMesh ? { text: "Drawing the model…" } : null)
        }
        shown={shown}
        onShownChange={setShown}
        onRevert={isOwner ? setReverting : undefined}
        listing={listing}
        listError={listError}
        hasMore={nextPage !== null}
        onLoadMore={() => loadMore()}
        backLabel={isOwner ? "Back to Editor" : "Back to Project"}
        onBack={backToProject}
        branchMenu={branchMenu}
        otherBranches={otherBranches}
        otherBranch={comparing ? otherBranch : null}
        onOtherBranchChange={setOtherBranch}
        branchSides={branchSides || null}
        onPullRequest={
          isOwner && branchSides && !branchWork
            ? () => openPullRequest(branchSides)
            : undefined
        }
      />

      {naming && (
        <dialog
          open
          className="share-dialog dialog-shell dialog-scroll version-confirm"
          onKeyDown={(e) => {
            if (e.key === "Escape" && !branchWork) setNaming(null);
          }}
        >
          <h3>New Branch</h3>
          <p>
            A branch is a copy of the project to try changes on. It starts as{" "}
            {viewingEarlier ? (
              <>
                the version from <strong>{versionName(viewedVersion)}</strong>
              </>
            ) : (
              <>
                <strong>{branchName}</strong> is now
              </>
            )}
            , and what you save on it stays on it until you merge it back with a
            pull request.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newBranchProblem && !branchWork) createNewBranch();
            }}
          >
            <input
              autoFocus
              type="text"
              className="version-branch-name"
              aria-label="Branch name"
              placeholder="Branch name"
              value={naming.text}
              disabled={Boolean(branchWork)}
              onChange={(e) => setNaming({ text: e.target.value })}
            />
            <p className="version-branch-hint" role="status">
              {naming.text.trim() === ""
                ? "\u00a0"
                : (newBranchProblem ??
                  (newBranchName !== naming.text
                    ? `It will be called "${newBranchName}".`
                    : "\u00a0"))}
            </p>
            <div className="dialog-actions">
              <button
                type="button"
                className="abundance-button abundance-button-secondary"
                disabled={Boolean(branchWork)}
                onClick={() => setNaming(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="abundance-button abundance-button-primary"
                disabled={Boolean(newBranchProblem) || Boolean(branchWork)}
              >
                {branchWork ?? "Create Branch"}
              </button>
            </div>
          </form>
        </dialog>
      )}

      {reverting && (
        <AppWindow
          id="revert-project"
          title="Revert this project?"
          onClose={() => {
            if (!isReverting) setReverting(null);
          }}
          compact
        >
          <div className="app-window-main">
            <div className="app-window-body">
              <p>
                The project goes back to the version from{" "}
                <strong>{versionName(reverting)}</strong>, as a new version.
              </p>
              <p>
                Every version stays in the history
                {unsavedChanges
                  ? ", and your unsaved changes are saved as one first"
                  : ""}
                , so you can always go back.
              </p>
            </div>
            <div className="app-window-foot">
              <button
                type="button"
                className="app-window-button"
                data-autofocus
                onClick={() => setReverting(null)}
                disabled={isReverting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="app-window-button app-window-button-primary"
                onClick={() => revert(reverting)}
                disabled={isReverting}
              >
                {isReverting ? "Reverting..." : "Revert"}
              </button>
            </div>
          </div>
        </AppWindow>
      )}
    </div>
  );
}

/**
 * A project's version history. It sets the editor's project aside for as long
 * as the page is open, and shows one of the project's branches at a time.
 */
function ProjectHistory({ owner, repoName }) {
  const { authorizedUserOcto, isRestoringSession } = useAuth();
  const { setActiveAtom, setNotification } = useAppState();
  const [searchParams] = useSearchParams();

  const [session] = useState(() => new VersionSession(owner, repoName));
  useEffect(() => {
    session.begin();
    return () => setActiveAtom(session.end());
  }, [session]);

  const [defaultBranch, setDefaultBranch] = useState(() =>
    knownDefaultBranch(owner, repoName),
  );
  const [branches, setBranches] = useState(null); // null until listed

  // The branch the address names, or else the one the editor would open
  const [first] = useState(() => ({
    branch: searchParams.get("branch") ?? rememberedBranch(owner, repoName),
    asked: selectionFromAddress(searchParams),
  }));
  const [chosen, setChosen] = useState(first.branch);
  const [hasSwitched, setHasSwitched] = useState(false);
  const branch = chosen && chosen !== defaultBranch ? chosen : null;

  const reloadBranches = async () => {
    try {
      const listed = await listBranches(
        authorizedUserOcto ??
          new Octokit({ headers: { "X-GitHub-Api-Version": "2022-11-28" } }),
        { owner, repo: repoName, defaultBranch: defaultBranch ?? undefined },
      );
      setDefaultBranch(listed.defaultBranch);
      setBranches(listed.branches);
      return listed.branches;
    } catch (error) {
      // The history works without them, on the branch it has
      console.warn("Couldn't list the project's branches:", error);
      return null;
    }
  };
  useEffect(() => {
    if (!isRestoringSession) reloadBranches();
  }, [isRestoringSession]);

  const showBranch = (name) => {
    setHasSwitched(true);
    setChosen(name);
  };

  // A branch remembered from an earlier visit, or named by an old link, may
  // have been deleted since
  useEffect(() => {
    if (!branch || !branches) return;
    if (branches.some(({ name }) => name === branch)) return;
    if (rememberedBranch(owner, repoName) === branch) {
      rememberBranch(owner, repoName, null);
    }
    setNotification(
      `This project no longer has a branch called "${branch}", so its main versions are shown.`,
      "warning",
      10000,
    );
    showBranch(null);
  }, [branch, branches]);

  return (
    <BranchHistory
      // Another branch has its own versions: begin again with those
      key={branch ?? ""}
      {...{ owner, repoName, session, branch, defaultBranch, branches }}
      reloadBranches={reloadBranches}
      showBranch={showBranch}
      asked={hasSwitched ? NO_SELECTION : first.asked}
    />
  );
}

export default function HistoryMode() {
  const { owner, repoName } = useParams();
  // Another project's history is a new page, not a change to this one
  return (
    <ProjectHistory
      key={`${owner}/${repoName}`}
      owner={owner}
      repoName={repoName}
    />
  );
}
