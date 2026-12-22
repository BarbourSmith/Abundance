import Molecule from "./molecule.js";
import GlobalVariables from "../js/globalvariables.js";
import { setAtomPosition } from "../js/undoCommands.js";
import { offersSinks } from "../js/demand.js";

/** Sheet materials a router cuts, which get the whole cutting chain. */
const SHEETS =
  /\b(ply|plywood|wood|mdf|hdf|osb|hardboard|masonite|chipboard|particle ?board|melamine|hdpe|acrylic)\b/i;

/** The atoms that follow Pick Parts for a material, in order. */
export function chainFor({ madeBy, material }) {
  if (madeBy === "Print") return ["Export"];
  return SHEETS.test(material) ? ["CutOrient", "CutLayout", "Gcode"] : [];
}

/** A material of "" stands for the parts that have none. */
const keyOf = ({ madeBy, material }) => `${madeBy}|${material}`;

/**
 * The canvas where a project's parts are prepared for cutting and printing. It
 * is one of the project's molecules, so it is saved, computed and offered for
 * download like the others, but the Design canvas doesn't show it: the switch
 * at the top of the editor opens it. It has no Output atom; a Finished Design
 * atom brings the project's output in.
 *
 * Each material tagged in the design gets a ready-made chain of atoms, and so
 * do the parts with no material.
 * `chains` remembers which were made, so one the user deletes stays deleted,
 * and what they looked like, so one nobody changed can go when its material
 * does.
 */
export default class Fabrication extends Molecule {
  constructor(values) {
    super(values);
    this.isFabrication = true;
    this.name = "Fabrication";
    this.chains = Array.isArray(values?.chains) ? values.chains : [];
    this.radius = 0; // nothing can click it or connect to it
  }

  // The Design canvas doesn't show it
  update() {}
  draw() {}
  selectBox() {}
  deleteByUser() {}

  placeAtom(atom, ...rest) {
    if (atom.atomType === "Output") return Promise.resolve();
    return super.placeAtom(atom, ...rest);
  }

  deserialize(json, ...rest) {
    const allAtoms = json.allAtoms ?? [];
    const hasStart = allAtoms.some((a) => a.atomType === "FinishedDesign");
    const start = {
      atomType: "FinishedDesign",
      uniqueID: GlobalVariables.generateUniqueID(),
      x: 0.08,
      y: 0.5,
    };
    return super.deserialize(
      hasStart ? json : { ...json, allAtoms: [start, ...allAtoms] },
      ...rest,
    );
  }

  serialize(offset) {
    return {
      ...super.serialize(offset),
      isFabrication: true,
      chains: this.chains,
    };
  }

  /** Its result is the finished design: there is no Output atom to ask. */
  getOutputAtom() {
    return this.nodesOnTheScreen.find(
      (atom) => atom.atomType === "FinishedDesign",
    );
  }

  onOutputReady(value) {
    this.setReady(value);
  }

  sendToRender() {
    this.getOutputAtom()?.sendToRender();
  }

  // The parts list is the project's
  compileBom() {
    return this.parent.compileBom();
  }
  partsList() {
    return this.parent.partsList();
  }
  measureParts() {
    return this.parent.measureParts();
  }
  createBom(setInputChanged) {
    return this.parent.createBom(setInputChanged);
  }

  createInputParams() {
    return {
      about: {
        type: "note",
        value:
          "Cut and print the parts tagged in the design. Each material has its own row: click an atom to change its settings.",
      },
    };
  }

  goToParentMolecule() {
    const isOpen = GlobalVariables.currentMolecule === this;
    super.goToParentMolecule();
    if (!isOpen) return;
    this.selected = false; // or the Delete key would take it
    this.parent.sendToRender();
  }

  /** The materials of the parts to make, each with how it is made. */
  materials() {
    const found = new Map();
    this.parent
      .partsList()
      .filter(({ madeBy }) => madeBy)
      .forEach(({ madeBy, material = "" }) => {
        found.set(keyOf({ madeBy, material }), { madeBy, material });
      });
    return [...found.values()];
  }

  isPicked(group) {
    return this.nodesOnTheScreen.some(
      (atom) =>
        atom.atomType === "PickParts" &&
        !atom.byName && // one part isn't the whole material
        keyOf(atom) === keyOf(group),
    );
  }

  /** Materials tagged in the design that nothing here picks. */
  missingMaterials() {
    return this.materials().filter((group) => !this.isPicked(group));
  }

  /** The design's parts, or the settings on their tags, may have changed. */
  partsChanged() {
    this.getOutputAtom()?.onUpstreamChange();
    return this.syncChains().catch((err) => {
      console.error("Couldn't update the Fabrication canvas:", err);
    });
  }

  /**
   * Add a chain for each new material, and take away those nobody changed
   * whose material is gone.
   */
  syncChains() {
    // One at a time, or two could add the same chain
    this.syncing = (this.syncing ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.updateChains());
    return this.syncing;
  }

  async updateChains() {
    // Until the design is computed, its materials aren't known
    if (!this.parent.value || !offersSinks(this)) return;
    const materials = this.materials();
    const used = new Set(materials.map(keyOf));

    this.chains = this.chains.filter((chain) => {
      if (used.has(keyOf(chain)) || this.signature(chain.atoms) !== chain.made)
        return true;
      chain.atoms.forEach((id) =>
        this.atomById(id)?.deleteNode(false, true, false),
      );
      return false;
    });

    const known = new Set(this.chains.map(keyOf));
    const added = materials.filter(
      (group) => !known.has(keyOf(group)) && !this.isPicked(group),
    );
    for (const group of added) await this.addChain(group);
    this.fitRows();
    if (!added.length) return;
    if (GlobalVariables.currentMolecule === this) this.enableAllChildren();
    else if (this.isEnabled()) this.enableOfferedSinks();
  }

  /** Move the rows closer together when the last ones are off the canvas. */
  fitRows() {
    const top = 0.15;
    const bottom = 0.92;
    const lowest = Math.max(...this.nodesOnTheScreen.map((atom) => atom.y));
    if (lowest < 0.97) return;
    this.nodesOnTheScreen.forEach((atom) => {
      if (atom.y <= top) return;
      const y = top + ((atom.y - top) * (bottom - top)) / (lowest - top);
      setAtomPosition(atom, atom.x, y);
    });
  }

  atomById(id) {
    return this.nodesOnTheScreen.find((atom) => atom.uniqueID === id);
  }

  async addChain({ madeBy, material }) {
    const start = this.getOutputAtom();
    const rows = this.nodesOnTheScreen
      .filter((atom) => atom !== start)
      .map((atom) => atom.y);
    const y = rows.length ? Math.max(...rows) + 0.2 : 0.2;
    const partName = `${material || madeBy} parts`;
    const atoms = [];
    let previous = start.uniqueID;
    for (const atomType of ["PickParts", ...chainFor({ madeBy, material })]) {
      const uniqueID = GlobalVariables.generateUniqueID();
      await this.placeAtom(
        {
          atomType,
          uniqueID,
          x: 0.27 + atoms.length * 0.18,
          y,
          ...(atomType === "PickParts" && { madeBy, material }),
          ...(["Export", "Gcode"].includes(atomType) && {
            partName,
            ioValues: [
              {
                name: "Part Name",
                ioValue: partName,
                currentEquation: partName,
              },
            ],
          }),
        },
        false,
      );
      this.placeConnector(
        { ap1ID: previous, ap2ID: uniqueID, ap2Name: "geometry" },
        true,
      );
      atoms.push(uniqueID);
      previous = uniqueID;
    }
    this.chains.push({ madeBy, material, atoms, made: this.signature(atoms) });
  }

  /** What the user can change about some atoms, leaving out their places. */
  signature(ids) {
    return JSON.stringify(
      ids.map((id) => {
        const atom = this.atomById(id);
        if (!atom) return null;
        const saved = atom.serialize();
        // Not kept: places, and what Cut Orient works out by itself
        delete saved.x;
        delete saved.y;
        delete saved.orientations;
        delete saved.orientationsForHashed;
        const wires = (atom.output?.connectors ?? []).map(
          (wire) => wire.attachmentPoint2?.parentMolecule?.uniqueID,
        );
        const sources = atom.inputs.flatMap((input) =>
          input.connectors.map(
            (wire) => wire.attachmentPoint1?.parentMolecule?.uniqueID,
          ),
        );
        return [saved, wires, sources];
      }),
    );
  }
}

/** Whether a project is open with all its atoms, so its canvases can be shown. */
export function projectHasLoaded() {
  const top = GlobalVariables.topLevelMolecule;
  // One waiting for its file is an empty molecule that's neither of these
  return (
    !!(top?.topLevel || top?.loadedProjectKey) &&
    !GlobalVariables.projectIsLoading
  );
}

/** Show the project's Design canvas, from anywhere in the project. */
export function openDesign() {
  while (GlobalVariables.currentMolecule?.parent) {
    GlobalVariables.currentMolecule.goToParentMolecule();
  }
  return GlobalVariables.currentMolecule;
}

/** Show the project's Fabrication canvas, which is made the first time. */
export async function openFabrication() {
  const top = openDesign();
  const fabrication =
    top.fabrication ??
    (await top.placeAtom(
      {
        atomType: "Molecule",
        isFabrication: true,
        uniqueID: GlobalVariables.generateUniqueID(),
        x: 0.5,
        y: 0.9,
      },
      false,
    ));
  // The user may have opened something else meanwhile
  if (GlobalVariables.currentMolecule !== top) {
    return GlobalVariables.currentMolecule;
  }
  top.nodesOnTheScreen.forEach((atom) => {
    atom.selected = false;
  });
  GlobalVariables.resetView();
  GlobalVariables.currentMolecule = fabrication;
  fabrication.enable();
  await fabrication.partsChanged();
  if (GlobalVariables.currentMolecule === fabrication) {
    fabrication.enableAllChildren();
    fabrication.sendToRender();
  }
  return GlobalVariables.currentMolecule;
}
