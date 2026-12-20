/**
 * Arranging a molecule's atoms on the flow canvas, for the editor's Arrange
 * Atoms command and the AI agent bridge. The layout itself is atomLayout.js.
 */
import GlobalVariables from "./globalvariables.js";
import { layoutAtoms } from "./atomLayout.js";
import { MoveAtomsCommand, setAtomPosition } from "./undoCommands.js";

/**
 * The flow canvas on a 1500 x 900 window, for spacing atoms when the canvas
 * isn't on screen.
 */
const FALLBACK_CANVAS = { width: 1500, height: 405 };

/** The flow canvas's size and the atoms' radius, in pixels. */
export function layoutView() {
  const canvas = GlobalVariables.canvasElement;
  const width = canvas?.width > 0 ? canvas.width : FALLBACK_CANVAS.width;
  const height = canvas?.height > 0 ? canvas.height : FALLBACK_CANVAS.height;
  return { width, height, radius: GlobalVariables.atomSize * width };
}

function roleOf(atom) {
  if (atom.atomType === "Input") return "input";
  if (atom.atomType === "Output") return "output";
  return "atom";
}

/**
 * A molecule's atoms and wires as a layout graph.
 * @param {object} molecule
 * @param {(atom: object) => boolean} free - which atoms may be placed
 */
export function moleculeGraph(molecule, free) {
  const atoms = (molecule.nodesOnTheScreen || []).filter(
    (atom) => !atom.isFabrication,
  );
  const nodes = atoms.map((atom) => ({
    id: String(atom.uniqueID),
    x: Number(atom.x) || 0,
    y: Number(atom.y) || 0,
    role: roleOf(atom),
    tipX: atom.tipX, // Input atoms only
    free: free(atom),
  }));
  const edges = [];
  for (const atom of atoms) {
    for (const connector of atom.output?.connectors || []) {
      const target = connector.attachmentPoint2?.parentMolecule;
      if (target) {
        edges.push({
          from: String(atom.uniqueID),
          to: String(target.uniqueID),
        });
      }
    }
  }
  return { nodes, edges };
}

/**
 * Arrange a molecule's atoms so wires run left to right without crossing:
 * every atom, or only those `free` picks, placed among the others (which move
 * right only to make room, unless makeRoom is false). Input atoms stay, and
 * the Output stays at the right edge. The move is one undo step.
 * @param {object} molecule
 * @param {{ free?: (atom: object) => boolean, makeRoom?: boolean, description?: string }} [options]
 * @returns {number} how many atoms moved
 */
export function arrangeAtoms(
  molecule,
  { free = () => true, makeRoom = true, description = "Arrange atoms" } = {},
) {
  const moved = layoutAtoms(moleculeGraph(molecule, free), layoutView(), {
    makeRoom,
  });
  const before = [];
  for (const atom of molecule.nodesOnTheScreen || []) {
    const to = moved.get(String(atom.uniqueID));
    if (!to) continue;
    before.push({ id: String(atom.uniqueID), x: atom.x, y: atom.y });
    setAtomPosition(atom, to.x, to.y);
  }
  if (before.length) {
    GlobalVariables.pushUndoCommand(
      new MoveAtomsCommand(before, molecule, description),
    );
  }
  return before.length;
}

/**
 * The editor's Arrange Atoms command: the selected atoms when two or more are
 * selected (placed among the rest, which stay), otherwise the whole molecule
 * on screen.
 * @returns {number} how many atoms moved
 */
export function arrangeOpenMolecule() {
  const molecule = GlobalVariables.currentMolecule;
  if (!molecule) return 0;
  const selected = (molecule.nodesOnTheScreen || []).filter(
    (atom) => atom.selected && roleOf(atom) === "atom",
  );
  if (selected.length >= 2) {
    const picked = new Set(selected);
    return arrangeAtoms(molecule, {
      free: (atom) => picked.has(atom),
      makeRoom: false,
      description: "Arrange selected atoms",
    });
  }
  return arrangeAtoms(molecule);
}
