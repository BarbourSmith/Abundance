/**
 * The colors of a comparison on the flow canvas: new and changed atoms and
 * their wires in green, and in dashed red the ones that are gone, which are
 * drawn from the older version's file.
 */
import GlobalVariables from "./globalvariables.js";
import { TOP } from "./atomChanges.js";

const GREEN = "#a1f908";
const RED = "#ff8a80";
const CANVAS_COLOR = "#3f4243"; // --flowCanvas-background
const FADED = 0.25;
const RING_GAP = 3;
// How far wires bend, as in Connector.draw
const BEND = 100;

const RECTANGLES = [
  "Add-BOM-Tag",
  "Constant",
  "Equation",
  "ExtractTag",
  "Extract Tag",
  "Part",
  "PickParts",
  "Tag",
];

/**
 * @typedef {object} Marks
 * @property {Map<string, import("./atomChanges.js").MoleculeChanges>} molecules
 * @property {string|null} pointedAt - The ID of an atom to make stand out
 */

/** Text beside an atom, readable over the wires. */
function drawTag(text, x, y, color) {
  const { c } = GlobalVariables;
  c.save();
  c.font = GlobalVariables.canvasFont;
  c.textAlign = "start";
  c.lineJoin = "round";
  c.lineWidth = 4;
  c.strokeStyle = CANVAS_COLOR;
  c.strokeText(text, x, y);
  c.fillStyle = color;
  c.fillText(text, x, y);
  c.restore();
}

/** Around an atom, following its shape. */
function traceOutline(atom, x, y, radius) {
  const { c } = GlobalVariables;
  c.beginPath();
  if (atom.atomType === "Input") {
    const half = atom.height / 2 + RING_GAP;
    c.moveTo(0, y - half);
    c.lineTo(atom.width + 1, y - half);
    c.lineTo(atom.width + radius / 2 + RING_GAP + 1, y);
    c.lineTo(atom.width + 1, y + half);
    c.lineTo(0, y + half);
  } else if (RECTANGLES.includes(atom.atomType)) {
    // As Atom.draw places it
    c.rect(
      x - radius * 1.25 - RING_GAP,
      y - atom.height / 1.5 - RING_GAP,
      radius * 2.5 + RING_GAP * 2,
      atom.height * 1.25 + RING_GAP * 2,
    );
  } else {
    c.arc(x, y, radius + RING_GAP, 0, Math.PI * 2);
  }
}

function markAtom(atom, state) {
  const { c } = GlobalVariables;
  const x = GlobalVariables.widthToPixels(atom.x);
  const y = GlobalVariables.heightToPixels(atom.y);
  const radius = GlobalVariables.widthToPixels(atom.radius);
  c.save();
  c.strokeStyle = GREEN;
  c.lineWidth = 3;
  traceOutline(atom, x, y, radius);
  c.stroke();
  c.font = GlobalVariables.canvasFont;
  const nameWidth = c.measureText(atom.name).width;
  c.restore();
  // The project's output is at the edge, with no room beside its name
  if (atom.atomType === "Output") return;
  if (atom.atomType === "Input") {
    drawTag(state, atom.width + radius / 2 + 10, y + 3, GREEN);
  } else drawTag(state, x + radius + nameWidth + 8, y - radius, GREEN);
}

/** Where an atom's wires end: a drawn one, or one that's gone. */
function wireEnds(atom) {
  const radius = atom.output
    ? 0
    : GlobalVariables.widthToPixels(GlobalVariables.atomSize);
  const x = GlobalVariables.widthToPixels(atom.output?.x ?? atom.x);
  const y = GlobalVariables.heightToPixels(atom.y);
  return { out: [x + radius, y], in: GlobalVariables.widthToPixels(atom.x) };
}

function drawRemoved(molecule, { removedAtoms, removedWires }, alphaOf) {
  const { c } = GlobalVariables;
  const atoms = new Map(
    [...molecule.nodesOnTheScreen, ...removedAtoms].map((atom) => [
      atom.uniqueID,
      atom,
    ]),
  );
  c.save();
  c.strokeStyle = RED;
  c.setLineDash([5, 4]);
  c.lineWidth = 1.5;
  for (const { ap1ID, ap2ID } of removedWires) {
    const from = atoms.get(ap1ID);
    const to = atoms.get(ap2ID);
    if (!from || !to) continue;
    c.globalAlpha = Math.max(alphaOf(ap1ID), alphaOf(ap2ID));
    const [startX, startY] = wireEnds(from).out;
    const endX =
      wireEnds(to).in - GlobalVariables.widthToPixels(GlobalVariables.atomSize);
    const endY = GlobalVariables.heightToPixels(to.y);
    c.beginPath();
    c.moveTo(startX, startY);
    c.bezierCurveTo(startX + BEND, startY, endX - BEND, endY, endX, endY);
    c.stroke();
  }
  const radius = GlobalVariables.widthToPixels(GlobalVariables.atomSize);
  c.lineWidth = 3;
  for (const atom of removedAtoms) {
    if (atom.isFabrication) continue; // never on the canvas
    const x = GlobalVariables.widthToPixels(atom.x);
    const y = GlobalVariables.heightToPixels(atom.y);
    c.globalAlpha = alphaOf(atom.uniqueID);
    c.fillStyle = CANVAS_COLOR;
    c.beginPath();
    c.arc(x, y, radius, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    const name = `${atom.name || atom.atomType} `;
    c.font = GlobalVariables.canvasFont;
    const nameWidth = c.measureText(name).width;
    drawTag(name, x + radius, y - radius, "white");
    drawTag("removed", x + radius + nameWidth + 4, y - radius, RED);
  }
  c.restore();
}

/**
 * Draws the open molecule with its changes marked.
 * @param {object|undefined} molecule
 * @param {Marks} marks
 */
export function drawMarkedAtoms(molecule, { molecules, pointedAt }) {
  const { c } = GlobalVariables;
  if (!molecule) return;
  const changes = molecules.get(molecule.parent ? molecule.uniqueID : TOP);
  const fades = !!pointedAt && !!changes?.states.has(pointedAt);
  const alphaOf = (id) => (fades && id !== pointedAt ? FADED : 1);

  // Both ends draw a wire, so it's green until all is drawn. Then it gets its
  // color back, as the editor may show it next.
  const wires = molecule.nodesOnTheScreen
    .filter((atom) => changes?.states.has(atom.uniqueID))
    .flatMap((atom) => atom.output?.connectors ?? []);
  const colors = wires.map((wire) => wire.color);
  wires.forEach((wire) => {
    wire.color = GREEN;
  });
  for (const atom of molecule.nodesOnTheScreen) {
    const marked = changes?.states.has(atom.uniqueID);
    c.globalAlpha = alphaOf(atom.uniqueID);
    atom.update();
    if (marked && !atom.isFabrication) {
      markAtom(atom, changes.states.get(atom.uniqueID));
    }
  }
  wires.forEach((wire, n) => {
    wire.color = colors[n];
  });
  if (changes) drawRemoved(molecule, changes, alphaOf);
  c.globalAlpha = 1;
}
