import React, { useEffect, useLayoutEffect, useState, useRef } from "react";
import useWindowSize from "../../hooks/useWindowSize.js";
import ThreeContext from "../render/ThreeContext.jsx";
import ReplicadMesh from "../render/ReplicadMesh.jsx";
import NonReplicadMesh from "../render/NonReplicadMesh.jsx";
import ReferenceMeshes from "../render/ReferenceMeshes.jsx";
import WireframeMesh from "../render/WireframeMesh.jsx";
import GlobalVariables from "../../js/globalvariables.js";

import ChangeMode from "../secondary/ChangeMode.jsx";
import PullModeMenu from "../secondary/PullModeMenu.jsx";
import {
  comparisonGeometry,
  describeComparison,
} from "../../js/versionComparison.js";
import { VersionSession } from "../../js/versionSession.js";
import { useNavigate, useParams, useLocation } from "react-router-dom";

// Import contexts
import {
  useAuth,
  useAppState,
  useRendering,
  useFileImport,
} from "../../contexts/index.js";
import { useProgressBar } from "../secondary/ProgressBarManager.jsx";
import {
  syncHeadWithBase,
  pullRequestBody,
  pullRequestHeadMismatch,
  pullRequestTitle,
  NO_CACHE,
} from "../../js/pullRequestSync.js";
import { describeConflictValue, mergeProjects } from "../../js/projectMerge.js";
import { withGitHubToken } from "../../js/indexApi.js";

/**
 * Fetches a project's serialized data from GitHub
 * Tries master branch first, falls back to main
 */
function fetchGithubProjectSerialzed(owner, repo) {
  // Add cache-busting query parameter to force fresh data on every fetch
  const cacheBust = `?bust=${Date.now()}`;
  const fetchUrl = (branch) =>
    `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/project.abundance${cacheBust}`;

  return fetch(fetchUrl("master"))
    .then((res) => {
      if (!res.ok) throw new Error("Master branch not found");
      return res.json();
    })
    .catch(() =>
      fetch(fetchUrl("main")).then((res) => {
        if (!res.ok) throw new Error("Main branch not found");
        return res.json();
      }),
    )
    .then((project) => {
      return project;
    });
}

/**
 * Fetches both sides of a pull request comparison, showing what the base
 * would look like after merging:
 * - base: the base branch's latest commit
 * - head: the head's changes merged onto it (see projectMerge.js). Showing the
 *   head as-is would show every change made on the base since the fork last
 *   merged it as if the pull request were undoing it.
 * Projects are loaded by commit SHA: raw.githubusercontent.com caches branch
 * names for up to five minutes, which would show a stale project right after
 * a save or update. Falls back to both branch tips if the GitHub API fails,
 * returning the error as fallbackError. conflicts lists values changed on both
 * sides; the preview shows the head's value for those. headSha and headBranch
 * say which commit the head preview shows, and baseBranch which branch it
 * would merge into; the fallback has none of them, since it loads branch
 * names that may be cached.
 *
 * `branches` names the branch on each side ({ base, head }), as for a pull
 * request between two branches of one project. Without it, both sides are
 * read at "main", or failing that "master".
 */
async function fetchComparisonProjects(
  baseOwner,
  baseRepo,
  headOwner,
  headRepo,
  octo,
  branches = null,
) {
  // Pass values as params, not in the route: Octokit treats ":name" in a route
  // as a placeholder, which breaks "owner:sha" in compare URLs. The browser
  // may reuse GitHub API responses for 60 seconds; NO_CACHE makes it ask again.
  const githubGet = async (route, params) => {
    if (octo) {
      return (
        await octo.request(`GET ${route}`, { ...params, headers: NO_CACHE })
      ).data;
    }
    const path = route.replace(/{(\w+)}/g, (_, key) =>
      encodeURIComponent(params[key]),
    );
    const res = await fetch(`https://api.github.com${path}`, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status} for ${path}`);
    return res.json();
  };
  const getBranchSha = async (owner, repo, branch) =>
    (
      await githubGet("/repos/{owner}/{repo}/git/ref/{ref}", {
        owner,
        repo,
        ref: `heads/${branch}`,
      })
    ).object.sha;
  const fetchProjectAt = async (owner, repo, sha) => {
    const res = await fetch(
      `https://raw.githubusercontent.com/${owner}/${repo}/${sha}/project.abundance`,
    );
    if (!res.ok) throw new Error(`No project.abundance in ${owner}/${repo}`);
    return res.json();
  };

  let firstError;
  const branchesToTry = branches
    ? [branches]
    : ["main", "master"].map((branch) => ({ base: branch, head: branch }));
  for (const { base: baseBranch, head: headBranch } of branchesToTry) {
    try {
      const [baseSha, headSha] = await Promise.all([
        getBranchSha(baseOwner, baseRepo, baseBranch),
        getBranchSha(headOwner, headRepo, headBranch),
      ]);
      const compare = await githubGet(
        "/repos/{owner}/{repo}/compare/{basehead}",
        {
          owner: baseOwner,
          repo: baseRepo,
          basehead: `${baseSha}...${headOwner}:${headSha}`,
        },
      );
      const mergeBaseSha = compare.merge_base_commit.sha;
      const [baseProject, headProject, mergeBaseProject] = await Promise.all([
        fetchProjectAt(baseOwner, baseRepo, baseSha),
        fetchProjectAt(headOwner, headRepo, headSha),
        mergeBaseSha === baseSha
          ? null
          : fetchProjectAt(baseOwner, baseRepo, mergeBaseSha),
      ]);
      const previewed = { headSha, headBranch, baseBranch };
      if (!mergeBaseProject)
        return { baseProject, headProject, conflicts: [], ...previewed };
      const { merged, conflicts } = mergeProjects(
        mergeBaseProject,
        baseProject,
        headProject,
      );
      return { baseProject, headProject: merged, conflicts, ...previewed };
    } catch (err) {
      // Try the next branch name, then fall back to the tips below.
      // Report the first error: "main" is the usual branch.
      firstError = firstError ?? err;
    }
  }
  // Two named branches have no other names to fall back on
  if (branches) throw firstError;
  console.warn("Could not compare against the merge base:", firstError);
  const [baseProject, headProject] = await Promise.all([
    fetchGithubProjectSerialzed(baseOwner, baseRepo),
    fetchGithubProjectSerialzed(headOwner, headRepo),
  ]);
  return { baseProject, headProject, fallbackError: firstError };
}

/**
 * What to call the two sides of a pull request. Two branches of one project
 * go by their own names; anything else by its project's.
 * @param {object} sides - baseOwner, baseRepo, headOwner, headRepo
 * @param {{base: string, head: string}|null} branches - The branch on each
 *   side, if known
 * @returns {{byBranch: boolean, baseName: string, headName: string,
 *   baseStart: string, headStart: string}} The names, and the same at the
 *   start of a sentence, where a project's name stays as it is
 */
function namesOfSides({ baseOwner, baseRepo, headOwner, headRepo }, branches) {
  const base = `${baseOwner}/${baseRepo}`;
  const head = `${headOwner}/${headRepo}`;
  const byBranch =
    base.toLowerCase() === head.toLowerCase() &&
    Boolean(branches) &&
    branches.base !== branches.head;
  if (!byBranch) {
    return {
      byBranch,
      baseName: base,
      headName: head,
      baseStart: base,
      headStart: head,
    };
  }
  return {
    byBranch,
    baseName: `the ${branches.base} branch`,
    headName: `the ${branches.head} branch`,
    baseStart: `The ${branches.base} branch`,
    headStart: `The ${branches.head} branch`,
  };
}

/**
 * A side's output, computed on its own as the version history computes a
 * version: null if nothing is connected to it. Throws saying which side
 * couldn't be computed and why.
 * @param {VersionSession} session
 * @param {{id: string, name: string, project: object}} side
 * @param {AbortSignal} signal
 */
async function outputOfSide(session, { id, name, project }, signal) {
  try {
    return await session.outputOf(id, async () => project, signal);
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(`${name} couldn't be computed. ${error.message}`);
  }
}

/**
 * What to say once the two sides are compared, if anything: which side has no
 * shape, or else what the comparison found.
 * @param {{name: string, output: object|null}[]} sides
 * @param {object} comparison - What compareShapes found
 * @returns {{text: string}|null}
 */
function describeSides(sides, comparison) {
  const empty = sides.filter(({ output }) => !output);
  if (empty.length === 0) return describeComparison(comparison);
  return {
    text: empty
      .map(
        ({ name }) =>
          `${name} has nothing connected to its output, so it has no shape.`,
      )
      .join(" "),
  };
}

function PullMode({ setProcessing }) {
  // Get URL parameters
  const {
    baseOwner = "",
    baseRepo = "",
    headOwner = "",
    headRepo = "",
  } = useParams();

  // Get query parameters
  const location = useLocation();
  const queryParams = new URLSearchParams(location.search);
  const prOwner = queryParams.get("owner"); // Optional owner parameter for merge permissions
  const pullNumber = queryParams.get("pull_number"); // Optional pull request number for merging
  // The branch on each side, for a pull request between two branches of one
  // project. A fork is compared with its parent on the branch they share.
  const askedBase = queryParams.get("base");
  const askedHead = queryParams.get("head");
  const hasBranches = Boolean(askedBase && askedHead);
  const isOneProject =
    `${baseOwner}/${baseRepo}`.toLowerCase() ===
    `${headOwner}/${headRepo}`.toLowerCase();
  const repos = { baseOwner, baseRepo, headOwner, headRepo };

  // Get context values
  const { authorizedUserOcto, userScopes } = useAuth();
  const { activeAtom, setActiveAtom, setNotification } = useAppState();
  const {
    mesh,
    wireMesh,
    outdatedMesh,
    setOutdatedMesh,
    renderProgress,
    renderBarVisible,
    renderStage,
    gridParam,
    setGrid,
    axesParam,
    setAxes,
    wireParam,
    setWire,
    solidParam,
    setSolid,
    computingLabel,
  } = useRendering();
  const { uploadFile, deleteFile } = useFileImport();

  const navigate = useNavigate();

  // Disable output wire and top level wireframe for pull mode
  useEffect(() => {
    setWire(false);
  }, [setWire]);

  const [expandedMenu, setExpandedMenu] = useState(
    GlobalVariables.isMobile() ? "none" : "pullmode",
  );

  const [showMergeConfirm, setShowMergeConfirm] = useState(false);
  const [showPRConfirm, setShowPRConfirm] = useState(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [showExistingPRDialog, setShowExistingPRDialog] = useState(false);
  // Whether the PR dialog is confirming a PR just created, or one found already open
  const [prJustCreated, setPrJustCreated] = useState(false);
  const [showMergeErrorDialog, setShowMergeErrorDialog] = useState(false);
  const [mergeErrorMessage, setMergeErrorMessage] = useState("");
  const [prDescription, setPrDescription] = useState("");
  const [closeComment, setCloseComment] = useState("");
  const [existingPRData, setExistingPRData] = useState(null);
  const [existingPRHasConflicts, setExistingPRHasConflicts] = useState(false);
  const [isMergeSuccessful, setIsMergeSuccessful] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [isCreatingPR, setIsCreatingPR] = useState(false);
  const [isClosingPR, setIsClosingPR] = useState(false);
  const [isCheckingPR, setIsCheckingPR] = useState(false);
  const [mergeHasConflicts, setMergeHasConflicts] = useState(false);
  const [isSyncingPR, setIsSyncingPR] = useState(false);
  // The head commit and branch the preview shows, and the branch it would
  // merge into: { sha, branch, baseBranch }, or null while loading or when
  // the preview couldn't be tied to a commit. Merging is only allowed when
  // the pull request's head is exactly this commit.
  const [previewedHead, setPreviewedHead] = useState(null);
  // Values changed on both sides: { conflicts, choices, resolve }
  const [conflictPrompt, setConflictPrompt] = useState(null);
  // What compareShapes found (result), and the project its geometry is
  // stored under (projectId), or null until both sides are compared
  const [comparison, setComparison] = useState(null);
  // Which parts of the comparison show: the Adding, Removing and Unchanged
  // toggles
  const [shown, setShown] = useState({
    added: true,
    removed: true,
    unchanged: true,
  });
  // What's going on, for the menu: { text, isError?, isBusy? } or null
  const [status, setStatus] = useState(null);
  // Counts up to compare the two sides again, after the head has changed
  const [comparisonRound, setComparisonRound] = useState(0);

  // Handle keyboard events for merge confirmation dialog
  useEffect(() => {
    if (!showMergeConfirm || conflictPrompt) return;

    const handleKeyDown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        handleConfirmMerge();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setShowMergeConfirm(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [showMergeConfirm, conflictPrompt]);

  // Handle keyboard events for PR confirmation dialog
  useEffect(() => {
    if (!showPRConfirm) return;

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPrDescription("");
        setShowPRConfirm(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [showPRConfirm]);

  // Make file import functions available globally for atoms
  useEffect(() => {
    GlobalVariables.uploadFile = uploadFile;
    GlobalVariables.deleteFile = deleteFile;
    return () => {
      GlobalVariables.uploadFile = null;
      GlobalVariables.deleteFile = null;
    };
  }, [uploadFile, deleteFile]);

  // Register render progress bar. A side with no output never reaches 100%.
  useProgressBar(
    "render-empty",
    renderBarVisible && Boolean(status?.isBusy),
    renderProgress,
    renderStage || "Rendering",
    true,
  );

  const canvasRef = useRef(1000);
  const windowSize = useWindowSize();
  const [cameraZoom, setCameraZoom] = useState(1);

  useLayoutEffect(() => {
    GlobalVariables.resetView();
    setActiveAtom(null);
    setCameraZoom(1);
  }, [
    baseOwner,
    baseRepo,
    headOwner,
    headRepo,
    authorizedUserOcto,
    userScopes,
  ]);

  useEffect(() => {
    setCameraZoom(1);
  }, [GlobalVariables.currentAWSnode]);

  useEffect(() => {
    if (cameraZoom == 1 && mesh[0]) {
      const runModeZoom = mesh[0].cameraZoom * 2;
      setCameraZoom(runModeZoom);
    }
  }, [mesh]);

  useEffect(() => {
    GlobalVariables.canvas = canvasRef;
    GlobalVariables.c = canvasRef.current.getContext("2d");

    // No project is open here: each side is loaded in turn below
    GlobalVariables.topLevelMolecule = null;
    GlobalVariables.currentMolecule = null;
    GlobalVariables.currentAWSnode = null;
    GlobalVariables.currentRepo = null;

    const controller = new AbortController();
    const { signal } = controller;
    setPreviewedHead(null);
    setComparison(null);
    setStatus({ text: "Loading both projects…", isBusy: true });

    const compare = async () => {
      // The branches the address names, or else those of the pull request it
      // names, which needn't be between two default branches
      let branches = hasBranches ? { base: askedBase, head: askedHead } : null;
      if (!branches && pullNumber && authorizedUserOcto) {
        try {
          const { data: pr } = await authorizedUserOcto.request(
            "GET /repos/{owner}/{repo}/pulls/{pull_number}",
            { owner: baseOwner, repo: baseRepo, pull_number: pullNumber },
          );
          if (pr?.base?.ref && pr?.head?.ref) {
            branches = { base: pr.base.ref, head: pr.head.ref };
          }
        } catch (error) {
          // Compared as two default branches, and checked again before merging
          console.warn("Couldn't read the pull request's branches:", error);
        }
        signal.throwIfAborted();
      }
      const { baseName, headName, baseStart, headStart } = namesOfSides(
        repos,
        branches,
      );
      const {
        baseProject,
        headProject,
        fallbackError,
        conflicts,
        headSha,
        headBranch,
        baseBranch,
      } = await fetchComparisonProjects(
        baseOwner,
        baseRepo,
        headOwner,
        headRepo,
        authorizedUserOcto,
        branches,
      );
      // A newer run of this effect (e.g. after login finished) replaced this one
      signal.throwIfAborted();
      setPreviewedHead(
        headSha && headBranch
          ? { sha: headSha, branch: headBranch, baseBranch }
          : null,
      );
      if (fallbackError) {
        setNotification(
          `Couldn't find where ${headName} branched from ${baseName} (${fallbackError.message}), so this preview compares their latest versions and may include changes made in ${baseName}.`,
          "error",
          10000,
        );
      } else if (conflicts?.length > 0) {
        setNotification(
          `${conflicts.length} value(s) were changed in both ${baseName} and ${headName}; this preview shows the version from ${headName}. You'll be asked which to keep when the pull request is updated.`,
          "notice",
          10000,
        );
      }

      // Each side is computed on its own, one after the other, as the version
      // history computes a version: only what its output uses, under one
      // project ID so the head reuses the base's geometry where they match.
      // Then only the parts that differ are cut against each other, where
      // cutting one whole side by the other stalled the CAD worker.
      const session = new VersionSession(baseOwner, baseRepo, {
        openProject: false,
      });
      const sides = [
        { id: "base", name: baseStart, project: baseProject },
        { id: "head", name: headStart, project: headProject },
      ];
      for (const side of sides) {
        setStatus({ text: `Computing ${side.name}…`, isBusy: true });
        side.output = await outputOfSide(session, side, signal);
      }
      setStatus({ text: "Comparing the two versions…", isBusy: true });
      const [base, head] = sides;
      const result = await session.compare(base.output, head.output, signal);
      signal.throwIfAborted();
      setComparison({ result, projectId: session.projectId });
      setStatus(describeSides(sides, result));
    };

    compare().catch((error) => {
      if (signal.aborted) return;
      console.error("Couldn't compare the pull request:", error);
      setStatus({ text: error.message, isError: true });
      setNotification(
        `Couldn't compare the pull request: ${error.message}`,
        "error",
      );
    });

    // Cleanup function: reset global state when leaving PullMode, so a side
    // loaded here can't be mistaken for a loaded project in CreateMode
    return () => {
      // Stops a comparison that's still going, which would hold up what's next
      controller.abort();
      GlobalVariables.topLevelMolecule = null;
      GlobalVariables.currentMolecule = null;
      GlobalVariables.currentAWSnode = null;
      GlobalVariables.currentRepo = null;
      GlobalVariables.loadedRepo = null;

      // Clear all unsaved project states from localStorage to prevent stale data
      // when user navigates back to a project
      const keys = Object.keys(localStorage);
      keys.forEach((key) => {
        if (key.startsWith("unsavedProject_")) {
          localStorage.removeItem(key);
        }
      });
    };
  }, [
    baseOwner,
    baseRepo,
    headOwner,
    headRepo,
    askedBase,
    askedHead,
    // Not the pull request's number: it joins the address when its owner goes
    // on to merge what's already compared here
    comparisonRound,
    authorizedUserOcto,
    userScopes,
  ]);

  // Whoever owns the base project can merge into it
  const ownsBase =
    Boolean(authorizedUserOcto) &&
    GlobalVariables.currentUser?.toLowerCase() === baseOwner.toLowerCase();

  // The branch on each side, as far as it's known. Before these pages took
  // branches, every pull request was between two "main" branches.
  const baseBranch = previewedHead?.baseBranch ?? askedBase ?? "main";
  const headBranch = previewedHead?.branch ?? askedHead ?? "main";
  const { byBranch, baseName, headName, baseStart, headStart } = namesOfSides(
    repos,
    previewedHead || hasBranches
      ? { base: baseBranch, head: headBranch }
      : null,
  );

  /**
   * Fetches a pull request, waiting while GitHub computes whether it can merge.
   * Pass the head commit after a push: until GitHub has caught up, it reports
   * the mergeability of the previous commit.
   */
  const fetchPRStatus = async (number, expectedHeadSha) => {
    let pr;
    for (let attempt = 0; attempt < 10; attempt++) {
      if (attempt > 0)
        await new Promise((resolve) => setTimeout(resolve, 2000));
      pr = (
        await authorizedUserOcto.request(
          "GET /repos/{owner}/{repo}/pulls/{pull_number}",
          {
            owner: baseOwner,
            repo: baseRepo,
            pull_number: number,
            headers: NO_CACHE,
          },
        )
      ).data;
      const headCaughtUp = !expectedHeadSha || pr.head.sha === expectedHeadSha;
      if (headCaughtUp && pr.mergeable !== null && pr.mergeable !== undefined)
        break;
    }
    const hasConflicts =
      pr.mergeable === false || pr.mergeable_state === "dirty";
    return { pr, hasConflicts };
  };

  /** Shows the conflict dialog; resolves with the user's choices, or null if cancelled */
  const askForResolutions = (conflicts) =>
    new Promise((resolve) =>
      setConflictPrompt({ conflicts, choices: {}, resolve }),
    );

  /**
   * Merges the base's latest changes into the head fork so the pull request
   * has no conflicts. Returns the head's commit afterwards, or null if the
   * user cancelled. With expectedHeadSha, refuses if the head has moved past
   * that commit.
   */
  const syncWithBase = async (expectedHeadSha) => {
    const options = {
      baseOwner,
      baseRepo,
      headOwner,
      headRepo,
      baseBranch,
      headBranch,
      ...(expectedHeadSha && { expectedHeadSha }),
    };
    let result = await syncHeadWithBase(authorizedUserOcto, options);
    if (result.status === "conflicts") {
      const resolutions = await askForResolutions(result.conflicts);
      if (!resolutions) return null;
      result = await syncHeadWithBase(authorizedUserOcto, {
        ...options,
        resolutions,
      });
      if (result.status === "conflicts") {
        throw new Error(
          `${baseStart} changed while resolving conflicts. Please try again.`,
        );
      }
    }
    return result.headSha;
  };

  const pullSides = {
    baseOwner,
    baseRepo,
    headOwner,
    headRepo,
    baseBranch,
    headBranch,
  };

  const handleConfirmPullRequest = async (description) => {
    if (!authorizedUserOcto) {
      setNotification(
        "You must be logged in to create a pull request.",
        "error",
      );
      setShowPRConfirm(false);
      return;
    }

    setIsCreatingPR(true);

    try {
      // Bring in the base's latest changes first so the PR opens without conflicts
      if (!(await syncWithBase())) return;

      const response = await authorizedUserOcto.request(
        "POST /repos/{owner}/{repo}/pulls",
        {
          owner: baseOwner,
          repo: baseRepo,
          title: pullRequestTitle(pullSides),
          body: pullRequestBody({ ...pullSides, description }),
          head: `${headOwner}:${headBranch}`,
          base: baseBranch,
        },
      );

      const { pr, hasConflicts } = await fetchPRStatus(response.data.number);
      setExistingPRHasConflicts(hasConflicts);
      setExistingPRData(pr);
      setNotification(
        `Pull request created: ${response.data.html_url}`,
        "notice",
      );
      setShowPRConfirm(false);
      setPrJustCreated(true);
      setShowExistingPRDialog(true);
    } catch (error) {
      setNotification(`Error creating pull request: ${error.message}`, "error");
      setShowPRConfirm(false);
    } finally {
      setIsCreatingPR(false);
    }
  };

  const createPullRequest = async () => {
    if (!authorizedUserOcto) {
      setNotification(
        "You must be logged in to create a pull request.",
        "error",
      );
      return;
    }

    setIsCheckingPR(true);

    try {
      // Check for existing PR from head to base
      const prsResponse = await authorizedUserOcto.request(
        "GET /repos/{owner}/{repo}/pulls",
        {
          owner: baseOwner,
          repo: baseRepo,
          state: "open",
          head: `${headOwner}:${headBranch}`,
          base: baseBranch,
          headers: NO_CACHE,
        },
      );

      if (prsResponse.data.length > 0) {
        // PR already exists
        const { pr, hasConflicts } = await fetchPRStatus(
          prsResponse.data[0].number,
        );
        setExistingPRData(pr);
        setExistingPRHasConflicts(hasConflicts);
        setPrJustCreated(false);
        setShowExistingPRDialog(true);
      } else {
        // No existing PR, show description dialog
        setPrDescription("");
        setShowPRConfirm(true);
      }
    } catch (error) {
      console.error("Error checking for existing PR:", error);
      setNotification(
        "Error checking for pull requests. Please try again.",
        "error",
      );
    } finally {
      setIsCheckingPR(false);
    }
  };

  /** Updates an existing pull request with the base's latest changes */
  const handleUpdatePullRequest = async () => {
    setIsSyncingPR(true);
    try {
      const headSha = await syncWithBase();
      if (!headSha) return;
      const { pr, hasConflicts } = await fetchPRStatus(
        existingPRData.number,
        headSha,
      );
      setExistingPRData(pr);
      setExistingPRHasConflicts(hasConflicts);
    } catch (error) {
      console.error("Error updating pull request:", error);
      setNotification(`Error updating pull request: ${error.message}`, "error");
    } finally {
      setIsSyncingPR(false);
    }
  };

  const closePullRequest = () => {
    setCloseComment("");
    setShowCloseConfirm(true);
  };

  const handleConfirmClosePR = async () => {
    if (!authorizedUserOcto) {
      setNotification(
        "You must be logged in to close a pull request.",
        "error",
      );
      setShowCloseConfirm(false);
      return;
    }

    setIsClosingPR(true);

    try {
      // Close the pull request
      await authorizedUserOcto.request(
        "PATCH /repos/{owner}/{repo}/pulls/{pull_number}",
        {
          owner: baseOwner,
          repo: baseRepo,
          pull_number: pullNumber,
          state: "closed",
        },
      );

      // Add comment if provided
      if (closeComment.trim()) {
        await authorizedUserOcto.request(
          "POST /repos/{owner}/{repo}/issues/{issue_number}/comments",
          {
            owner: baseOwner,
            repo: baseRepo,
            issue_number: pullNumber,
            body: closeComment,
          },
        );
      }

      setNotification("Pull request closed successfully", "notice");
      setShowCloseConfirm(false);
      setCloseComment("");

      // Redirect to LoginMode after a short delay
      setTimeout(() => {
        navigate("/");
      }, 1000);
    } catch (error) {
      console.error("Error closing pull request:", error);
      setNotification(`Error closing pull request: ${error.message}`, "error");
    } finally {
      setIsClosingPR(false);
    }
  };

  // Draw the comparison with the parts the toggles show. Its parts carry no
  // tags of their own, so nothing else can show or hide them.
  useEffect(() => {
    if (!comparison) return;
    GlobalVariables.writeToDisplay(
      comparisonGeometry(comparison.result, shown),
      { project: comparison.projectId },
    );
  }, [comparison, shown]);

  /** The pull request's head compared to what this page previewed. */
  const headMismatch = (pr) =>
    pullRequestHeadMismatch(pr, {
      headOwner,
      headRepo,
      branch: previewedHead?.branch,
      headSha: previewedHead?.sha,
    });

  const showMergeError = (message) => {
    setMergeErrorMessage(message);
    setShowMergeErrorDialog(true);
  };

  const mergePullRequest = async () => {
    try {
      const { pr, hasConflicts } = await fetchPRStatus(pullNumber);
      const mismatch = headMismatch(pr);
      if (mismatch) {
        showMergeError(mismatch);
        return;
      }
      setMergeHasConflicts(hasConflicts);
      setShowMergeConfirm(true);
    } catch (error) {
      console.error("Error fetching PR data:", error);
      setNotification(
        "Error checking for merge conflicts. Please try again.",
        "error",
      );
    }
  };

  const handleConfirmMerge = async () => {
    if (!authorizedUserOcto) {
      setNotification(
        "You must be logged in to merge a pull request.",
        "error",
      );
      setShowMergeConfirm(false);
      return;
    }

    setIsMerging(true);

    console.log(
      `Merging pull request from ${headOwner}/${headRepo} into ${baseOwner}/${baseRepo}`,
    );
    try {
      // Check again: the head may have moved while the dialog was open
      const { pr } = await fetchPRStatus(pullNumber);
      const mismatch = headMismatch(pr);
      if (mismatch) throw new Error(mismatch);

      // The commit to merge: GitHub refuses the merge if the head isn't it
      let mergeSha = previewedHead.sha;

      // Bring the base's latest changes into the PR so GitHub can merge it
      if (mergeHasConflicts) {
        const headSha = await syncWithBase(previewedHead.sha);
        if (!headSha) return;
        mergeSha = headSha;
        const { hasConflicts } = await fetchPRStatus(pullNumber, headSha);
        if (hasConflicts) {
          throw new Error(
            "The pull request still has conflicts after updating it. Please resolve them on GitHub.",
          );
        }
      }

      const response = await authorizedUserOcto.request(
        "PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge",
        {
          owner: baseOwner,
          repo: baseRepo,
          pull_number: pullNumber,
          sha: mergeSha,
          commit_title: isOneProject
            ? `Merge ${headBranch} into ${baseBranch}`
            : "Merge pull request from " + headOwner + "/" + headRepo,
          commit_message: "Add a new value to the merge_method enum",
          headers: {
            "X-GitHub-Api-Version": "2026-03-10",
          },
        },
      );

      // Update AWS project item to remove the merged PR from open PRs list
      try {
        const apiUpdateUrl =
          "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/update-item";
        // In PullMode.jsx after successful merge:
        const updatedPRs = await authorizedUserOcto.request(
          "GET /repos/{owner}/{repo}/pulls",
          {
            owner: baseOwner,
            repo: baseRepo,
            state: "open",
            per_page: 100,
          },
        );

        // Filter and map to match your storage format
        const pullRequests = updatedPRs.data
          .map((pr) => ({
            owner: pr.head.repo?.owner?.login,
            repo: pr.head.repo?.name,
            branch: pr.head.ref,
            pullRequestNumber: pr.number,
            url: pr.html_url,
          }))
          .filter((pr) => pr.pullRequestNumber !== parseInt(pullNumber));

        // Then update with the fresh list
        await fetch(apiUpdateUrl, {
          method: "POST",
          body: JSON.stringify(
            await withGitHubToken({
              owner: baseOwner,
              repoName: baseRepo,
              attributeUpdates: {
                pullRequests: pullRequests,
              },
            }),
          ),
        });
      } catch (updateError) {
        console.error("Error updating project PR list:", updateError);
        // Don't fail the entire operation if updating fails
      }

      setNotification(
        isOneProject
          ? `The ${headBranch} branch was merged into ${baseBranch}.`
          : `Pull request merged: ${response.data.sha}`,
        "notice",
      );
      setShowMergeConfirm(false);
      setMergeHasConflicts(false);
      setIsMergeSuccessful(true);
    } catch (error) {
      console.error("Error merging pull request:", error);
      setMergeErrorMessage(error.message);
      setShowMergeErrorDialog(true);
      setMergeHasConflicts(false);
    } finally {
      setIsMerging(false);
    }
  };

  //  Define screen width to position menu
  const screenWidth = window.innerWidth;

  return (
    <>
      <PullModeMenu
        activeAtom={activeAtom}
        position={{ top: 30, left: screenWidth - 50 }}
        id={"pullmode-menu-panel"}
        contentCollapsed={expandedMenu !== "pullmode"}
        setContentCollapsed={() => setExpandedMenu("pullmode")}
        closeMenu={() => setExpandedMenu("none")}
        collapsedOffset={[-280, 0]}
        baseRepo={`${baseOwner}/${baseRepo}`}
        headRepo={`${headOwner}/${headRepo}`}
        baseBranch={baseBranch}
        headBranch={headBranch}
        {...(byBranch ? { baseLabel: baseBranch, headLabel: headBranch } : {})}
        prOwner={prOwner}
        createPullRequest={createPullRequest}
        mergePullRequest={mergePullRequest}
        closePullRequest={closePullRequest}
        isMergeSuccessful={isMergeSuccessful}
        canMerge={previewedHead !== null}
        isCreatingPR={isCreatingPR}
        shown={comparison ? shown : null}
        onShownChange={setShown}
        status={status}
      />

      {/* Merge Confirmation Dialog (hidden while choosing conflicting values) */}
      {showMergeConfirm && !conflictPrompt && (
        <dialog
          open={showMergeConfirm}
          className="share-dialog dialog-shell dialog-scroll"
        >
          <h3>Confirm Merge</h3>

          {mergeHasConflicts ? (
            <p>
              <strong>{headName}</strong> is out of date with{" "}
              <strong>{baseName}</strong>. Merging will first bring in the
              latest changes from {baseName}. If the same value was changed on
              both sides, you'll be asked which one to keep.
            </p>
          ) : (
            <p>
              Are you sure you want to merge the changes from{" "}
              <strong>{headName}</strong> into <strong>{baseName}</strong>?
            </p>
          )}

          <div className="dialog-actions">
            <button
              onClick={() => {
                setShowMergeConfirm(false);
                setMergeHasConflicts(false);
              }}
              autoFocus={!mergeHasConflicts}
              className="abundance-button abundance-button-secondary"
            >
              {mergeHasConflicts ? "Cancel" : "Close"}
            </button>
            <button
              onClick={handleConfirmMerge}
              disabled={isMerging}
              className="abundance-button abundance-button-primary"
            >
              {isMerging ? "Merging..." : "Merge"}
            </button>
          </div>

          <a
            className="close-button"
            onClick={() => {
              setShowMergeConfirm(false);
              setMergeHasConflicts(false);
            }}
          >
            {"\u00D7"}
          </a>
        </dialog>
      )}

      {/* Merge Error Dialog */}
      {showMergeErrorDialog && (
        <dialog
          open={showMergeErrorDialog}
          className="share-dialog dialog-shell"
        >
          <h3 className="dialog-title-danger">Merge Error</h3>

          <p>There was an error merging the pull request:</p>

          <div className="dialog-code">{mergeErrorMessage}</div>

          <p className="dialog-note">
            This usually happens when there are merge conflicts. Visit the
            GitHub pull request page to resolve them.
          </p>

          <div className="dialog-actions">
            <button
              onClick={() => setShowMergeErrorDialog(false)}
              autoFocus
              className="abundance-button abundance-button-secondary"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                window.open(
                  `https://github.com/${baseOwner}/${baseRepo}/pull/${pullNumber}`,
                  "_blank",
                );
                setShowMergeErrorDialog(false);
              }}
              className="abundance-button abundance-button-primary"
            >
              Go to GitHub PR
            </button>
          </div>

          <a
            className="close-button"
            onClick={() => setShowMergeErrorDialog(false)}
          >
            {"\u00D7"}
          </a>
        </dialog>
      )}

      {/* Close Pull Request Dialog */}
      {showCloseConfirm && (
        <dialog
          open={showCloseConfirm}
          className="share-dialog dialog-shell dialog-shell-wide"
        >
          <h3>Close Pull Request</h3>

          <p>Add an optional comment before closing:</p>

          <textarea
            value={closeComment}
            onChange={(e) => setCloseComment(e.target.value)}
            placeholder="Leave a comment (optional)..."
            className="dialog-textarea-tall"
          />

          <div className="dialog-actions">
            <button
              onClick={() => {
                setShowCloseConfirm(false);
                setCloseComment("");
              }}
              autoFocus
              className="abundance-button abundance-button-secondary"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmClosePR}
              disabled={isClosingPR}
              className="abundance-button abundance-button-danger"
            >
              {isClosingPR ? "Closing..." : "Close Pull Request"}
            </button>
          </div>

          <a
            className="close-button"
            onClick={() => {
              setShowCloseConfirm(false);
              setCloseComment("");
            }}
          >
            {"\u00D7"}
          </a>
        </dialog>
      )}

      {/* Existing Pull Request Dialog */}
      {showExistingPRDialog && existingPRData && !conflictPrompt && (
        <dialog
          open={showExistingPRDialog}
          className="share-dialog dialog-shell dialog-shell-wide dialog-scroll"
        >
          <h3>
            {prJustCreated
              ? "Pull Request Created"
              : "Pull Request Already Exists"}
          </h3>

          <p>
            A pull request from <strong>{headName}</strong> to{" "}
            <strong>{baseName}</strong>{" "}
            {prJustCreated ? "was created." : "already exists."}
          </p>

          {existingPRHasConflicts ? (
            <div className="dialog-callout dialog-callout-warning">
              <p className="dialog-callout-title">
                ⚠️ Out of date with {baseName}
              </p>
              <p>
                {baseStart} has changed since this pull request was made. Update
                it to bring in those changes and clear the conflicts.
              </p>
            </div>
          ) : (
            <div className="dialog-callout dialog-callout-success">
              <p>✓ No merge conflicts detected</p>
            </div>
          )}

          <div className="dialog-actions">
            <button
              onClick={() => {
                setShowExistingPRDialog(false);
                setExistingPRData(null);
                setExistingPRHasConflicts(false);
              }}
              className="abundance-button abundance-button-secondary"
            >
              Close
            </button>
            <button
              onClick={() => {
                window.open(
                  `https://github.com/${baseOwner}/${baseRepo}/pull/${existingPRData.number}`,
                  "_blank",
                );
              }}
              className="abundance-button abundance-button-secondary"
            >
              View on GitHub
            </button>
            {ownsBase && !prOwner && !existingPRHasConflicts && (
              <button
                onClick={() => {
                  // The page turns to merging this pull request. Opening or
                  // updating it may have brought the base's changes into the
                  // head, which is then compared again: only what was shown
                  // can be merged.
                  if (existingPRData.head?.sha !== previewedHead?.sha) {
                    setComparisonRound((round) => round + 1);
                  }
                  const params = new URLSearchParams(location.search);
                  params.set("owner", baseOwner);
                  params.set("pull_number", existingPRData.number);
                  navigate(`${location.pathname}?${params}`, { replace: true });
                  setShowExistingPRDialog(false);
                  setExistingPRData(null);
                }}
                className="abundance-button abundance-button-primary"
              >
                Review and Merge
              </button>
            )}
            {existingPRHasConflicts && (
              <button
                onClick={handleUpdatePullRequest}
                disabled={isSyncingPR}
                className="abundance-button abundance-button-primary"
              >
                {isSyncingPR ? "Updating..." : "Update Pull Request"}
              </button>
            )}
            {!prJustCreated && (
              <button
                onClick={async () => {
                  setIsClosingPR(true);
                  try {
                    await authorizedUserOcto.request(
                      "PATCH /repos/{owner}/{repo}/pulls/{pull_number}",
                      {
                        owner: baseOwner,
                        repo: baseRepo,
                        pull_number: existingPRData.number,
                        state: "closed",
                      },
                    );
                    setNotification("Pull request closed.", "notice");
                    setShowExistingPRDialog(false);
                    setExistingPRData(null);
                    setExistingPRHasConflicts(false);
                  } catch (error) {
                    setNotification(
                      `Error closing pull request: ${error.message}`,
                      "error",
                    );
                  } finally {
                    setIsClosingPR(false);
                  }
                }}
                disabled={isClosingPR}
                className="abundance-button abundance-button-danger"
              >
                {isClosingPR ? "Closing..." : "Close Pull Request"}
              </button>
            )}
          </div>

          <a
            className="close-button"
            onClick={() => {
              setShowExistingPRDialog(false);
              setExistingPRData(null);
              setExistingPRHasConflicts(false);
            }}
          >
            {"\u00D7"}
          </a>
        </dialog>
      )}

      {/* Pull Request Confirmation Dialog */}
      {showPRConfirm && !conflictPrompt && (
        <dialog open={showPRConfirm} className="share-dialog dialog-shell">
          <h3>Confirm Pull Request</h3>

          <p>
            Create a new pull request to merge changes from{" "}
            <strong>{headName}</strong> into <strong>{baseName}</strong>?
          </p>

          <label className="dialog-note">Description (optional):</label>
          <textarea
            value={prDescription}
            onChange={(e) => setPrDescription(e.target.value)}
            placeholder="Add a description for this pull request..."
            className="dialog-textarea-tall"
          />

          <div className="dialog-actions">
            <button
              onClick={() => {
                setPrDescription("");
                setShowPRConfirm(false);
              }}
              autoFocus
              className="abundance-button abundance-button-secondary"
            >
              Cancel
            </button>
            <button
              onClick={() => handleConfirmPullRequest(prDescription)}
              disabled={isCreatingPR}
              className="abundance-button abundance-button-primary"
            >
              {isCreatingPR ? "Creating..." : "Create Pull Request"}
            </button>
          </div>

          <a
            className="close-button"
            onClick={() => {
              setPrDescription("");
              setShowPRConfirm(false);
            }}
          >
            {"\u00D7"}
          </a>
        </dialog>
      )}

      {/* Conflicting Changes Dialog */}
      {conflictPrompt && (
        <dialog
          open
          className="share-dialog dialog-shell dialog-shell-wide dialog-scroll dialog-raised"
        >
          <h3>Conflicting Changes</h3>

          <p>
            These values were changed in both <strong>{baseName}</strong> and{" "}
            <strong>{headName}</strong>. Choose which version to keep.
            Everything else is merged automatically.
          </p>

          {conflictPrompt.conflicts.map((conflict) => (
            <fieldset key={conflict.id} className="dialog-choices">
              <legend>{conflict.label}</legend>
              {[
                ["main", baseStart],
                ["head", headStart],
              ].map(([side, repoName]) => (
                <label key={side} className="dialog-choice">
                  <input
                    type="radio"
                    name={conflict.id}
                    checked={conflictPrompt.choices[conflict.id] === side}
                    onChange={() =>
                      setConflictPrompt({
                        ...conflictPrompt,
                        choices: {
                          ...conflictPrompt.choices,
                          [conflict.id]: side,
                        },
                      })
                    }
                  />
                  {repoName}: {describeConflictValue(conflict[side])}
                </label>
              ))}
            </fieldset>
          ))}

          <div className="dialog-actions">
            <button
              onClick={() => {
                conflictPrompt.resolve(null);
                setConflictPrompt(null);
              }}
              className="abundance-button abundance-button-secondary"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                conflictPrompt.resolve(conflictPrompt.choices);
                setConflictPrompt(null);
              }}
              disabled={conflictPrompt.conflicts.some(
                (conflict) => !conflictPrompt.choices[conflict.id],
              )}
              className="abundance-button abundance-button-primary"
            >
              Continue
            </button>
          </div>

          <a
            className="close-button"
            onClick={() => {
              conflictPrompt.resolve(null);
              setConflictPrompt(null);
            }}
          >
            {"×"}
          </a>
        </dialog>
      )}

      <div className="header-bar-run">
        <img
          className="thumnail-logo"
          src={
            import.meta.env.VITE_APP_PATH_FOR_PICS + "/imgs/abundance_logo.png"
          }
          onClick={() => navigate("/")}
          alt="logo"
        />
      </div>
      <canvas
        style={{ display: "none" }}
        ref={canvasRef}
        id="flow-canvas"
        className="flow-canvas"
        tabIndex={0}
      ></canvas>
      {prOwner && !isOneProject ? (
        <ChangeMode
          setActiveAtom={setActiveAtom}
          buttons={[
            {
              key: "run-to-browse",
              action: "browse",
              id: "browse-projects-btn",
              title: "Browse Projects",
              label: "Browse Projects",
              iconRotation: 90,
            },
          ]}
        />
      ) : (
        <ChangeMode
          setActiveAtom={setActiveAtom}
          targetRepo={{
            owner: GlobalVariables.currentUser,
            repoName: headRepo,
          }}
          buttons={[
            {
              key: "pull-to-create",
              action: "create-from-pull",
              id: "create-mode-btn",
              title: "Create/Run Mode",
              label: "Create Mode",
              iconRotation: 90,
            },
          ]}
        />
      )}
      <div className="run-container">
        <div
          className="jscad-container"
          style={{
            width: windowSize.width,
            height: windowSize.height,
          }}
        >
          <section
            id="threeDView"
            style={{
              height: windowSize.height,
              position: "relative",
            }}
          >
            {computingLabel && (
              <div className="viewport-status">{computingLabel}</div>
            )}
            <ThreeContext
              {...{ cameraZoom, gridParam, axesParam, outdatedMesh }}
            >
              {wireParam && wireMesh ? <WireframeMesh mesh={wireMesh} /> : null}
              <NonReplicadMesh />
              <ReferenceMeshes />
              <ReplicadMesh
                {...{
                  mesh,
                  isSolid: solidParam,
                  setOutdatedMesh,
                  setProcessing,
                }}
              />
            </ThreeContext>
          </section>
        </div>
      </div>
    </>
  );
}

export default PullMode;
