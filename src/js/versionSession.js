/**
 * Showing a project's earlier versions (see HistoryMode.jsx).
 *
 * Atoms, the flow canvas and the 3D view all work on the project held in
 * GlobalVariables, so a version is shown by loading it there. The project the
 * user was editing is set aside first, still computed and with its undo steps
 * and unsaved changes, and is put back as it was when the history closes.
 */
import { FILE_VERSION } from "./fileVersion.js";
import Molecule from "../molecules/molecule.js";
import { ObservableEntity, Status } from "../prototypes/observableEntity.js";
import GlobalVariables from "./globalvariables.js";
import { serializeProjectForChangeDetection } from "./projectSaveBaseline.js";

const READ_ONLY_REASON =
  "The version history is open, so the project can't be changed. Go back to the editor first.";

const POLL_MS = 100;
// How many polls in a row must find nothing going on
const QUIET_POLLS = 3;

/**
 * Whether an atom in `molecule` is at work. Molecules themselves don't count:
 * one can say it's processing when all it does is wait for an input.
 */
function hasWorkingAtom(molecule) {
  return molecule.nodesOnTheScreen.some((atom) =>
    atom.nodesOnTheScreen
      ? hasWorkingAtom(atom)
      : atom.status === Status.PROCESSING,
  );
}

/** Where an atom is in the project: the names of the molecules down to it. */
function pathTo(atom) {
  const names = [];
  for (let at = atom; at?.parent; at = at.parent) {
    names.unshift(at.name || at.atomType);
  }
  return names.join(" / ");
}

/**
 * The atom a molecule's output is held up by: one it needs, directly or not,
 * that hasn't a result though everything it uses itself is ready.
 */
function whatHoldsUp(molecule) {
  const seen = new Set([molecule]);
  const toCheck = [molecule]; // not recursive: chains run to thousands of atoms
  while (toCheck.length) {
    const atom = toCheck.pop();
    const missing = (atom.demandedDependencies?.() ?? []).filter(
      (source) => source.status !== Status.READY,
    );
    if (missing.length === 0) return atom;
    for (const source of missing) {
      if (!seen.has(source)) {
        seen.add(source);
        toCheck.push(source);
      }
    }
  }
  return null;
}

/** The first atom in `molecule` that failed and why, or null. */
function firstFailure(molecule) {
  for (const atom of molecule.nodesOnTheScreen) {
    const inside = atom.nodesOnTheScreen ? firstFailure(atom) : null;
    if (inside) return inside;
    if (atom.status === Status.ERROR) {
      return `${atom.name}: ${atom.alert?.message || "it couldn't be computed"}`;
    }
  }
  return null;
}

/**
 * Wait until nothing in `molecule` is computing. An atom can fail and then
 * recover while its inputs settle, so its state only counts once all is quiet.
 * @param {object} molecule
 * @param {AbortSignal} signal
 * @returns {Promise<{value: object|null, failure: string|null, stuck: string|null}>}
 *   The molecule's output, or null if it has none; what failed, if anything
 *   did; and if there's no output though something is connected to it and
 *   nothing failed, what it's still waiting for
 */
export async function whenComputed(molecule, signal) {
  let quietPolls = 0;
  let lastEpoch = -1;
  while (quietPolls < QUIET_POLLS) {
    signal.throwIfAborted();
    const busy =
      GlobalVariables.projectIsLoading ||
      GlobalVariables.cad?._pendingCalls?.length > 0 ||
      hasWorkingAtom(molecule) ||
      ObservableEntity.statusEpoch !== lastEpoch;
    lastEpoch = ObservableEntity.statusEpoch;
    quietPolls = busy ? 0 : quietPolls + 1;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  signal.throwIfAborted();
  const value = molecule.status === Status.READY ? molecule.value : null;
  const failure = firstFailure(molecule);
  let stuck = null;
  const isConnected =
    molecule.getOutputAtom()?.inputs[0]?.connectors.length > 0;
  if (!value && !failure && isConnected) {
    const atom = whatHoldsUp(molecule);
    const where = atom && atom !== molecule ? pathTo(atom) : "Part of it";
    stuck = `${where} is still waiting for something it needs.`;
  }
  return { value, failure, stuck };
}

/**
 * The project open in the editor, if it's this one and it finished loading.
 */
export function findOpenProject(owner, repoName) {
  const { topLevelMolecule: top, currentAWSnode: node } = GlobalVariables;
  const key = `${owner}/${repoName}`;
  const isOpen =
    top &&
    !top.isPastVersion && // left behind by a history that didn't close
    !GlobalVariables.projectIsLoading &&
    `${node?.owner}/${node?.repoName}` === key &&
    (top.topLevel || top.loadedProjectKey === key);
  if (!isOpen) return null;
  const saved = GlobalVariables.lastSavedProject;
  return {
    top,
    openMolecule: GlobalVariables.currentMolecule ?? top,
    undoCommandStack: GlobalVariables.undoCommandStack,
    idCounter: GlobalVariables.idCounter,
    totalAtomCount: GlobalVariables.totalAtomCount,
    numberOfAtomsToLoad: GlobalVariables.numberOfAtomsToLoad,
    hasUnsavedChanges:
      saved?.projectKey !== key ||
      saved.json !== serializeProjectForChangeDetection(top),
  };
}

const deselectAll = (molecule) =>
  molecule.nodesOnTheScreen.forEach((atom) => {
    atom.selected = false;
  });

/**
 * The versions of a project shown or compared on one page. The pull request
 * view uses it too, to compute the two sides of a pull request.
 */
export class VersionSession {
  /**
   * Takes note of the open project; nothing changes until begin().
   * @param {string} owner
   * @param {string} repoName
   * @param {{openProject?: boolean}} [options] - With openProject false, the
   *   project open in the editor plays no part, even if it's this one
   */
  constructor(owner, repoName, { openProject = true } = {}) {
    this.owner = owner;
    this.repoName = repoName;
    /** The project the user was editing, or null if none was open. */
    this.live = openProject ? findOpenProject(owner, repoName) : null;
    /** The branch that project is open on: null for the default branch. */
    this.liveBranch = this.live
      ? (GlobalVariables.currentBranch ?? null)
      : null;
    // Geometry is stored under the top-level molecule's ID. Loading every
    // version under the same one lets them share what they have in common.
    this.projectId = this.live?.top.uniqueID;
    /** The output of each version computed so far, by id. */
    this.outputs = new Map();
    /** The version open on screen: { id, top }, or null. */
    this.opened = null;
  }

  begin() {
    // The page's code reloading during development ends the history and
    // begins it again. It must end once more when the user leaves.
    this.ended = false;
    if (GlobalVariables.selectionModeAtom) GlobalVariables.exitSelectionMode();
    GlobalVariables.readOnlyReason = READ_ONLY_REASON;
    GlobalVariables.undoCommandStack = [];
    GlobalVariables.ctrlDown = false; // nothing here notices it's let go
    if (this.live) {
      // What was changed inside a molecule reaches the rest of the model once
      // the molecule is left
      while (GlobalVariables.currentMolecule?.parent) {
        GlobalVariables.currentMolecule.goToParentMolecule();
      }
      deselectAll(this.live.top);
    } else {
      GlobalVariables.currentAWSnode = {
        owner: this.owner,
        repoName: this.repoName,
      };
    }
  }

  /** Show the project as the user left it in the editor. */
  showLive() {
    const { top } = this.live;
    this.replaceTopLevel(top);
    GlobalVariables.currentMolecule = top;
    this.display(top);
    return top;
  }

  /**
   * Load a version and open it, as the editor would.
   * @param {string} id
   * @param {() => Promise<object>} getProject - Fetches the project file
   * @param {AbortSignal} signal
   * @returns {Promise<object>} Its top-level molecule, which computes on
   */
  async showVersion(id, getProject, signal) {
    if (this.opened?.id === id) {
      const { top } = this.opened;
      this.enterMolecule(top);
      this.display(top);
      return top;
    }
    const project = await getProject();
    signal.throwIfAborted();
    const top = this.newTopLevel(project);
    GlobalVariables.currentMolecule = top; // has its atoms computed once loaded
    top.selected = true; // shows its output once there is one
    await this.load(top, project);
    signal.throwIfAborted();
    this.opened = { id, top };
    return top;
  }

  /**
   * What a version's output is: null if nothing is connected to it. Throws
   * if it failed or didn't finish.
   * Computes nothing in the version that its output doesn't use.
   * @param {string} id
   * @param {() => Promise<object>} getProject - Fetches the project file
   * @param {AbortSignal} signal
   */
  async outputOf(id, getProject, signal) {
    if (this.outputs.has(id)) return this.outputs.get(id);
    if (this.opened?.id === id) {
      return this.keepOutput(id, this.opened.top, signal);
    }
    const project = await getProject();
    signal.throwIfAborted();
    const top = this.newTopLevel(project);
    GlobalVariables.currentMolecule = null; // none of it is open
    await this.load(top, project);
    signal.throwIfAborted();
    top.enable();
    return this.keepOutput(id, top, signal);
  }

  /** The same for the project as the user left it, which is computed already. */
  async liveOutput(signal) {
    return this.settledOutput(this.live.top, signal);
  }

  async keepOutput(id, top, signal) {
    const output = await this.settledOutput(top, signal);
    this.outputs.set(id, output);
    return output;
  }

  async settledOutput(top, signal) {
    const { value, failure, stuck } = await whenComputed(top, signal);
    if (!value && (failure || stuck)) throw new Error(failure || stuck);
    return value;
  }

  /**
   * What changed between two outputs (see ShapeComparison in
   * src/worker/compare.ts).
   */
  async compare(older, newer, signal) {
    const { cad } = GlobalVariables;
    // Left alone it would go on in the CAD worker and hold up what comes next
    const stop = () => cad.stopComparing().catch(() => {});
    signal.addEventListener("abort", stop);
    try {
      return await cad.compareShapes(
        older,
        newer,
        { project: this.projectId },
        {
          __cadTaskMeta: {
            atomId: "version-history",
            atomType: "Compare",
            displayLabel: "Comparing versions",
          },
        },
      );
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** The open project's file, with the changes that aren't saved yet. */
  unsavedProject() {
    const project = this.live.top.serialize();
    project.filetypeVersion = FILE_VERSION;
    return JSON.stringify(project, null, 2);
  }

  /** Note that the open project's changes are saved, as unsavedProject(). */
  markLiveSaved() {
    const { top } = this.live;
    this.live.hasUnsavedChanges = false;
    GlobalVariables.lastSavedProject = {
      projectKey: `${this.owner}/${this.repoName}`,
      json: serializeProjectForChangeDetection(top),
      // The bill of materials wasn't saved, so it's compared with the last
      // one that was
      bom: GlobalVariables.lastSavedProject?.bom,
    };
  }

  /**
   * Close the history and put the user's project back.
   * @returns {object|null} The molecule they had open, or null
   */
  end() {
    if (this.ended) return null;
    this.ended = true;
    GlobalVariables.readOnlyReason = null;
    const { live } = this;
    if (!live) {
      this.replaceTopLevel(null);
      GlobalVariables.currentMolecule = null;
      GlobalVariables.currentAWSnode = null;
      return null;
    }
    deselectAll(GlobalVariables.currentMolecule ?? live.top);
    live.top.selected = false;
    this.replaceTopLevel(live.top);
    this.enterMolecule(live.openMolecule);
    GlobalVariables.undoCommandStack = live.undoCommandStack;
    GlobalVariables.idCounter = live.idCounter;
    GlobalVariables.totalAtomCount = live.totalAtomCount;
    GlobalVariables.numberOfAtomsToLoad = live.numberOfAtomsToLoad;
    this.display(live.openMolecule);
    return live.openMolecule;
  }

  /** Close the history without putting the project back: it's out of date. */
  discard() {
    const { live } = this;
    this.live = null;
    this.end();
    live?.top.disable();
  }

  // -- Helpers --------------------------------------------------------------

  /** Make `molecule` the project on screen, leaving the live one computed. */
  replaceTopLevel(molecule) {
    const shown = GlobalVariables.topLevelMolecule;
    if (shown === molecule) return;
    this.opened = null;
    if (shown && shown === this.live?.top) {
      GlobalVariables.swapTopLevelMolecule(molecule);
    } else {
      GlobalVariables.topLevelMolecule = molecule;
    }
    // Don't make the next version wait for the last one to finish. The live
    // project still needs its results if it was computing when set aside.
    if (!this.live || !hasWorkingAtom(this.live.top)) {
      GlobalVariables.cad?.cancelAll();
    }
  }

  newTopLevel(project) {
    const top = new Molecule({
      owner: this.owner,
      repoName: this.repoName,
      isPastVersion: true,
    });
    this.projectId ??= project.uniqueID ?? top.uniqueID;
    this.replaceTopLevel(top);
    GlobalVariables.resetView();
    return top;
  }

  load(top, project) {
    GlobalVariables.resetIdCounter(project);
    GlobalVariables.totalAtomCount = 0;
    GlobalVariables.numberOfAtomsToLoad = 0;
    return top.deserialize(project, { uniqueID: this.projectId });
  }

  /** Go into a molecule, as double-clicking down to it would. */
  enterMolecule(molecule) {
    if (molecule.parent) this.enterMolecule(molecule.parent);
    GlobalVariables.currentMolecule = molecule;
    molecule.enableAllChildren();
  }

  display(molecule) {
    GlobalVariables.resetView();
    molecule.selected = true;
    molecule.sendToRender();
    molecule.getOutputAtom()?.sendToRender();
  }
}
