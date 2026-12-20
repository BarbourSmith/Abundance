import Atom from "../prototypes/atom.js";
import GlobalVariables from "../js/globalvariables.js";
import { Status } from "../prototypes/observableEntity.js";
import { madeByOf, sectionTitle } from "../js/BOM.js";
import { filterAssembly, walkAssembly } from "../worker/util";

/** Takes one group of the parts list, such as "Cut from 18 mm plywood". */
export default class PickParts extends Atom {
  constructor(values) {
    super(values);

    this.atomType = "PickParts";
    this.name = "Pick Parts";
    this.description =
      "Picks the parts tagged with one material, to cut or print them together. Parts are tagged with Part atoms in the design.";

    /** Which parts to pick, as set on their Part atoms */
    this.madeBy = "Cut";
    this.material = "";

    this.addAllIOs([
      { name: "geometry", valueType: "geometry" },
      { name: "geometry", valueType: "geometry", type: "output" },
    ]);
    this.setValues(values);
    this.updateName();
  }

  updateName() {
    this.name = this.material ? `Pick ${this.material}` : "Pick Parts";
  }

  picks(entry) {
    return (
      !!entry?.madeBy &&
      madeByOf(entry) === this.madeBy &&
      (entry.material ?? "") === this.material
    );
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
          this.material
            ? `No part is tagged ${this.material} to ${this.madeBy.toLowerCase()}.`
            : "Choose which parts to pick.",
        );
      }
    }
  }

  createInputParams(setInputChanged) {
    super.createInputParams(setInputChanged);
    const groups = this.groups();
    const none = "Choose parts";
    return {
      [this.uniqueID + "parts"]: {
        type: "select",
        label: "Parts",
        value: this.material ? sectionTitle(this) : none,
        options: [...(this.material ? [] : [none]), ...groups.keys()],
        onChange: (title) => {
          const group = groups.get(title);
          if (!group || this.picks(group)) return;
          this.madeBy = group.madeBy;
          this.material = group.material;
          this.updateName();
          this.onUpstreamChange();
          setInputChanged?.(title);
        },
      },
    };
  }

  serialize(offset = { x: 0, y: 0 }) {
    return {
      ...super.serialize(offset),
      madeBy: this.madeBy,
      material: this.material,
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
