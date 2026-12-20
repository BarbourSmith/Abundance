import Atom from "../prototypes/atom.js";
import GlobalVariables from "../js/globalvariables.js";
import { Status } from "../prototypes/observableEntity.js";
import { madeByOf, sectionTitle } from "../js/BOM.js";
import { filterAssembly, walkAssembly } from "../worker/util";

const nameOf = (entry) => entry.BOMitemName || "Part with no name";

/** Takes one group of the parts list, such as "Cut from 18 mm plywood". */
export default class PickParts extends Atom {
  constructor(values) {
    super(values);

    this.atomType = "PickParts";
    this.name = "Pick Parts";
    this.description =
      "Picks the parts tagged with one material, to cut or print them together. Untick a part to leave it out. Parts are tagged with Part atoms in the design.";

    /** Which parts to pick, as set on their Part atoms */
    this.madeBy = "Cut";
    this.material = "";
    /**
     * The names of the parts to leave out. Those left out are kept, not those
     * picked, so a part added to the design later is picked.
     * @type {string[]}
     */
    this.skipped = [];

    this.addAllIOs([
      { name: "geometry", valueType: "geometry" },
      { name: "geometry", valueType: "geometry", type: "output" },
    ]);
    this.setValues(values);
    this.updateName();
  }

  updateName() {
    this.name = this.plainName();
    if (!this.skipped.length) return;
    const names = [...this.parts().keys()];
    const picked = names.filter((name) => !this.skipped.includes(name));
    if (picked.length === names.length) return;
    this.name += ` (${picked.length} of ${names.length} parts)`;
  }

  plainName() {
    return this.material ? `Pick ${this.material}` : "Pick Parts";
  }

  /** Whether an entry is for a part of this material, picked or left out. */
  inGroup(entry) {
    return (
      !!entry?.madeBy &&
      madeByOf(entry) === this.madeBy &&
      (entry.material ?? "") === this.material
    );
  }

  picks(entry) {
    return this.inGroup(entry) && !this.skipped.includes(nameOf(entry));
  }

  /** The names of this material's parts, with how many there are of each. */
  parts() {
    const parts = new Map();
    const shape = this.findIOValue("geometry");
    if (!this.material || !shape?.geometry) return parts;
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
    const add = ({ madeBy, material = "" }) =>
      groups.set(sectionTitle({ madeBy, material }), { madeBy, material });
    const shape = this.findIOValue("geometry");
    if (shape?.geometry) {
      walkAssembly(shape, (node) => {
        if (!Array.isArray(node.bom)) return;
        node.bom.filter((entry) => entry?.madeBy).forEach(add);
      });
    }
    if (this.material) add(this); // also when no part uses it any more
    return groups;
  }

  onUpstreamChange() {
    if (this.status === Status.DISABLED) return;
    this._upstreamChecks = (this._upstreamChecks || 0) + 1;
    if (this.pullDeferredSources()) return;

    if (this.inputsHaveErrors()) {
      this.setUpstreamError();
    } else if (!this.inputsAreReady()) {
      this.setWaiting();
    } else {
      this.updateName();
      const picked = filterAssembly(
        this.findIOValue("geometry"),
        (node) =>
          Array.isArray(node.bom) &&
          node.bom.some((entry) => this.picks(entry)),
      );
      if (picked) {
        this.clearAlert();
        this.setReady(picked);
      } else {
        this.setWaiting();
        this.setInfo(
          !this.material
            ? "Choose which parts to pick."
            : this.parts().size
              ? "Every part is unticked. Tick the ones to pick."
              : `No part is tagged ${this.material} to ${this.madeBy.toLowerCase()}.`,
        );
      }
    }
  }

  createInputParams(setInputChanged) {
    super.createInputParams(setInputChanged);
    const groups = this.groups();
    const none = "Choose parts";
    const params = {
      [this.uniqueID + "parts"]: {
        type: "select",
        label: "Parts",
        value: this.material ? sectionTitle(this) : none,
        options: [...(this.material ? [] : [none]), ...groups.keys()],
        onChange: (title) => {
          const group = groups.get(title);
          if (!group || this.inGroup(group)) return;
          this.madeBy = group.madeBy;
          this.material = group.material;
          this.skipped = [];
          this.updateName();
          this.onUpstreamChange();
          setInputChanged?.(title);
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
          this.updateName();
          this.onUpstreamChange();
          setInputChanged?.(`${name} ${checked}`);
        },
      };
    });
    return params;
  }

  serialize(offset = { x: 0, y: 0 }) {
    return {
      ...super.serialize(offset),
      name: this.plainName(), // the count follows from the design
      madeBy: this.madeBy,
      material: this.material,
      ...(this.skipped.length && { skipped: this.skipped }),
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
