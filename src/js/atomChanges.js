/**
 * What changed between two versions of a project, in words and by atom: the
 * list in the Collaborate page, and the colors on its canvas.
 *
 * Works on the saved project files, so it needs nothing computed. Moving an
 * atom on the canvas isn't a change, and neither is a value that only follows
 * the wire connected to it.
 */
import { ITEM_FIELDS } from "./BOM.js";
import GlobalVariables from "./globalvariables.js";
import { normalizeProject } from "./projectMerge.js";

/** Stands for the project itself, whose own ID can differ between versions. */
export const TOP = "top";

/** Saved by atoms without being something the user set. */
const NOT_A_CHANGE = new Set([
  "uniqueID",
  "atomType",
  "name",
  "x",
  "y",
  "ioValues",
  "allAtoms",
  "allConnectors",
  "BOMitem", // a copy of the inputs
  "compiledCode",
  "interpreterVersion",
  "codeVersion",
  "compiledBom",
  "importIndex",
  "unionIndex",
  "tagIndex",
  "fileTypeVersion",
  "filetypeVersion",
  "lastReloadedFromGithubAt",
  "topLevel",
  "parentRepo",
  "value",
  "unitsKey", // a molecule's follow the project's, compared on their own
]);

const FIELD_NAMES = {
  code: "code",
  readMeText: "text",
  readmeText: "text",
  currentEquation: "equation",
  description: "description",
};
// Every atom has a description, but only these have one the user can write
const HAS_DESCRIPTION = ["Molecule", "GitHubMolecule"];

const MAX_DETAILS = 2;
const LONGEST_VALUE = 24;
const GEOMETRY = "__GEOMETRY_INPUT__";

/** @typedef {"added"|"removed"|"changed"} ChangeState */

/**
 * @typedef {object} AtomChange
 * @property {string} id - The atom's unique ID
 * @property {string} name
 * @property {ChangeState} state
 * @property {string} detail - What happened to it, in words
 * @property {string[]} parts - Names of the parts it puts on the parts list
 */

/**
 * @typedef {object} MoleculeChanges - How to mark the atoms of one molecule
 * @property {Map<string, ChangeState>} states - By atom ID
 * @property {object[]} removedAtoms - As they were saved
 * @property {object[]} removedWires - The connectors that went with them
 */

const isText = (value) => typeof value === "string" && value.trim() !== "";
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byId = (molecule) =>
  new Map((molecule.allAtoms ?? []).map((atom) => [atom.uniqueID, atom]));
const wireKey = ({ ap1ID, ap2ID, ap2Name }) =>
  JSON.stringify([ap1ID, ap2ID, ap2Name]);
const wiresOf = (molecule) => (molecule.allConnectors ?? []).filter(Boolean);

function labelOf(atom) {
  if (atom.isFabrication) return "Fabricate";
  return atom.name || atom.atomType;
}

function showValue(value) {
  if (value === undefined || value === null || value === "") return "empty";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "number") return String(+value.toFixed(3));
  if (typeof value !== "string") return null; // a list or a point
  return value.length > LONGEST_VALUE || value.includes("\n") ? null : value;
}

/** An input's value as the user set it: what they typed, if an equation. */
const setValue = (io) =>
  isText(io?.currentEquation) ? io.currentEquation : io?.ioValue;

function describeValue(name, before, after) {
  const from = showValue(before);
  const to = showValue(after);
  const change =
    from === null || to === null
      ? "edited"
      : // Not saved while at its default, whatever that is
        before === undefined
        ? `now ${to}`
        : after === undefined
          ? `was ${from}`
          : `${from}, now ${to}`;
  return [name, change].filter(Boolean).join(" ");
}

/** The inputs of an atom that nothing is connected to, by name. */
function ownInputs(atom, wiredNames) {
  return new Map(
    (atom.ioValues ?? [])
      .filter(({ name, ioValue }) => ioValue !== GEOMETRY && !wiredNames(name))
      .map((io) => [io.name, setValue(io)]),
  );
}

const defaults = new Map(); // atom type -> Map of input name -> value

/** What a type of atom has in its inputs until something is set. */
function defaultsOf(atomType) {
  if (!defaults.has(atomType)) {
    let inputs = [];
    try {
      const { creator } = Object.values(GlobalVariables.availableTypes).find(
        (type) => type.atomType === atomType,
      );
      // Its ID is given, so none is taken from the project's
      ({ inputs } = new creator({ uniqueID: `defaults-${atomType}` }));
    } catch {
      // A type that is gone, or that needs a project: its values are listed
    }
    defaults.set(
      atomType,
      new Map(inputs.map(({ name, defaultValue }) => [name, defaultValue])),
    );
  }
  return defaults.get(atomType);
}

/**
 * Whether an input that an atom was saved without only has what it had all
 * along. Loading a project from before the input existed adds it.
 */
function wasAlready(name, value, before) {
  const { atomType, BOMitem } = before;
  // These have no inputs until the ones inside them are placed
  if (["Molecule", "GitHubMolecule", "Input"].includes(atomType)) return false;
  return (
    same(value, defaultsOf(atomType).get(name)) ||
    // Older parts only had it there
    (ITEM_FIELDS[name] !== undefined &&
      same(value, BOMitem?.[ITEM_FIELDS[name]]))
  );
}

/** Whether loading dropped a layout that an older version of the app saved. */
const lostOldLayout = (before, after) =>
  after.atomType === "CutLayout" &&
  before.placementsVersion !== after.placementsVersion &&
  after.placements?.length === 0;

/**
 * Whether a Fabrication canvas only has what the app put on it when it was
 * opened: a row for each material, as it was made.
 */
function isUntouched(fabrication) {
  if (Object.keys(fabrication.faces ?? {}).length) return false;
  const atoms = byId(fabrication);
  const made = new Set();
  const setOn = (atom) => {
    const copy = normalizeProject(atom);
    // As in Fabrication.signature()
    ["x", "y", "orientations", "orientationsForHashed"].forEach(
      (field) => delete copy[field],
    );
    return copy;
  };
  for (const chain of fabrication.chains ?? []) {
    let asMade;
    try {
      asMade = JSON.parse(chain.made);
    } catch {
      return false;
    }
    const isSame = chain.atoms.every((id, i) => {
      made.add(id);
      const atom = atoms.get(id);
      return atom && asMade[i] && same(setOn(asMade[i][0]), setOn(atom));
    });
    if (!isSame) return false;
  }
  return [...atoms.values()].every(
    ({ uniqueID, atomType }) =>
      made.has(uniqueID) || atomType === "FinishedDesign",
  );
}

/** What was set differently on an atom itself, not on what's inside it. */
function ownChanges(before, after, wiredNames) {
  const details = [];
  // An Equation is named after its equation, which is compared below
  if (labelOf(before) !== labelOf(after) && after.atomType !== "Equation") {
    details.push(`was called ${labelOf(before)}`);
  }
  const from = ownInputs(before, wiredNames);
  const to = ownInputs(after, wiredNames);
  for (const name of new Set([...from.keys(), ...to.keys()])) {
    if (!from.has(name) && wasAlready(name, to.get(name), before)) continue;
    if (!same(from.get(name) ?? "", to.get(name) ?? "")) {
      details.push(describeValue(name, from.get(name), to.get(name)));
    }
  }
  let otherSettings = false;
  for (const field of Object.keys(after)) {
    if (NOT_A_CHANGE.has(field) || same(before[field], after[field])) continue;
    // Newer versions of the app save fields that older ones didn't have
    if (before[field] === undefined) continue;
    if (field === "placements" && lostOldLayout(before, after)) continue;
    if (field === "description" && !HAS_DESCRIPTION.includes(after.atomType)) {
      continue;
    }
    if (field in FIELD_NAMES) {
      details.push(
        describeValue(FIELD_NAMES[field], before[field], after[field]),
      );
    } else otherSettings = true;
  }
  if (otherSettings) details.push("settings changed");
  return details;
}

function partNames(atom, names = new Set()) {
  if (atom.atomType === "Part" || atom.atomType === "Add-BOM-Tag") {
    const name =
      atom.ioValues?.find((io) => io.name === "Item Name")?.ioValue ??
      atom.BOMitem?.BOMitemName;
    if (isText(name)) names.add(name);
  }
  atom.allAtoms?.forEach((inside) => partNames(inside, names));
  return names;
}

const partsOf = (...atoms) => [
  ...atoms.reduce((names, atom) => partNames(atom, names), new Set()),
];

/**
 * The changes to the atoms of one molecule, as AtomChanges with all their
 * details. Notes each molecule's marks in `molecules` on the way.
 */
function compareMolecules(before, after, id, molecules) {
  const oldAtoms = byId(before);
  const newAtoms = byId(after);
  const oldWires = wiresOf(before);
  const newWires = wiresOf(after);

  // Connected in both versions, or in one: either way the wires tell
  const wired = new Set(
    [...oldWires, ...newWires].map(({ ap2ID, ap2Name }) =>
      JSON.stringify([ap2ID, ap2Name]),
    ),
  );
  const isWired = (atomId) => (name) =>
    wired.has(JSON.stringify([atomId, name]));

  // A new part's wires come with it, so only those between kept atoms count
  const rewired = new Set();
  const oldKeys = new Set(oldWires.map(wireKey));
  const newKeys = new Set(newWires.map(wireKey));
  for (const wire of [
    ...oldWires.filter((wire) => !newKeys.has(wireKey(wire))),
    ...newWires.filter((wire) => !oldKeys.has(wireKey(wire))),
  ]) {
    const isKept = (atomId) => oldAtoms.has(atomId) && newAtoms.has(atomId);
    if (isKept(wire.ap1ID) && isKept(wire.ap2ID)) rewired.add(wire.ap2ID);
  }

  // The values of a molecule's Input atoms are saved on the molecule. For the
  // project itself nothing else shows them.
  const parameters =
    id === TOP
      ? [before, after].map((molecule) => ownInputs(molecule, () => false))
      : [new Map(), new Map()];

  const changes = [];
  for (const [atomId, atom] of newAtoms) {
    const old = oldAtoms.get(atomId);
    const change = { id: atomId, name: labelOf(atom), kind: atom.atomType };
    if (!old) {
      // Made by opening it, which isn't something the user changed
      if (atom.isFabrication && isUntouched(atom)) continue;
      changes.push({
        ...change,
        state: "added",
        details: [],
        parts: partsOf(atom),
      });
      continue;
    }
    const details = ownChanges(old, atom, isWired(atomId));
    if (atom.atomType === "Input") {
      const [from, to] = parameters.map((values) => values.get(atom.name));
      if (from !== undefined && to !== undefined && !same(from, to)) {
        details.push(describeValue("", from, to));
      }
    }
    if (rewired.has(atomId)) details.push("connected differently");
    if (atom.allAtoms || old.allAtoms) {
      for (const inside of compareMolecules(old, atom, atomId, molecules)) {
        if (inside.state === "changed") {
          details.push(
            ...inside.details.map((detail) =>
              // Only the innermost atom is named, to keep it short
              detail.includes(": ") ? detail : `${inside.name}: ${detail}`,
            ),
          );
        } else details.push(`${inside.name} ${inside.state}`);
      }
    }
    if (details.length > 0) {
      changes.push({
        ...change,
        state: "changed",
        details,
        parts: partsOf(old, atom),
      });
    }
  }
  const removedAtoms = (before.allAtoms ?? []).filter(
    ({ uniqueID }) => !newAtoms.has(uniqueID),
  );
  for (const atom of removedAtoms) {
    changes.push({
      id: atom.uniqueID,
      name: labelOf(atom),
      kind: atom.atomType,
      state: "removed",
      details: [],
      parts: partsOf(atom),
    });
  }
  if (changes.length > 0) {
    const removed = new Set(removedAtoms.map(({ uniqueID }) => uniqueID));
    molecules.set(id, {
      states: new Map(changes.map((change) => [change.id, change.state])),
      removedAtoms,
      removedWires: oldWires.filter(
        ({ ap1ID, ap2ID }) => removed.has(ap1ID) || removed.has(ap2ID),
      ),
    });
  }
  return changes;
}

const capitalized = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function describeChange({ state, kind, details }) {
  if (state === "added") return kind === "Molecule" ? "New part" : "New";
  if (state === "removed") return "Taken out";
  const distinct = [...new Set(details)];
  const more = distinct.length - MAX_DETAILS;
  return capitalized(
    [
      ...distinct.slice(0, MAX_DETAILS),
      ...(more > 0 ? [`and ${more} more`] : []),
    ].join(", "),
  );
}

const ORDER = ["added", "changed", "removed"];

/**
 * @param {object} before - A project file
 * @param {object} after - A later version of it
 * @returns {{changes: AtomChange[], molecules: Map<string, MoleculeChanges>}}
 *   The changes on the project's own canvas, new ones first, and the marks for
 *   each molecule that has any, by its unique ID (TOP for the project)
 */
export function compareProjects(before, after) {
  const [from, to] = [before, after].map(normalizeProject);
  const molecules = new Map();
  const changes = compareMolecules(from, to, TOP, molecules)
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state))
    .map((change) => ({
      id: change.id,
      name: change.name,
      state: change.state,
      detail: describeChange(change),
      parts: change.parts,
    }));
  if (from.unitsKey && to.unitsKey && from.unitsKey !== to.unitsKey) {
    changes.push({
      id: TOP,
      name: "Units",
      state: "changed",
      detail: capitalized(describeValue("", from.unitsKey, to.unitsKey)),
      parts: [],
    });
  }
  return { changes, molecules };
}

/** Names the changes in a sentence: "Base and Screws", "Base, Lid and 3 more". */
export function nameChanges(changes) {
  const names = changes.map(({ name }) => name);
  if (names.length <= 3) {
    return names.join(", ").replace(/, ([^,]*)$/, " and $1");
  }
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}
