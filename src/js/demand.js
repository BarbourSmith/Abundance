/**
 * Which atoms are computed.
 *
 * An atom is computed when something needs its result:
 * - the project's output (the top-level molecule);
 * - what the project offers outside the molecule an atom is in: Export and
 *   Gcode atoms (run mode lists every one in the project's own molecules) and
 *   Readme atoms (their text goes into the project's README), and Part atoms
 *   set to be on the parts list even if unused;
 * - every atom in an open molecule: the one shown in the editor and the ones
 *   around it. The top level counts as open from the start;
 * - an atom an agent tool is reading (see pin);
 * and everything those use, wired in or by name (demandedDependencies).
 *
 * Nothing else is computed: it stays deferred (Status.DISABLED, "deferred" to
 * agents), and changes upstream don't recompute it, until something needs it.
 * Atoms switch on what they need themselves (enable pulls what an atom uses);
 * deferUnneeded switches off what isn't needed any more after the user leaves
 * a molecule.
 *
 * GitHub molecules offer nothing: the project's download list and README stop
 * at them, so their Export, Gcode and Readme atoms wait until they're opened.
 * Neither does an earlier version shown in the version history, where nothing
 * can be downloaded: its Export and Gcode atoms aren't computed at all.
 */
import { Status } from "../prototypes/observableEntity.js";
import GlobalVariables from "./globalvariables.js";

const SINK_TYPES = new Set(["Export", "Gcode", "Readme"]);

/** Atoms the project offers for download, or puts in its README or parts list. */
export function isSink(atom) {
  if (atom?.isListedAnyway?.()) return true;
  if (!SINK_TYPES.has(atom?.atomType)) return false;
  // A Readme atom that isn't global adds nothing to the README
  return atom.atomType !== "Readme" || atom.global !== false;
}

/**
 * Whether the downloads and README text in this molecule are offered: they
 * aren't inside a GitHub molecule or an earlier version of the project.
 */
export function offersSinks(molecule) {
  for (let m = molecule; m; m = m.parent) {
    if (m.atomType === "GitHubMolecule" || m.isPastVersion) return false;
  }
  return true;
}

/**
 * Whether this atom makes a file nobody can download: it's in an earlier
 * version of the project. Preparing one can take minutes.
 */
export function isUselessDownload(atom) {
  if (atom.atomType !== "Export" && atom.atomType !== "Gcode") return false;
  let top = atom;
  while (top.parent) top = top.parent;
  return Boolean(top.isPastVersion);
}

/**
 * The Export, Gcode and Readme atoms this molecule offers, including those in
 * the plain molecules inside it (Molecule.collectExportAndGcodeAtoms and
 * requestReadme look in the same places).
 */
export function offeredSinks(molecule, found = []) {
  if (!offersSinks(molecule)) return found;
  const visit = (mol) => {
    for (const atom of mol.nodesOnTheScreen ?? []) {
      if (isSink(atom)) found.push(atom);
      else if (atom.atomType === "Molecule") visit(atom);
    }
  };
  visit(molecule);
  return found;
}

/** The molecule shown in the editor and the ones around it, top level first. */
export function openMolecules() {
  const top = GlobalVariables.topLevelMolecule;
  const open = [];
  for (let m = GlobalVariables.currentMolecule; m; m = m.parent) {
    open.unshift(m);
  }
  if (top && !open.includes(top)) open.unshift(top);
  return open;
}

// Atoms an agent tool is waiting on, so leaving a molecule doesn't defer them
const pins = new Map();

/** Keep this atom computed until unpin, whatever molecule is open. */
export function pin(atom) {
  pins.set(atom, (pins.get(atom) ?? 0) + 1);
}

export function unpin(atom) {
  const count = (pins.get(atom) ?? 0) - 1;
  if (count > 0) pins.set(atom, count);
  else pins.delete(atom);
}

/** Every atom inside `root`, at any depth (not `root` itself). */
export function atomsInside(root) {
  const atoms = [];
  const stack = [...(root?.nodesOnTheScreen ?? [])];
  while (stack.length) {
    const atom = stack.pop();
    atoms.push(atom);
    if (atom.nodesOnTheScreen) stack.push(...atom.nodesOnTheScreen);
  }
  return atoms;
}

/**
 * The atoms that have to be computed: see the top of this file.
 * @param {object} top - The top-level molecule
 * @param {object} [options]
 * @param {object[]} [options.open] - Open molecules (default: openMolecules())
 * @returns {Set<object>}
 */
export function neededAtoms(top, { open = openMolecules() } = {}) {
  const needed = new Set();
  const stack = [];
  const need = (atom) => {
    if (atom && !needed.has(atom)) {
      needed.add(atom);
      stack.push(atom);
    }
  };
  need(top);
  offeredSinks(top).forEach(need);
  open.forEach((molecule) => molecule.nodesOnTheScreen?.forEach(need));
  pins.forEach((_, atom) => need(atom));
  while (stack.length) {
    const atom = stack.pop();
    atom.demandedDependencies?.().forEach(need);
  }
  return needed;
}

/**
 * Order atoms so each comes before the ones it uses: deferring them in this
 * order, nothing still computing ever sees a source switch off.
 */
function dependentsFirst(atoms) {
  const among = new Set(atoms);
  const done = new Set();
  const sourcesFirst = [];
  for (const start of atoms) {
    if (done.has(start)) continue;
    done.add(start);
    // Depth-first, without recursion: chains can be thousands of atoms long
    const stack = [{ atom: start, sources: null, next: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1];
      frame.sources ??= (frame.atom.demandedDependencies?.() ?? []).filter(
        (source) => among.has(source),
      );
      if (frame.next < frame.sources.length) {
        const source = frame.sources[frame.next++];
        if (!done.has(source)) {
          done.add(source);
          stack.push({ atom: source, sources: null, next: 0 });
        }
      } else {
        sourcesFirst.push(frame.atom);
        stack.pop();
      }
    }
  }
  return sourcesFirst.reverse();
}

/**
 * Stop computing what nothing needs any more (after the user leaves a
 * molecule). Deferred atoms keep their last result; they compute again when
 * something needs them.
 * @param {object} [top] - The top-level molecule
 * @returns {number} How many atoms were deferred
 */
export function deferUnneeded(top = GlobalVariables.topLevelMolecule) {
  if (!top) return 0;
  const needed = neededAtoms(top);
  const unneeded = atomsInside(top).filter(
    (atom) => atom.status !== Status.DISABLED && !needed.has(atom),
  );
  for (const atom of dependentsFirst(unneeded)) atom.defer();
  return unneeded.length;
}

/** Whether this atom is deferred: not computed until something needs it. */
export function isDeferred(atom) {
  return atom?.status === Status.DISABLED;
}

/**
 * Whether a deferred atom's last result is out of date: something it was
 * computed from has changed since, or is out of date itself. False for an
 * atom that isn't deferred or was never computed.
 */
export function isStale(atom, memo = new Map()) {
  if (!isDeferred(atom) || atom.readyEpoch === undefined) return false;
  if (memo.has(atom)) return memo.get(atom);
  memo.set(atom, false); // in case names refer back
  const since = atom.readyEpoch;
  const newer = (entity) => (entity?.readyEpoch ?? -1) > since;
  const stale =
    (atom.inputs ?? []).some(newer) ||
    newer(atom.parentAP) ||
    (atom.demandedDependencies?.() ?? []).some(
      (source) => newer(source) || isStale(source, memo),
    );
  memo.set(atom, stale);
  return stale;
}
