import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import useWindowSize from "../../hooks/useWindowSize.js";
import { noteWaiting } from "../../hooks/useWaiting.js";
import { forgetForkStatus } from "../../hooks/useForkStatus.js";
import GlobalVariables from "../../js/globalvariables.js";
import {
  acceptRequest,
  compareRequest,
  getOriginalChanges,
  loadCollaboration,
  sendChanges,
  waitingIn,
} from "../../js/collaboration.js";
import {
  isSideBySide,
  panelDockHeight,
  TOP_BAR_HEIGHT,
} from "../../js/editorLayout.js";
import { clearHighlight, highlightShape } from "../../js/partHighlight.js";
import { rememberedBranch } from "../../js/projectBranches.js";
import { holdLoads, loadNextAt, loadsHeld } from "../../js/projectVersions.js";
import { closePullRequest } from "../../js/pullRequests.js";
import {
  COMPARISON_PARTS,
  comparisonGeometry,
  describeComparison,
} from "../../js/versionComparison.js";
import { traceToOutput } from "../../js/shapeTrace.js";
import { VersionSession, whenComputed } from "../../js/versionSession.js";
import { filterAssembly, isLeaf } from "../../worker/util";
import { CanvasTabs } from "../secondary/CanvasSwitch.jsx";
import CollaboratePanel, {
  ComparisonKey,
} from "../secondary/CollaboratePanel.jsx";
import CodeWindow from "../secondary/codeWindow.jsx";
import { useProgressBar } from "../secondary/ProgressBarManager.jsx";
import TopBar from "../secondary/TopBar.jsx";
import FlowCanvas from "./flowCanvas.jsx";
import LowerHalf from "./lowerHalf.jsx";
import {
  useAuth,
  useAppState,
  useFileImport,
  useRendering,
} from "../../contexts/index.js";

import "../../styles/Collaborate.css";

// On a phone, the share of the window under the top bar the model takes. The
// panel gets the rest, and must match Collaborate.css.
const PHONE_MODEL_SHARE = 0.4;

const READ_ONLY_REASON =
  "Collaborate is open, so the project can't be changed. Go back to Design first.";

// These leave the project as it is on GitHub
const CHANGES_NOTHING = ["take-back", "decline"];

const noop = () => {};
const NO_SHORTCUTS = {};
const colorOf = (part) =>
  COMPARISON_PARTS.find(({ key }) => key === part).color;

/** `shape` drawn all in one color, whatever its materials. */
function tinted(shape, color) {
  const { material: _material, ...metadata } = shape.metadata || {};
  return isLeaf(shape)
    ? { ...shape, color, metadata }
    : { ...shape, geometry: shape.geometry.map((part) => tinted(part, color)) };
}

/**
 * Where a changed atom is in the finished model: the parts it tags, or else
 * what came out of it. Undefined if it can't be told.
 */
function findInModel(change, { output, top }) {
  if (!output?.geometry) return undefined;
  if (change.parts.length > 0) {
    const parts = new Set(change.parts);
    const tagged = filterAssembly(output, ({ bom }) =>
      bom?.some((entry) => parts.has(entry.BOMitemName)),
    );
    if (tagged) return tagged;
  }
  const atom = top?.nodesOnTheScreen.find(
    ({ uniqueID }) => uniqueID === change.id,
  );
  if (!atom) return undefined;
  const leaves = traceToOutput(atom, top);
  return filterAssembly(output, (node) => leaves.has(node));
}

/**
 * Working on a project with others: how a copy compares with its original, or
 * a branch with the main one, and the changes others sent to it. The atoms and the model can be looked at
 * but not changed. As in the version history, the project open in the editor
 * is set aside and put back on leaving.
 *
 * @prop {string|null} branch - The branch to look at; null for the default one
 * @prop {number|null} firstNumber - The pull request to open first
 * @prop {string|null} firstNote - What was done before it started over
 * @prop {(note: string) => void} onProjectChanged - Starts this over, as the
 *   project set aside is out of date
 */
function Collaboration({
  owner,
  repoName,
  branch,
  firstNumber,
  firstNote,
  onProjectChanged,
}) {
  const { authorizedUserOcto, isRestoringSession, setIsReturningFromMode } =
    useAuth();
  const { activeAtom, setActiveAtom, setNotification } = useAppState();
  const { renderProgress, renderBarVisible, renderStage } = useRendering();
  const { fetchFileContent, fetchRawFileContent } = useFileImport();
  const navigate = useNavigate();
  const windowSize = useWindowSize();

  const [session] = useState(() => new VersionSession(owner, repoName));
  const [project, setProject] = useState(null);
  const [loads, setLoads] = useState(0);
  // For the branch of a copy: compared with the original, not the copy's main
  const [withOriginal, setWithOriginal] = useState(false);
  const [note, setNote] = useState(firstNote);
  // A request's number, or "theirs" for what changed in the original
  const [openNumber, setOpenNumber] = useState(firstNumber);
  const [requestComparison, setRequestComparison] = useState(null);
  const [status, setStatus] = useState(null);
  // What the 3D view compares: { result, before, after }, the last two with
  // their output and the top-level molecule it came from
  const [comparison, setComparison] = useState(null);
  const [shown, setShown] = useState({
    added: true,
    removed: true,
    unchanged: true,
  });
  const [pointedAt, setPointedAt] = useState(null);
  const [busy, setBusy] = useState(null);
  const [question, setQuestion] = useState(null);
  const [canvasReady, setCanvasReady] = useState(false);

  const meshRef = useRef();
  const display = useRef({ project: null }); // the comparison's context
  const tops = useRef(new Map()); // what each side's output came from, by id
  const hasLeft = useRef(false);
  const isChanging = useRef(false); // the project, on GitHub
  const stopAsking = useRef(null); // answers the open question with "stop"
  const key = `${owner}/${repoName}`;
  const isOwner =
    authorizedUserOcto != null &&
    GlobalVariables.currentUser?.toLowerCase() === owner.toLowerCase();

  useProgressBar(
    "render-collaborate",
    // A project with no output never reaches 100%
    renderBarVisible && Boolean(status?.isBusy),
    renderProgress,
    renderStage || "Rendering",
    true,
  );

  // Someone else's project, or a link opened without signing in
  useEffect(() => {
    if (!isRestoringSession && !isOwner) {
      navigate(`/run/${key}`, { replace: true });
    }
  }, [isRestoringSession, isOwner]);

  // -- Setting the editor's project aside -------------------------------------

  useEffect(() => {
    hasLeft.current = false;
    session.begin();
    GlobalVariables.readOnlyReason = READ_ONLY_REASON;
    return () => {
      hasLeft.current = true;
      stopAsking.current?.();
      clearHighlight();
      // The project set aside is about to be out of date. The editor loads it
      // once the change is done (see holdLoads).
      if (isChanging.current) session.discard();
      GlobalVariables.heldDisplay = null;
      setActiveAtom(session.end());
    };
  }, [session]);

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

  // -- What there is to look at -----------------------------------------------

  useEffect(() => {
    if (!isOwner) return undefined;
    let left = false;
    setStatus({ text: "Checking GitHub…", isBusy: true });
    Promise.resolve(loadsHeld(key)) // left and opened again during a change
      .then(() =>
        loadCollaboration(authorizedUserOcto, {
          owner,
          repo: repoName,
          openBranch: branch,
          withOriginal,
        }),
      )
      .then((loaded) => {
        if (left) return;
        // The count is about the default branch, whichever one is open
        if (!loaded.openBranch) {
          noteWaiting(key, {
            count: waitingIn(loaded),
            requests: loaded.requests,
          });
        }
        setStatus(null);
        setProject(loaded);
      })
      .catch((error) => {
        if (left) return;
        console.error("Couldn't load the Collaborate tab:", error);
        setStatus({
          text: `Couldn't check GitHub: ${error.message}`,
          isError: true,
        });
      });
    return () => {
      left = true;
    };
  }, [isOwner, authorizedUserOcto, loads, withOriginal]);

  const request =
    project?.requests.find(({ number }) => number === openNumber) ?? null;

  useEffect(() => {
    setRequestComparison(null);
    if (!request) return undefined;
    let left = false;
    compareRequest(authorizedUserOcto, project, request)
      .then((compared) => !left && setRequestComparison(compared))
      .catch((error) => {
        if (left) return;
        console.error("Couldn't compare the changes:", error);
        setStatus({ text: error.message, isError: true });
      });
    return () => {
      left = true;
    };
  }, [request]);

  const seesTheirs = openNumber === "theirs" && project?.fork?.theirs != null;

  // Null for the project as it is, undefined while that isn't known
  const compared = request
    ? (requestComparison ?? undefined)
    : seesTheirs
      ? project.fork.theirs
      : project
        ? project.fork?.isAhead
          ? project.fork.mine
          : null
        : undefined;

  useEffect(() => {
    if (compared === undefined) return undefined;
    const controller = new AbortController();
    const { signal } = controller;

    const showProject = async () => {
      GlobalVariables.heldDisplay = null;
      setComparison(null);
      let top;
      // The one in the editor can be on another branch
      if (session.live && session.liveBranch === (project.openBranch ?? null)) {
        top = session.showLive();
      } else {
        setStatus({ text: "Loading the project…", isBusy: true });
        const { getProject } = project.current;
        top = await session.showVersion("current", getProject, signal);
        signal.throwIfAborted();
      }
      setActiveAtom(top);
      setCanvasReady(true);
      const { value, failure } = await whenComputed(top, signal);
      setStatus(
        !value && failure
          ? { text: `It couldn't be computed. ${failure}`, isError: true }
          : null,
      );
    };

    /** A side's output, or null and a note of why there's none. */
    const problems = [];
    const outputOf = async ({ id, name, getProject }) => {
      try {
        const output = await session.outputOf(id, getProject, signal);
        const top = GlobalVariables.topLevelMolecule;
        if (!tops.current.has(id)) tops.current.set(id, top);
        return output;
      } catch (error) {
        signal.throwIfAborted();
        problems.push(`${name} couldn't be computed. ${error.message}`);
        return null;
      }
    };

    const showComparison = async ({ before, after }) => {
      GlobalVariables.heldDisplay = display.current;
      setCanvasReady(false);
      setComparison(null);
      setActiveAtom(null);
      GlobalVariables.resetView();
      setStatus({
        text: `Computing ${inSentence(before.name)}…`,
        isBusy: true,
      });
      const old = await outputOf(before);
      // Last, so that it's the one left on the canvas
      setStatus({ text: `Computing ${inSentence(after.name)}…`, isBusy: true });
      const top = await session.showVersion(after.id, after.getProject, signal);
      signal.throwIfAborted();
      setActiveAtom(top);
      setCanvasReady(true);
      const now = await outputOf(after);
      if (problems.length > 0) {
        setStatus({ text: problems.join(" "), isError: true });
        return;
      }
      setStatus({ text: "Comparing the two…", isBusy: true });
      const result = await session.compare(old, now, signal);
      signal.throwIfAborted();
      display.current.project = session.projectId;
      setComparison({
        result,
        before: { output: old, top: tops.current.get(before.id) },
        // Shown before, its output is from the molecule that was open then
        after: { output: now, top: tops.current.get(after.id) },
      });
      setStatus(describeComparison(result));
    };

    (compared ? showComparison(compared) : showProject()).catch((error) => {
      if (signal.aborted) return; // something else was opened
      console.error("Couldn't show the project:", error);
      setStatus({ text: error.message, isError: true });
    });
    return () => controller.abort();
  }, [session, compared]);

  // An atom that was clicked, or a molecule that was opened, shows its own
  // shape. Back at the top, or pointing at a change, shows the comparison.
  const lookingAround =
    canvasReady &&
    !pointedAt &&
    activeAtom != null &&
    activeAtom !== GlobalVariables.topLevelMolecule;

  useEffect(() => {
    if (!compared || !canvasReady) return;
    GlobalVariables.heldDisplay = lookingAround ? null : display.current;
    GlobalVariables.resetView();
    if (lookingAround) {
      activeAtom.sendToRender();
      GlobalVariables.currentMolecule?.getOutputAtom()?.sendToRender();
    }
    // Once let go, atoms draw themselves as they're clicked
  }, [compared, canvasReady, lookingAround]);

  useEffect(() => {
    if (!comparison || lookingAround) return;
    GlobalVariables.writeToDisplay(
      comparisonGeometry(comparison.result, shown),
      display.current,
    );
  }, [comparison, shown, lookingAround]);

  const backToComparison = () => {
    const top = GlobalVariables.topLevelMolecule;
    while (GlobalVariables.currentMolecule?.parent) {
      GlobalVariables.currentMolecule.goToParentMolecule();
    }
    top.nodesOnTheScreen.forEach((atom) => {
      atom.selected = false;
    });
    setActiveAtom(top);
  };

  // -- Pointing at a change ---------------------------------------------------

  const marks = useMemo(
    () =>
      compared
        ? { molecules: compared.molecules, pointedAt: pointedAt?.id ?? null }
        : null,
    [compared, pointedAt],
  );

  useEffect(() => {
    if (!pointedAt || !comparison) {
      clearHighlight();
      return;
    }
    const isGone = pointedAt.state === "removed";
    const shape = findInModel(
      pointedAt,
      isGone ? comparison.before : comparison.after,
    );
    highlightShape(
      shape && tinted(shape, colorOf(isGone ? "removed" : "added")),
      display.current,
    );
  }, [pointedAt, comparison]);

  const open = (number) => {
    setPointedAt(null);
    setStatus(null);
    setNote(null);
    setOpenNumber(number);
  };

  // -- Getting, sending, accepting --------------------------------------------

  const askWhichToKeep = (mine) => (conflicts) =>
    new Promise((resolve) => {
      const answer = (choices) => {
        stopAsking.current = null;
        setQuestion(null);
        resolve(choices);
      };
      if (hasLeft.current) return resolve(null); // nobody to ask
      stopAsking.current = () => answer(null);
      // `mine` is which side of a conflict is the user's own
      setQuestion({ conflicts, mine, answer });
    });

  /**
   * The project is at another commit now, so the one set aside is outdated.
   * `commits` has the new commit of each branch that got one.
   */
  const startOver = ({ commits, note: said }) => {
    // The editor opens the branch last switched to. Another one's commit,
    // saved over it, would undo what it has.
    const next =
      commits[rememberedBranch(owner, repoName) ?? project.branch] ?? null;
    if (next) loadNextAt(key, next);
    forgetForkStatus(key);
    if (hasLeft.current) {
      setNotification(said, "success");
      return;
    }
    session.discard();
    onProjectChanged(said);
  };

  /**
   * Do something on GitHub. `act` returns what to say about it and, if the
   * project changed, its commits now, or null if the user stopped it.
   */
  const perform = (name, act) => {
    if (busy) return;
    // The editor saves before opening this, but a link doesn't
    if (session.live?.hasUnsavedChanges && !CHANGES_NOTHING.includes(name)) {
      setStatus({
        text: "This project has unsaved changes. Save it in Design first.",
        isError: true,
      });
      return;
    }
    const work = carryOut(name, act);
    if (CHANGES_NOTHING.includes(name)) return;
    isChanging.current = true;
    holdLoads(key, work);
  };

  const carryOut = async (name, act) => {
    setBusy(name);
    setStatus(null);
    try {
      const done = await act();
      if (!done) return;
      if (done.commits) {
        startOver(done);
        return;
      }
      setOpenNumber(null);
      setNote(done.note);
      setLoads(loads + 1);
    } catch (error) {
      console.error(`Couldn't ${name}:`, error);
      if (error.headSha) {
        startOver({
          commits: { [fork.branch]: error.headSha },
          note: fork.isBranch
            ? `This branch has what's new on ${fork.parentBranch}, but the pull request wasn't opened. ${error.message}`
            : `You have their latest changes, but yours weren't sent. ${error.message}`,
        });
        return;
      }
      if (hasLeft.current) setNotification(error.message);
      else setStatus({ text: error.message, isError: true });
    } finally {
      isChanging.current = false;
      setBusy(null);
    }
  };

  const octo = authorizedUserOcto;
  const fork = project?.fork;
  const actions = {
    getTheirs: () =>
      perform("get", async () => {
        const sha = await getOriginalChanges(
          octo,
          fork,
          askWhichToKeep("head"),
        );
        return (
          sha && {
            commits: { [fork.branch]: sha },
            note: fork.isBranch
              ? `This branch has what's new on ${fork.parentBranch}.`
              : "You have their latest changes.",
          }
        );
      }),
    send: (text) =>
      perform("send", async () => {
        const sent = await sendChanges(
          octo,
          fork,
          text,
          askWhichToKeep("head"),
        );
        if (!sent) return null;
        return {
          note: fork.isBranch
            ? "The pull request is open."
            : `Your changes were sent to ${fork.parentOwner}.`,
          commits:
            sent.headSha === fork.headSha
              ? undefined
              : { [fork.branch]: sent.headSha },
        };
      }),
    takeBack: () =>
      perform("take-back", async () => {
        await closePullRequest(octo, {
          baseOwner: fork.parentOwner,
          baseRepo: fork.parentRepo,
          number: fork.sent.number,
        });
        return {
          note: fork.isBranch
            ? "The pull request was closed. Your changes are still on this branch."
            : "You took your changes back.",
        };
      }),
    accept: () =>
      perform("accept", async () => {
        const accepted = await acceptRequest(
          octo,
          project,
          request,
          askWhichToKeep("main"),
        );
        if (!accepted) return null;
        if (!request.isFromBranch) {
          return {
            commits: { [project.branch]: accepted.sha },
            note: `“${request.title}” is now part of your project.`,
          };
        }
        return {
          commits: {
            [project.branch]: accepted.sha,
            [request.headBranch]: accepted.headSha,
          },
          note: `The ${request.headBranch} branch was merged into ${project.branch}.${
            project.openBranch
              ? ` You're still on ${project.openBranch}. You can switch in Version history.`
              : ""
          }`,
        };
      }),
    decline: (reason) =>
      perform("decline", async () => {
        await closePullRequest(
          octo,
          { baseOwner: owner, baseRepo: repoName, number: request.number },
          reason,
        );
        return {
          note: request.isFromBranch
            ? "The pull request was closed. Its changes are still on the branch."
            : `${request.by} was told you declined it.`,
        };
      }),
  };

  const leave = (path, state) => {
    // The editor picks the project up where the user left it, if it's there
    setIsReturningFromMode(path !== "/" && session.live !== null);
    navigate(path, { state });
  };

  // -- Layout -----------------------------------------------------------------

  const onPhone = panelDockHeight(windowSize) > 0;
  const modelSize = {
    width: windowSize.width,
    height: Math.round(
      (windowSize.height - TOP_BAR_HEIGHT) * PHONE_MODEL_SHARE,
    ),
  };

  return (
    <div
      className={`collaborate-mode${onPhone ? " is-phone" : ""}${
        isSideBySide(windowSize) ? " is-side-by-side" : ""
      }`}
      style={{ "--collab-model-height": `${modelSize.height}px` }}
    >
      <TopBar
        onLeave={() => leave("/")}
        branch={project?.openBranch}
        canvasSwitch={
          <CanvasTabs
            selected="collaborate"
            waiting={project ? waitingIn(project) : 0}
            disabled={!!busy}
            onSelect={(canvas) => leave(`/${key}`, { canvas })}
          />
        }
      />
      <div
        className={`collab-canvas${canvasReady ? "" : " is-loading"}`}
        // Kept while hidden: atoms measure their names on it
        hidden={onPhone}
      >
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
            setExpandedMenu: noop,
            windowSize,
            topInset: TOP_BAR_HEIGHT,
            saveProject: null,
            isPreview: true,
            marks,
          }}
        />
        <span className="collab-view-only">View only</span>
      </div>
      <div className="parent flex-parent" id="lowerHalf">
        <LowerHalf
          windowSize={onPhone ? modelSize : windowSize}
          fullHeight={onPhone}
          canExpand={false}
          comparesVersions
          ref={meshRef}
        />
      </div>
      <CollaboratePanel
        {...{
          project,
          request,
          seesTheirs,
          busy,
          question,
          note,
          status,
          actions,
        }}
        comparison={requestComparison}
        shareUrl={`${window.location.origin}/run/${key}`}
        onPoint={setPointedAt}
        onOpen={open}
        onCompareWith={(original) => {
          open(null);
          setProject(null);
          setWithOriginal(original);
        }}
      />
      {comparison && (
        <ComparisonKey
          shown={shown}
          onShownChange={setShown}
          onBack={lookingAround ? backToComparison : null}
        />
      )}
    </div>
  );
}

const inSentence = (name) => name.charAt(0).toLowerCase() + name.slice(1);

export default function CollaborateMode() {
  const { owner, repoName } = useParams();
  const [params] = useSearchParams();
  // The branch the address names, or else the one the editor opens
  const branch = params.get("branch") ?? rememberedBranch(owner, repoName);
  const number = Number(params.get("request")) || null;
  const key = `${owner}/${repoName} ${branch ?? ""}`;
  // Once the project has changed on GitHub, start from what's there now
  const [round, setRound] = useState({ key, count: 0, note: null });
  const current = round.key === key ? round : { key, count: 0, note: null };
  return (
    <Collaboration
      key={`${key} ${current.count}`}
      {...{ owner, repoName, branch, firstNote: current.note }}
      firstNumber={current.count === 0 ? number : null}
      onProjectChanged={(note) =>
        setRound({ key, count: current.count + 1, note })
      }
    />
  );
}
