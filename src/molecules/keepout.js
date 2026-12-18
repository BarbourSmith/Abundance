import Atom from "../prototypes/atom";
import GlobalVariables from "../js/globalvariables.js";
import { actOnLeafsSync } from "../worker/util";
import { KEEP_OUT_COLOR, KEEP_OUT_TAG } from "../js/materials.js";

/**
 * Marks geometry as a keep out: a clearance volume that cuts other parts in
 * an Assembly but is left out of fusions, cut layouts, G-code and exports,
 * and drawn as a see-through red outline. A Color atom after it changes its
 * colour but doesn't make it a part again.
 *
 * Projects from before this atom marked keep outs with the Color atom's
 * "Keep Out" colour, which still works the same way.
 */
export default class KeepOut extends Atom {
  /**
   * @param {object} values Values assigned to the atom, as for any atom
   */
  constructor(values) {
    super(values);

    /**
     * This atom's name
     * @type {string}
     */
    this.name = "Keep Out";
    /**
     * This atom's type
     * @type {string}
     */
    this.atomType = "KeepOut";
    /**
     * A description of this atom
     * @type {string}
     */
    this.description =
      "Marks the shape as a keep out: clearance that cuts other parts in an Assembly but is left out of fusions, cut layouts, G-code and exports.";

    this.addAllIOs([
      { name: "geometry", valueType: "geometry", type: "input" },
      { name: "geometry", valueType: "geometry", type: "output" },
    ]);

    this.setValues(values);
  }

  /**
   * Draw the atom: a red circle with a white bar, like a no-entry sign.
   */
  draw() {
    super.draw();

    const x = GlobalVariables.widthToPixels(this.x);
    const y = GlobalVariables.heightToPixels(this.y);
    const r = GlobalVariables.widthToPixels(this.radius / 1.5);
    const c = GlobalVariables.c;
    c.beginPath();
    c.fillStyle = KEEP_OUT_COLOR;
    c.arc(x, y, r, 0, Math.PI * 2, false);
    c.fill();
    c.closePath();
    c.fillStyle = "#ffffff";
    c.fillRect(x - r * 0.6, y - r * 0.15, r * 1.2, r * 0.3);
  }

  /**
   * Tag every part as a keep out. The colour is set too, for anything that
   * still looks for keep outs by colour.
   */
  compute(inputs) {
    return Promise.resolve(
      actOnLeafsSync(inputs.geometry, (leaf) => ({
        // A new list: the leaf is the upstream atom's own value
        ...leaf,
        color: KEEP_OUT_COLOR,
        tags: [...new Set([...(leaf.tags || []), KEEP_OUT_TAG])],
      })),
    );
  }
}
