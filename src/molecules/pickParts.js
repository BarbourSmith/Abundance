import Atom from "../prototypes/atom.js";
import GlobalVariables from "../js/globalvariables.js";
import { Status } from "../prototypes/observableEntity.js";
import { madeByOf, sectionTitle } from "../js/BOM.js";
import { clearHighlight, highlightPart } from "../js/partHighlight.js";
import { filterAssembly, walkAssembly } from "../worker/util";

const nameOf = (entry) => entry.BOMitemName || "Part with no name";

/** How a named part is shown, to tell two with the same name apart. */
const partTitle = ({ name, material }) =>
  `${name}, ${material || "no material"}`;

/** How a group is shown: as on the parts list, but saying what is missing. */
const groupTitle = ({ madeBy, material }) =>
  material ? sectionTitle({ madeBy, material }) : `${madeBy}, no material`;

/**
 * Takes one group of the parts list, such as "Cut from 18 mm plywood", or a
 * single part by its name.
 */
export default class PickParts extends Atom {
  constructor(values) {
    super(values);

    this.atomType = "PickParts";
    this.name = "Pick Parts";
    this.description =
      "Picks the parts tagged with one material, to cut or print them together. Identical parts to print are picked once. Untick a part to leave it out, or pick one part by name. Parts are tagged with Part atoms in the design.";

    /**
     * Which parts to pick, as set on their Part atoms. A material of "" picks
     * those with none, and null means nothing is chosen yet.
     */
    this.madeBy = "Cut";
    this.material = null;
    /**
     * The names of the parts to leave out. Those left out are kept, not those
     * picked, so a part added to the design later is picked.
     * @type {string[]}
     */
    this.skipped = [];

    /** "Material" to pick a group, or "Name" to pick one part */
    this.pickBy = "Material";
    /**
     * The part picked by name. Its material is kept apart from the group's,
     * so changing back to Material brings the group back.
     * @type {{name: string, madeBy: string, material: string}|null}
     */
    this.namedPart = null;
    /**
     * How many copies of it to pick. Null is for all in the design, or to
     * print, one of each that is different.
     */
    this.howMany = null;
    /** How many different shapes the last comparison found among the copies */
    this.different = 1;

    this.addAllIOs([
      { name: "geometry", valueType: "geometry" },
      { name: "geometry", valueType: "geometry", type: "output" },
    ]);
    this.setValues(values);
    this.updateName();
  }

  get isGroupChosen() {
    return typeof this.material === "string";
  }

  get byName() {
    return this.pickBy === "Name";
  }

  /**
   * Whether to pick one of each identical part. A print file needs only one,
   * as the slicer makes the copies, while cut parts are laid out together.
   */
  get oneOfEach() {
    const from = this.byName ? this.namedPart : this;
    return from?.madeBy === "Print" && (!this.byName || this.howMany === null);
  }

  updateName() {
    this.name = this.plainName();
    if (this.byName) {
      const count = this.copies();
      if (this.howMany < count && this.howMany !== null)
        this.name += ` (${this.howMany} of ${count})`;
      return;
    }
    if (!this.skipped.length) return;
    const names = [...this.parts().keys()];
    const picked = names.filter((name) => !this.skipped.includes(name));
    if (picked.length === names.length) return;
    this.name += ` (${picked.length} of ${names.length} parts)`;
  }

  plainName() {
    const picked = this.byName
      ? this.namedPart?.name
      : this.isGroupChosen
        ? this.material || groupTitle(this)
        : null;
    return picked ? `Pick ${picked}` : "Pick Parts";
  }

  /** Whether an entry is for a part of this material, picked or left out. */
  inGroup(entry) {
    return (
      !!entry?.madeBy &&
      madeByOf(entry) === this.madeBy &&
      (entry.material ?? "") === this.material
    );
  }

  isNamedPart(entry) {
    const part = this.namedPart;
    return (
      !!part &&
      !!entry?.madeBy &&
      nameOf(entry) === part.name &&
      madeByOf(entry) === part.madeBy &&
      (entry.material ?? "") === part.material
    );
  }

  picks(entry) {
    if (this.byName) return this.isNamedPart(entry);
    return this.inGroup(entry) && !this.skipped.includes(nameOf(entry));
  }

  /** How many copies of the named part the connected shape has. */
  copies(shape = this.findIOValue("geometry")) {
    let count = 0;
    if (!shape?.geometry) return count;
    walkAssembly(shape, (node) => {
      if (node.bom?.some?.((entry) => this.isNamedPart(entry))) count++;
    });
    return count;
  }

  /** The names of this material's parts, with how many there are of each. */
  parts() {
    const parts = new Map();
    const shape = this.findIOValue("geometry");
    if (!this.isGroupChosen || !shape?.geometry) return parts;
    walkAssembly(shape, (node) => {
      if (!Array.isArray(node.bom)) return;
      node.bom
        .filter((entry) => this.inGroup(entry))
        .forEach((entry) => {
          const name = nameOf(entry);
          parts.set(name, (parts.get(name) ?? 0) + 1);
        });
    });
    return parts;
  }

  /** Every group of parts to make in the connected shape. */
  groups() {
    const groups = new Map();
    const add = ({ madeBy, material }) => {
      const group = { madeBy, material: material ?? "" };
      groups.set(groupTitle(group), group);
    };
    const shape = this.findIOValue("geometry");
    if (shape?.geometry) {
      walkAssembly(shape, (node) => {
        if (!Array.isArray(node.bom)) return;
        node.bom.filter((entry) => entry?.madeBy).forEach(add);
      });
    }
    if (this.isGroupChosen) add(this); // also when no part uses it any more
    return groups;
  }

  /** Every part to make in the connected shape, by its title. */
  namedParts() {
    const parts = new Map();
    const shape = this.findIOValue("geometry");
    if (shape?.geometry) {
      walkAssembly(shape, (node) => {
        if (!Array.isArray(node.bom)) return;
        node.bom
          .filter((entry) => entry?.madeBy)
          .forEach((entry) => {
            const part = {
              name: nameOf(entry),
              madeBy: madeByOf(entry),
              material: entry.material ?? "",
            };
            parts.set(partTitle(part), part);
          });
      });
    }
    return parts;
  }

  /** What to say when nothing is picked. */
  nothingPicked() {
    if (this.byName)
      return this.namedPart
        ? `The design has no ${partTitle(this.namedPart)} any more. Choose another part.`
        : "Choose which part to pick.";
    if (!this.isGroupChosen) return "Choose which parts to pick.";
    return this.parts().size
      ? "Every part is unticked. Tick the ones to pick."
      : `No part ${this.material ? `is tagged ${this.material}` : "without a material is tagged"} to ${this.madeBy.toLowerCase()}.`;
  }

  onUpstreamChange() {
    if (this.status === Status.DISABLED) return;
    this._upstreamChecks = (this._upstreamChecks || 0) + 1;
    if (this.pullDeferredSources()) return;
    // Drops the answer to an earlier comparison
    const run = (this._computeGeneration = (this._computeGeneration || 0) + 1);

    if (this.inputsHaveErrors()) {
      this.setUpstreamError();
    } else if (!this.inputsAreReady()) {
      this.setWaiting();
    } else {
      this.updateName();
      const shape = this.findIOValue("geometry");
      const left = this.byName ? (this.howMany ?? Infinity) : Infinity;
      const parts = [];
      this.filterParts(shape, (part) => parts.push(part));
      const show = (isKept) => {
        const picked = this.filterParts(shape, (_part, i) => isKept(i));
        if (picked) {
          this.clearAlert();
          this.setReady(picked);
        } else {
          this.setWaiting();
          this.setInfo(this.nothingPicked());
        }
      };
      if (!this.oneOfEach || parts.length < 2) {
        show((i) => i < left);
        return;
      }
      this.setProcessing();
      const names = parts.map((part) =>
        nameOf(part.bom.find((entry) => this.picks(entry))),
      );
      GlobalVariables.cad
        .findCopies(parts, names, this.getContext())
        .then((firsts) => {
          if (run !== this._computeGeneration) return;
          this.different = firsts.filter((first, i) => first === i).length;
          show((i) => firsts[i] === i);
          this.setInputChanged?.(this.status); // How Many follows from it
        })
        .catch((err) => {
          if (run !== this._computeGeneration || err?.superseded) return;
          this.alertingErrorHandler()(err);
        });
    }
  }

  /** The picked parts of a shape that `keep` returns something true for. */
  filterParts(shape, keep) {
    let index = 0;
    return filterAssembly(
      shape,
      (node) =>
        Array.isArray(node.bom) &&
        node.bom.some((entry) => this.picks(entry)) &&
        !!keep(node, index++),
    );
  }

  createInputParams(setInputChanged) {
    super.createInputParams(setInputChanged);
    const changed = (what) => {
      this.updateName();
      this.onUpstreamChange();
      setInputChanged?.(what);
    };
    return {
      [this.uniqueID + "pickBy"]: {
        type: "select",
        label: "Pick By",
        value: this.pickBy,
        options: ["Material", "Name"],
        onChange: (pickBy) => {
          if (pickBy === this.pickBy) return;
          this.pickBy = pickBy;
          changed(pickBy);
        },
      },
      ...(this.byName
        ? this.nameParams(changed)
        : this.materialParams(changed)),
    };
  }

  nameParams(changed) {
    const parts = this.namedParts();
    const none = "Choose a part";
    const current = this.namedPart ? partTitle(this.namedPart) : none;
    const params = {
      [this.uniqueID + "part"]: {
        type: "select",
        label: "Part",
        value: current,
        // Also offers one the design no longer has, so it isn't lost
        options: [...new Set([current, ...parts.keys()])],
        onChange: (title) => {
          const part = parts.get(title);
          if (!part || title === current) return;
          this.namedPart = part;
          this.howMany = null;
          this.different = 1;
          changed(title);
        },
      },
    };
    const count = this.copies();
    const toPrint = this.namedPart?.madeBy === "Print";
    // What it picks unless told otherwise
    const usual = toPrint ? Math.min(this.different, count) : count;
    const howMany = Math.min(this.howMany ?? usual, count);
    if (count) {
      params[this.uniqueID + "howMany"] = {
        type: "number",
        label: "How Many",
        title: `The design has ${count}`,
        value: howMany,
        step: 1,
        min: 1,
        max: count,
        whole: true,
        onChange: (value) => {
          const number = Math.round(Number(value));
          if (!(number >= 1)) return;
          // All of them stays all when the design gets more
          const chosen = Math.min(number, count) === usual ? null : number;
          if (chosen === this.howMany) return;
          this.howMany = chosen;
          changed(`${chosen} copies`);
        },
      };
      if (toPrint && howMany < count)
        params[this.uniqueID + "copies"] = {
          type: "note",
          value: `The design needs ${count}. Identical ones only have to be in the file once.`,
        };
    }
    return params;
  }

  materialParams(changed) {
    const groups = this.groups();
    const none = "Choose parts";
    const params = {
      [this.uniqueID + "parts"]: {
        type: "select",
        label: "Parts",
        value: this.isGroupChosen ? groupTitle(this) : none,
        options: [...(this.isGroupChosen ? [] : [none]), ...groups.keys()],
        onChange: (title) => {
          const group = groups.get(title);
          if (!group || this.inGroup(group)) return;
          this.madeBy = group.madeBy;
          this.material = group.material;
          this.skipped = [];
          changed(title);
        },
      },
    };
    this.parts().forEach((count, name) => {
      params[`${this.uniqueID}part_${name}`] = {
        type: "boolean",
        label: count > 1 ? `${name} × ${count}` : name,
        value: !this.skipped.includes(name),
        onChange: (checked) => {
          if (checked === !this.skipped.includes(name)) return;
          this.skipped = this.skipped.filter((other) => other !== name);
          if (!checked) this.skipped.push(name);
          const wasShown = this.highlighted === name;
          changed(`${name} ${checked}`);
          if (wasShown) this.highlight(name);
        },
        onHighlight: (on) => this.highlight(on ? name : null),
      };
    });
    if (
      this.madeBy === "Print" &&
      [...this.parts().values()].some((n) => n > 1)
    )
      params[this.uniqueID + "copies"] = {
        type: "note",
        value:
          "Identical parts are picked once. Print as many copies as shown here.",
      };
    return params;
  }

  /** Show one of the material's parts in the 3D view, faintly if left out. */
  highlight(name) {
    this.highlighted = name;
    if (name === null) {
      clearHighlight();
      return;
    }
    // On the Fabrication canvas, the project knows which aren't in the model
    const design = this.parent?.isFabrication
      ? this.parent.parent
      : {
          value: this.findIOValue("geometry"),
          getContext: () => this.getContext(),
        };
    highlightPart(
      design,
      (entry) => this.inGroup(entry) && nameOf(entry) === name,
      { faint: this.skipped.includes(name) },
    );
  }

  serialize(offset = { x: 0, y: 0 }) {
    return {
      ...super.serialize(offset),
      name: this.plainName(), // the count follows from the design
      madeBy: this.madeBy,
      material: this.material,
      ...(this.skipped.length && { skipped: this.skipped }),
      ...(this.byName && {
        pickBy: this.pickBy,
        namedPart: this.namedPart,
        howMany: this.howMany,
      }),
    };
  }

  draw() {
    super.draw("rect");
    const size = GlobalVariables.widthToPixels(this.radius);
    this.height = size;
    GlobalVariables.c.beginPath();
    GlobalVariables.c.fillStyle = "#484848";
    GlobalVariables.c.font = `${size}px Work Sans Bold`;
    GlobalVariables.c.fillText(
      "↑P↑",
      GlobalVariables.widthToPixels(this.x) - size * 0.8,
      GlobalVariables.heightToPixels(this.y) + size * 0.35,
    );
    GlobalVariables.c.fill();
    GlobalVariables.c.closePath();
  }
}
