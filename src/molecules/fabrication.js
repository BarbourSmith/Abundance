import { computeParams } from "./cutlayout.js";
import Molecule from "./molecule.js";
import GlobalVariables from "../js/globalvariables.js";
import {
  AddAtomCommand,
  CompositeCommand,
  DeleteAtomsCommand,
  setAtomPosition,
  ValueChangeCommand,
} from "../js/undoCommands.js";
import { formatSize, madeByOf } from "../js/BOM.js";
import { EXPORT_TYPES } from "./export.js";
import { offersSinks } from "../js/demand.js";
import { is3D, isLeaf } from "../worker/util";

/** Sheet materials a router cuts, which get G-code. Others get a pattern. */
const SHEETS =
  /\b(ply|plywood|wood|mdf|hdf|osb|hardboard|masonite|chipboard|particle ?board|melamine|hdpe|acrylic)\b/i;

/** The atoms that follow Pick Parts for a material, in order. */
export function chainFor({ material }) {
  const file = !material || SHEETS.test(material) ? "Gcode" : "Export";
  return ["CutOrient", "CutLayout", file];
}

/** A material of "" stands for the parts that have none. */
const keyOf = ({ madeBy, material, part }) =>
  part ? `${madeBy}|${part.material}|${part.name}` : `${madeBy}|${material}`;

const nameOf = (part) => part.BOMitemName || "Part with no name";

/** A part of the parts list, as Pick Parts keeps it. */
const asPicked = (part) => ({
  name: nameOf(part),
  madeBy: madeByOf(part),
  material: part.material ?? "",
});

const partKey = (part) =>
  keyOf({ madeBy: madeByOf(part), part: asPicked(part) });

/**
 * The solid pieces of a shape, in the order Cut Orient goes through them, each
 * with the part it is. A part of several pieces has no key, as they don't turn
 * together.
 */
const piecesOf = (shape) =>
  isLeaf(shape)
    ? is3D(shape)
      ? [{ piece: shape, key: shape.bom?.[0] && partKey(shape.bom[0]) }]
      : []
    : shape.geometry.flatMap(piecesOf);

/** The settings of an Export atom, but not its name. */
const settingsOf = (file) =>
  (file?.atomType === "Export" && file.serialize().ioValues)?.filter?.(
    ({ name }) => !["Part Name", "geometry"].includes(name),
  ) ?? [];

export const GCODE = "G-code";

const FILE_TYPES = ["Export", "Gcode"];

/** The atoms an atom gets its inputs from, or gives its output to. */
const sourcesOf = (atom) =>
  atom.inputs.flatMap((input) =>
    input.connectors.map((wire) => wire.attachmentPoint1?.parentMolecule),
  );
const usersOf = (atom) =>
  (atom.output?.connectors ?? []).map(
    (wire) => wire.attachmentPoint2?.parentMolecule,
  );

/** The nearest atoms of some types before (or after) an atom. */
function nearest(atom, types, next, found = new Set()) {
  next(atom).forEach((other) => {
    if (!other) return;
    if (types.includes(other.atomType)) found.add(other);
    else nearest(other, types, next, found);
  });
  return [...found];
}

/** One undo step, after which Fabricate shows what came back. */
class FabricateCommand extends CompositeCommand {
  constructor(commands, description, fabrication) {
    super(commands, description);
    this.fabrication = fabrication;
  }

  async undo() {
    await super.undo();
    this.fabrication.changed();
  }
}

/**
 * The canvas where a project's parts are prepared for cutting and printing. It
 * is one of the project's molecules, so it is saved, computed and offered for
 * download like the others, but the Design canvas doesn't show it: the switch
 * in the editor's top bar opens it. It has no Output atom; a Finished Design
 * atom brings the project's output in.
 *
 * Each material to cut that is tagged in the design gets a ready-made chain of
 * atoms, and so do the parts with no material. Each part to print gets a file
 * of its own, until the user puts several in one. The user sees the
 * chains as bars for parts, layouts and exports (FabricateFlow.jsx).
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
    // The face each part lies on when cut, where the user picked one
    this.faces = values?.faces ?? {};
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
      ...(Object.keys(this.faces).length && { faces: this.faces }),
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
    const chosen = this.nodesOnTheScreen.find((atom) => atom.selected);
    const laid = this.laidPart();
    if (!chosen && !laid) return this.getOutputAtom()?.sendToRender();
    GlobalVariables.displayedAtom = this;
    // A layout or file that isn't ready has nothing to show
    GlobalVariables.writeToDisplay(chosen ? null : laid, this.getContext());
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
  /** Only the PDF of the parts list, as the parts have bars of their own. */
  createBom(setInputChanged) {
    const pdf = "Download as PDF";
    const { [pdf]: button } = this.parent.createBom(setInputChanged);
    return button ? { [pdf]: button } : {};
  }

  /** The panel names the part whose bar was clicked, see choosePart. */
  get panelTitle() {
    return this.chosenPart()?.BOMitemName ?? this.name;
  }

  /** The settings of the chosen part: where it goes. */
  createInputParams(setInputChanged) {
    this.setInputChanged = setInputChanged;
    const part = this.chosenPart();
    if (!part) {
      return {
        about: {
          type: "note",
          value: "Click a part, layout or export to see it and its settings.",
        },
      };
    }
    const toPrint = madeByOf(part) === "Print";
    const isForIt = (place) => this.madeByOn(place) === madeByOf(part);
    // It can be in several, such as to print it in two materials
    const sheetNames = this.sheetNames();
    const inLayouts = this.sheets()
      .map((sheet, i) => ({ ...sheet, name: sheetNames[i] }))
      .filter((sheet) => sheet.pick && isForIt(sheet));
    const inFiles = this.looseFiles()
      .filter(isForIt)
      .map((place) => ({
        ...place,
        name: place.file.findIOValue("Part Name") || "Parts",
      }));
    const places = [
      ...inLayouts.map((place) => ({
        ...place,
        name: `Layout: ${place.name}`,
      })),
      ...inFiles.map((place) => ({ ...place, name: `Export: ${place.name}` })),
    ];
    const names = places.map(({ name }) => name);
    places.forEach((place, i) => {
      if (names.indexOf(place.name) !== i) place.name += ` (${i + 1})`;
    });
    const its = places.filter(({ pick }) => pick.picks(part));
    const others = places.filter((place) => !its.includes(place));
    const choose = "Choose";
    const newExport = "New export";
    const about = [
      `${part.numberNeeded} needed`,
      formatSize(part.size, this.parent.unitsKey),
      part.material,
      part.extra && "not shown in the model",
    ];
    const key = partKey(part);
    return {
      [`about ${key}`]: {
        type: "note",
        value: about.filter(Boolean).join(", "),
      },
      ...Object.fromEntries(
        its.map(({ name, pick }) => [
          `place ${key} ${pick.uniqueID}`,
          {
            type: "boolean",
            label: name,
            value: true,
            disabled: this.hasOnlyOwnFile(part),
            onChange: (isIn) => !isIn && this.disconnectPart(part, pick),
          },
        ]),
      ),
      [`add ${key}`]: {
        type: "select",
        label: "Add To",
        value: choose,
        options: [choose, ...others.map(({ name }) => name), newExport],
        onChange: (name) => {
          const place = others.find((other) => other.name === name);
          if (place) this.connectPart(part, place.pick);
          else if (name === newExport) this.addExport(madeByOf(part), part);
        },
      },
      ...this.faceParams(part),
    };
  }

  /** The setting for which face a part lies on, if it is laid flat. */
  faceParams(part) {
    const faces = this.facesOf(part);
    if (!faces?.choices.length) return {};
    const { automatic, choices } = faces;
    const key = partKey(part);
    const flipped = (face) =>
      automatic?.normal &&
      face.normal.reduce((sum, n, i) => sum + n * automatic.normal[i], 0) <
        -0.999;
    const sides = choices
      .filter((face) => face.index !== automatic?.index)
      .sort((a, b) => flipped(b) - flipped(a));
    const names = sides.map((face) =>
      flipped(face)
        ? "Opposite face"
        : `${formatSize(face.size.slice(0, 2), this.parent.unitsKey)} side`,
    );
    const options = names.map((name, i) => {
      const before = names.slice(0, i).filter((other) => other === name);
      return before.length ? `${name} (${before.length + 1})` : name;
    });
    const usual = "Automatic";
    const picked = this.faces[key];
    const at = sides.findIndex(
      (face) =>
        face.index === picked?.downwardFaceIndex &&
        face.faceCount === picked.faceCount,
    );
    const value = options[at] ?? usual;
    return {
      [`face ${key}`]: {
        type: "select",
        label: "Face Down",
        title: `The face the part lies on when it is ${madeByOf(part) === "Print" ? "printed" : "cut"}`,
        value,
        options: [usual, ...options],
        onChange: (name) => {
          if (name !== value)
            this.setFace(part, sides[options.indexOf(name)] ?? null);
        },
      },
    };
  }

  /** Each Cut Orient that lays a part flat. */
  orientsOf(part) {
    const orients = [...this.sheets(), ...this.looseFiles()]
      .filter(({ pick }) => pick?.picks(part))
      .map(
        ({ layout, file }) =>
          nearest(layout ?? file, ["CutOrient"], sourcesOf)[0],
      );
    return [...new Set(orients)].filter(Boolean);
  }

  /** The first of them. A part lies on the same face in all. */
  orientOf(part) {
    return this.orientsOf(part)[0];
  }

  /**
   * The faces a part can lie on, and which of them it lies on by itself.
   * Undefined until they are known, which redraws the panel.
   */
  facesOf(part) {
    const orient = this.orientOf(part);
    const pieces = orient?.orientationsFor
      ? piecesOf(orient.orientationsFor)
      : [];
    const at = pieces.findIndex(({ key }) => key === partKey(part));
    const own = orient?.orientations[at];
    if (!own || pieces.length !== orient.orientations.length) return undefined;
    const { piece } = pieces[at];
    this.knownFaces ??= new Map();
    if (!this.knownFaces.has(piece.geometry)) {
      this.knownFaces.set(piece.geometry, null);
      Promise.resolve()
        .then(() =>
          GlobalVariables.cad.restingFaces(piece, orient.getContext()),
        )
        .then((choices) => {
          this.knownFaces.set(piece.geometry, choices);
          this.changed();
        })
        .catch((err) => {
          // Tried again the next time it's needed
          this.knownFaces.delete(piece.geometry);
          console.warn("Couldn't find the faces of a part:", err);
        });
    }
    const choices = this.knownFaces.get(piece.geometry);
    if (!choices) return undefined;
    const index = own.downwardFaceIndex % (own.faceCount || Infinity);
    const normal =
      own.faceNormal ?? choices.find((face) => face.index === index)?.normal;
    return { choices, automatic: { index, normal } };
  }

  /** Cut Orient's choices, with the user's in place of its own. */
  withFaces(orientations, shape) {
    const pieces = piecesOf(shape);
    if (pieces.length !== orientations.length) return orientations;
    return orientations.map((own, i) => {
      const picked = this.faces[pieces[i].key];
      const isSame =
        picked && [undefined, picked.faceCount].includes(own.faceCount);
      return isSame ? picked : own;
    });
  }

  /** Lay a part on a face from facesOf, or on the automatic one (null). */
  setFace(part, face) {
    const before = this.faces;
    const { [partKey(part)]: _, ...others } = before;
    const put = (faces) => {
      this.faces = faces;
      this.orientsOf(part).forEach((orient) => orient.onUpstreamChange());
    };
    this.showsLaid = this.isChosenPart(part);
    put(
      face
        ? {
            ...others,
            [partKey(part)]: {
              downwardFaceIndex: face.index,
              faceCount: face.faceCount,
            },
          }
        : others,
    );
    GlobalVariables.pushUndoCommand(
      new FabricateCommand(
        [{ undo: async () => put(before) }],
        `Turn ${nameOf(part)}`,
        this,
      ),
    );
    this.changed();
  }

  /** The chosen part as it lies to be cut, after its face was changed. */
  laidPart() {
    const part = this.showsLaid && this.chosenPart();
    const orient = part && this.orientOf(part);
    if (orient?.status !== "ready" || !orient.value) return null;
    if (this.laid?.from !== orient.value || this.laid.key !== partKey(part)) {
      const found = piecesOf(orient.value).find(
        ({ key }) => key === partKey(part),
      );
      this.laid = {
        from: orient.value,
        key: partKey(part),
        piece: found?.piece ?? null,
      };
    }
    return this.laid.piece;
  }

  /** The part whose settings the panel shows, if any. */
  chosenPart() {
    if (!this.chosenKey) return undefined;
    return this.parent
      .partsList()
      .find((part) => partKey(part) === this.chosenKey);
  }
  isChosenPart(part) {
    return !!this.chosenKey && partKey(part) === this.chosenKey;
  }
  choosePart(part) {
    const key = part ? partKey(part) : null;
    if (key === (this.chosenKey ?? null)) return;
    this.chosenKey = key;
    this.showsLaid = false;
    this.changed();
  }

  goToParentMolecule() {
    const isOpen = GlobalVariables.currentMolecule === this;
    super.goToParentMolecule();
    if (!isOpen) return;
    this.selected = false; // or the Delete key would take it
    this.parent.sendToRender();
  }

  /** Calls back whenever its sheets, files or their parts change. */
  onChanged(listener) {
    this.listeners ??= new Set();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  changed() {
    this.listeners?.forEach((listener) => listener());
    this.changes = (this.changes ?? 0) + 1;
    this.setInputChanged?.(`fabrication ${this.changes}`); // its open settings
  }

  /**
   * The sheets parts are laid out on: each Cut Layout, with the atom that
   * picks its parts and the files made from it.
   */
  sheets() {
    return this.nodesOnTheScreen
      .filter((atom) => atom.atomType === "CutLayout")
      .map((layout) => ({
        layout,
        pick: nearest(layout, ["PickParts"], sourcesOf)[0] ?? null,
        files: nearest(layout, FILE_TYPES, usersOf),
      }));
  }

  /**
   * The materials a sheet's parts are tagged with. Those with none don't
   * count. A sheet with no parts has the material it was made for.
   */
  materialsOn({ pick }) {
    const parts = pick ? this.partsOf(pick) : [];
    const materials = parts.length
      ? parts.map((part) => part.material)
      : [pick?.material];
    return [...new Set(materials.filter(Boolean))];
  }

  /** The name of each sheet: its material, numbered if there are several. */
  sheetNames() {
    const names = this.sheets().map((sheet) => {
      const materials = this.materialsOn(sheet);
      return materials.length > 1 ? "Mixed materials" : materials[0] || "Sheet";
    });
    return names.map((name, i) => {
      const same = names.filter((other) => other === name).length;
      const before = names.slice(0, i).filter((other) => other === name).length;
      return same > 1 ? `${name} (${before + 1})` : name;
    });
  }

  /** The files of parts that aren't laid out, such as those to print. */
  looseFiles() {
    return this.nodesOnTheScreen
      .filter((atom) => FILE_TYPES.includes(atom.atomType))
      .filter((file) => !nearest(file, ["CutLayout"], sourcesOf).length)
      .map((file) => ({
        file,
        pick: nearest(file, ["PickParts"], sourcesOf)[0] ?? null,
      }));
  }

  /**
   * Whether a sheet or a loose file is for parts to "Cut" or to "Print". It
   * may have none yet.
   */
  madeByOn({ pick }) {
    if (!pick) return null;
    const parts = this.partsOf(pick);
    if (!parts.length) return pick.madeBy;
    return parts.some((part) => madeByOf(part) === "Cut") ? "Cut" : "Print";
  }

  /** Whether a file is of parts laid out to print. */
  printsFrom(file) {
    const sheet = this.sheets().find(({ files }) => files.includes(file));
    return !!sheet && this.madeByOn(sheet) === "Print";
  }

  /** What picks the parts of each sheet and file. */
  picks() {
    const picks = [...this.sheets(), ...this.looseFiles()].map(
      ({ pick }) => pick,
    );
    return [...new Set(picks)].filter(Boolean);
  }

  /** The parts of the design that an atom picks. */
  partsOf(pick) {
    return this.parent.partsList().filter((part) => pick.picks(part));
  }

  /** Whether an atom picks this part and no other. */
  isAlone(part, pick) {
    return this.partsOf(pick).every((also) => partKey(also) === partKey(part));
  }

  /** Whether a part to print is only in a file with no other part. */
  hasOnlyOwnFile(part) {
    if (madeByOf(part) !== "Print") return false;
    const its = this.picks().filter((pick) => pick.picks(part));
    return (
      its.length === 1 &&
      this.isAlone(part, its[0]) &&
      this.looseFiles().some((file) => file.pick === its[0])
    );
  }

  /** Put a part on a sheet or in a file too. It stays where else it is. */
  connectPart(part, pick) {
    if (pick.picks(part)) return;
    GlobalVariables.pushUndoCommand(
      new FabricateCommand(
        [this.changePick(pick, () => pick.takePart(part))],
        `Connect ${nameOf(part)}`,
        this,
      ),
    );
    this.changed();
  }

  /**
   * Take a part off a sheet, or out of a file. One to print that is nowhere
   * else gets a file of its own.
   */
  async disconnectPart(part, pick) {
    if (!pick.picks(part) || this.hasOnlyOwnFile(part)) return;
    const files = this.looseFiles().filter((file) => file.pick === pick);
    const settings = settingsOf(files[0]?.file);
    const commands = [this.changePick(pick, () => pick.leavePart(part))];
    if (madeByOf(part) === "Print") {
      // A file with nothing in it is no use. A sheet can stay empty.
      if (files.length && !this.partsOf(pick).length)
        commands.push(
          this.deletion(this.withSources(files.map(({ file }) => file))),
        );
      if (!this.picks().some((other) => other.picks(part))) {
        const atoms = await this.placePrintChain(part, settings);
        this.startAtoms();
        commands.push(...atoms.map((id) => new AddAtomCommand(id, this)));
      }
    }
    GlobalVariables.pushUndoCommand(
      new FabricateCommand(commands, `Disconnect ${nameOf(part)}`, this),
    );
    this.changed();
  }

  /** Change what a Pick Parts picks, and give the step that undoes it. */
  changePick(pick, change) {
    const before = pick.picked();
    change();
    return new ValueChangeCommand(
      pick.uniqueID,
      this,
      undefined,
      before,
      (atom, picked) => atom.restorePicked(picked),
    );
  }

  /**
   * Add a file for parts that aren't laid out on a sheet. Those to cut are
   * still laid flat.
   * @param {string} madeBy - "Cut" or "Print"
   * @param {object} [part] - Goes in it, and stays where else it is
   */
  async addExport(madeBy, part) {
    const toPrint = madeBy === "Print";
    const names = this.looseFiles().map(({ file }) =>
      file.findIOValue("Part Name"),
    );
    const name = part ? nameOf(part) : toPrint ? "Printed parts" : "Cut parts";
    const like =
      part && this.looseFiles().find(({ pick }) => pick?.picks(part));
    let partName = name;
    for (let n = 2; names.includes(partName); n++) partName = `${name} ${n}`;
    const atoms = await this.placeChain(
      { madeBy, material: null },
      toPrint ? ["PickParts", "Export"] : ["PickParts", "CutOrient", "Export"],
      partName,
      {
        Export: toPrint
          ? settingsOf(like?.file)
          : [{ name: "File Type", ioValue: "SVG" }],
      },
    );
    const commands = atoms.map((id) => new AddAtomCommand(id, this));
    if (part) {
      const pick = this.atomById(atoms[0]);
      commands.push(this.changePick(pick, () => pick.takePart(part)));
    }
    this.fitRows();
    this.startAtoms();
    GlobalVariables.pushUndoCommand(
      new FabricateCommand(commands, "Add export", this),
    );
    this.changed();
    return this.atomById(atoms[atoms.length - 1]);
  }

  /**
   * Add a sheet with no parts on it, the size of the last one. One to print
   * on is the printer's bed, with every copy of its parts.
   */
  async addSheet(madeBy = "Cut") {
    const toPrint = madeBy === "Print";
    const sheets = this.sheets().filter(
      (sheet) => (this.madeByOn(sheet) === "Print") === toPrint,
    );
    const like = sheets[sheets.length - 1]?.layout;
    const isMetric = this.parent.unitsKey === "MM";
    const bed = toPrint ? (isMetric ? 220 : 8.5) : undefined;
    const size = ["Sheet Width", "Sheet Height"].map((name) => ({
      name,
      ioValue: like?.findIOValue(name) ?? bed,
    }));
    const atoms = await this.placeChain(
      { madeBy, material: null, ...(toPrint && { everyCopy: true }) },
      ["PickParts", "CutOrient", "CutLayout", toPrint ? "Export" : "Gcode"],
      `${toPrint ? "Print layout" : "Sheet"} ${sheets.length + 1}`,
      { CutLayout: size.filter(({ ioValue }) => ioValue > 0) },
    );
    this.fitRows();
    this.startAtoms();
    GlobalVariables.pushUndoCommand(
      new FabricateCommand(
        atoms.map((id) => new AddAtomCommand(id, this)),
        "Add sheet",
        this,
      ),
    );
    this.changed();
    return this.atomById(atoms[2]);
  }

  /** Delete a sheet and its files. */
  deleteSheet({ pick, layout, files }) {
    return this.deletePlace(pick, [layout, ...files], "Delete sheet");
  }

  /** Delete one of looseFiles. */
  deleteExport({ pick, file }) {
    return this.deletePlace(pick, [file], "Delete export");
  }

  /**
   * Delete where some parts are. Those to cut are nowhere then, and those to
   * print go back to files of their own.
   */
  async deletePlace(pick, atoms, description) {
    const parts = pick ? this.partsOf(pick) : [];
    const commands = [this.deletion(this.withSources(atoms))];
    const left = new Map(
      parts
        .filter((part) => madeByOf(part) === "Print")
        .filter((part) => !this.picks().some((other) => other.picks(part)))
        .map((part) => [partKey(part), part]),
    );
    for (const part of left.values()) {
      const added = await this.placePrintChain(part);
      commands.push(...added.map((id) => new AddAtomCommand(id, this)));
    }
    if (left.size) this.startAtoms();
    GlobalVariables.pushUndoCommand(
      new FabricateCommand(commands, description, this),
    );
    this.changed();
  }

  /** Some atoms, and those before them that nothing else uses. */
  withSources(atoms) {
    const all = new Set(atoms);
    const visit = (atom) =>
      sourcesOf(atom).forEach((source) => {
        if (!source || all.has(source) || source.atomType === "FinishedDesign")
          return;
        if (!usersOf(source).every((user) => all.has(user))) return;
        all.add(source);
        visit(source);
      });
    atoms.forEach(visit);
    return [...all];
  }

  /** Delete atoms, and give the command that brings them back. */
  deletion(atoms) {
    const wires = new Set(
      atoms.flatMap((atom) =>
        [...atom.inputs, atom.output].flatMap((ap) => ap?.connectors ?? []),
      ),
    );
    const command = new DeleteAtomsCommand(
      atoms.map((atom) => atom.serialize()),
      [...wires].map((wire) => wire.serialize()),
      this,
    );
    atoms.forEach((atom) => atom.deleteNode(false, true, false));
    return command;
  }

  /** The kind of file an atom makes: G-code, or an Export's File Type. */
  fileType(file) {
    return file.atomType === "Gcode" ? GCODE : file.findIOValue("File Type");
  }

  /** What a file's panel shows while there is nothing to download, if so. */
  waitingParams(file, setInputChanged) {
    const sheet = this.sheets().find(({ files }) => files.includes(file));
    if (!sheet) {
      const place = this.looseFiles().find((other) => other.file === file);
      if (!place?.pick || this.partsOf(place.pick).length) return {};
      return {
        [`${file.uniqueID}-empty`]: {
          type: "note",
          value: "Connect parts to this export to get a file.",
        },
      };
    }
    if (sheet.pick && !this.partsOf(sheet.pick).length) {
      return {
        [`${file.uniqueID}-empty`]: {
          type: "note",
          value: "Connect parts to the layout to get a file.",
        },
      };
    }
    return computeParams(sheet.layout, setInputChanged);
  }

  /** The setting that changes it, for the atom's own panel. */
  fileTypeParam(file, setInputChanged) {
    const place =
      this.looseFiles().find((other) => other.file === file) ??
      this.sheets().find(({ files }) => files.includes(file));
    return {
      type: "select",
      label: "File Type",
      value: this.fileType(file),
      // Only what is cut has toolpaths
      options:
        place && this.madeByOn(place) === "Print"
          ? EXPORT_TYPES
          : [GCODE, ...EXPORT_TYPES],
      onChange: async (value) => {
        if (value === this.fileType(file)) return;
        await this.setFileType(file, value);
        setInputChanged?.(value);
      },
    };
  }

  /** Make another kind of file from the same parts. */
  async setFileType(file, type) {
    const before = this.fileType(file);
    if (type === before) return file;
    const setType = (atom, value) => {
      atom.type = value;
      atom.inputs.find(({ name }) => name === "File Type").setValue(value);
    };
    if (file.atomType === "Export" && type !== GCODE) {
      setType(file, type);
      GlobalVariables.pushUndoCommand(
        new FabricateCommand(
          [
            new ValueChangeCommand(
              file.uniqueID,
              this,
              undefined,
              before,
              setType,
            ),
          ],
          "Change file type",
          this,
        ),
      );
      this.changed();
      return file;
    }
    // G-code comes from an atom of its own
    const source = sourcesOf(file)[0];
    const partName = file.findIOValue("Part Name") || file.partName;
    const { x, y, selected: wasSelected } = file;
    const deletion = this.deletion([file]);
    const id = await this.placeStep(
      type === GCODE ? "Gcode" : "Export",
      source,
      { x, y, partName, fileType: type },
    );
    this.startAtoms();
    this.atomById(id).selected = wasSelected;
    GlobalVariables.pushUndoCommand(
      new FabricateCommand(
        [deletion, new AddAtomCommand(id, this)],
        "Change file type",
        this,
      ),
    );
    this.changed();
    return this.atomById(id);
  }

  /** Compute atoms that were just placed. */
  startAtoms() {
    if (GlobalVariables.currentMolecule === this) this.enableAllChildren();
    else if (this.isEnabled()) this.enableOfferedSinks();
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
    const picks = this.nodesOnTheScreen.filter(
      (atom) => atom.atomType === "PickParts",
    );
    // One part picked by name isn't the whole material
    if (picks.some((pick) => !pick.byName && keyOf(pick) === keyOf(group)))
      return true;
    // Its parts may each be on some other sheet, or in a file of their own
    const parts = this.parent
      .partsList()
      .filter(
        (part) =>
          part.madeBy && keyOf({ material: "", ...part }) === keyOf(group),
      );
    return (
      parts.length > 0 &&
      parts.every((part) => picks.some((pick) => pick.picks(part)))
    );
  }

  /** The parts to print, each once. */
  printedParts() {
    const parts = this.parent
      .partsList()
      .filter((part) => part.madeBy && madeByOf(part) === "Print");
    return [...new Map(parts.map((part) => [partKey(part), part])).values()];
  }

  /** Give each part to print that is in no file one of its own. */
  async addPrintFiles() {
    // Projects from before had one file for each material. Its parts get
    // theirs with the same settings.
    const old = this.chains.filter(({ madeBy, part, atoms }) => {
      const [pick, file] = atoms.map((id) => this.atomById(id));
      return (
        madeBy === "Print" &&
        !part &&
        pick?.atomType === "PickParts" &&
        pick.isGroupChosen &&
        !pick.byName &&
        file?.atomType === "Export" &&
        usersOf(pick).length === 1 &&
        !usersOf(file).length
      );
    });
    const settings = new Map();
    old.forEach((chain) => {
      const [pick, file] = chain.atoms.map((id) => this.atomById(id));
      this.partsOf(pick).forEach((part) =>
        settings.set(partKey(part), settingsOf(file)),
      );
      this.deleteChain(chain);
    });
    this.chains = this.chains.filter((chain) => !old.includes(chain));

    const parts = this.printedParts().filter(
      (part) => !this.picks().some((pick) => pick.picks(part)),
    );
    for (const part of parts) {
      const atoms = await this.placePrintChain(
        part,
        settings.get(partKey(part)),
      );
      this.chains.push({
        ...{ madeBy: "Print", part: asPicked(part), atoms },
        made: this.signature(atoms),
      });
    }
    return parts.length > 0;
  }

  placePrintChain(part, settings = []) {
    return this.placeChain(
      { madeBy: "Print", material: null, added: [asPicked(part)] },
      ["PickParts", "Export"],
      nameOf(part),
      { Export: settings },
    );
  }

  /** Give cut parts that only had a Pick Parts atom their sheets. */
  async finishCutChains() {
    for (const chain of this.chains) {
      const pick = this.atomById(chain.atoms[0]);
      if (chain.madeBy !== "Cut" || pick?.atomType !== "PickParts") continue;
      if (usersOf(pick).length) continue;
      const wasChanged = this.signature(chain.atoms) !== chain.made;
      const added = await this.placeSteps(chainFor(chain), pick, {
        partName: `${chain.material || chain.madeBy} parts`,
      });
      chain.atoms = [chain.atoms[0], ...added];
      if (!wasChanged) chain.made = this.signature(chain.atoms);
      this.startAtoms();
    }
  }

  deleteChain({ atoms }) {
    atoms.forEach((id) => this.atomById(id)?.deleteNode(false, true, false));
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
    // Parts with no material may not be equally thick, so the user puts them
    // on sheets
    const groups = this.materials().filter(
      ({ madeBy, material }) => madeBy === "Cut" && material,
    );
    const used = new Set([
      ...groups.map(keyOf),
      ...this.printedParts().map(partKey),
      // Until its parts have files of their own
      ...this.materials()
        .filter(({ madeBy }) => madeBy === "Print")
        .map(keyOf),
    ]);

    this.chains = this.chains.filter((chain) => {
      if (used.has(keyOf(chain)) || this.signature(chain.atoms) !== chain.made)
        return true;
      this.deleteChain(chain);
      return false;
    });

    const known = new Set(this.chains.map(keyOf));
    await this.finishCutChains();
    const added = groups.filter(
      (group) => !known.has(keyOf(group)) && !this.isPicked(group),
    );
    for (const group of added) await this.addChain(group);
    const hasNewFiles = await this.addPrintFiles();
    this.fitRows();
    if (added.length || hasNewFiles) this.startAtoms();
    this.changed();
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

  async addChain(group) {
    const { madeBy, material } = group;
    const atoms = await this.placeChain(
      group,
      ["PickParts", ...chainFor(group)],
      `${material || madeBy} parts`,
    );
    this.chains.push({
      madeBy,
      material,
      atoms,
      made: this.signature(atoms),
    });
  }

  /** Place a row of atoms under the others, from the design to a file. */
  async placeChain(pickValues, [first, ...others], partName, ioValues = {}) {
    const start = this.getOutputAtom();
    const rows = this.nodesOnTheScreen
      .filter((atom) => atom !== start)
      .map((atom) => atom.y);
    const y = rows.length ? Math.max(...rows) + 0.2 : 0.2;
    const pick = await this.placeStep(first, start, {
      ...{ x: 0.27, y, pickValues },
    });
    const rest = await this.placeSteps(others, this.atomById(pick), {
      ...{ partName, ioValues },
    });
    return [pick, ...rest];
  }

  /** Place atoms after another one, each connected to the one before it. */
  async placeSteps(types, previous, { partName, ioValues = {} }) {
    const ids = [];
    for (const atomType of types) {
      const id = await this.placeStep(atomType, previous, {
        x: previous.x + 0.18,
        y: previous.y,
        partName,
        // A pattern to cut by hand
        fileType: "PDF",
        ioValues: ioValues[atomType],
      });
      ids.push(id);
      previous = this.atomById(id);
    }
    return ids;
  }

  async placeStep(
    atomType,
    previous,
    { x, y, partName, fileType, pickValues, ioValues = [] },
  ) {
    const uniqueID = GlobalVariables.generateUniqueID();
    const value = (name, ioValue) => ({
      ...{ name, ioValue, currentEquation: ioValue },
    });
    const isPrint = previous.atomType === "PickParts";
    await this.placeAtom(
      {
        ...{ atomType, uniqueID, x, y },
        ...pickValues,
        ioValues,
        ...(FILE_TYPES.includes(atomType) && {
          partName,
          ioValues: [
            ...ioValues,
            value("Part Name", partName),
            ...(atomType === "Export" && !isPrint
              ? [value("File Type", fileType)]
              : []),
          ],
        }),
      },
      false,
    );
    this.placeConnector(
      { ap1ID: previous.uniqueID, ap2ID: uniqueID, ap2Name: "geometry" },
      true,
    );
    return uniqueID;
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

/** Whether Fabricate is open, rather than the project's design. */
export function fabricationIsOpen() {
  for (let m = GlobalVariables.currentMolecule; m; m = m.parent) {
    if (m.isFabrication) return true;
  }
  return false;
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
