import Atom from "../prototypes/atom.js";
import GlobalVariables from "../js/globalvariables.js";
import { Status } from "../prototypes/observableEntity.js";
import { unusedParts } from "../js/BOM.js";
import { EMPTY_ASSEMBLY } from "../worker/util";

/**
 * Where the Fabrication canvas starts: every part to make, as it came out in
 * the project's output. Parts that are only listed (List Even If Unused) come
 * along, but aren't shown, as they have no place in the design.
 */
export default class FinishedDesign extends Atom {
  constructor(values) {
    super(values);

    this.atomType = "FinishedDesign";
    this.name = "Finished Design";
    this.description =
      "The finished design, from the project's output. Connect Pick Parts to it to choose what to cut or print.";

    /** The atoms this one follows; it has no wires to them. */
    this.following = [];
    /** What the project's output looks like, without the parts only listed. */
    this.design = null;

    this.addAllIOs([
      { name: "geometry", valueType: "geometry", type: "output" },
    ]);
    this.setValues(values);
    this.name = "Finished Design";
  }

  /** The project this canvas belongs to. */
  get project() {
    return this.parent?.parent;
  }

  /** The project's Output atom, then the parts that are only listed. */
  demandedDependencies() {
    const output = this.project?.getOutputAtom();
    if (!output) return [];
    return [output, ...this.listedParts(output.value)];
  }

  listedParts(design) {
    return unusedParts(this.project, design).extras;
  }

  /** Hear of changes to the atoms this one uses. */
  follow() {
    const sources = this.demandedDependencies();
    this.following
      .filter((source) => !sources.includes(source))
      .forEach((source) => delete source.subscribers[this.uniqueID]);
    sources
      .filter((source) => !(this.uniqueID in source.subscribers))
      .forEach((source) =>
        source.subscribe(() => this.onUpstreamChange(), this.uniqueID, false),
      );
    this.following = sources;
    return sources;
  }

  onUpstreamChange() {
    if (this.status === Status.DISABLED) return;
    this._upstreamChecks = (this._upstreamChecks || 0) + 1;
    const [output, ...listed] = this.follow();
    if (this.pullDeferredSources()) return;

    const settling = [Status.WAITING, Status.PROCESSING, Status.DISABLED];
    if (!output || settling.includes(output.status) || !output.value) {
      this.setWaiting();
    } else if (output.status !== Status.READY) {
      this.setUpstreamError();
    } else if (listed.some((part) => settling.includes(part.status))) {
      this.setWaiting();
    } else {
      // One that failed shows its error in the design, and is left out here
      const copies = listed
        .filter((part) => part.status === Status.READY)
        .flatMap((part) => {
          const { madeBy, numberNeeded } = part.extraEntry();
          // Copies to print would lie inside each other in the file. Cut
          // Layout moves each one to a place of its own.
          const count = madeBy === "Cut" ? Math.round(numberNeeded) : 1;
          return Array(Math.max(0, count || 0)).fill(part.value);
        });
      this.design = output.value;
      this.setReady(
        copies.length
          ? { ...EMPTY_ASSEMBLY, geometry: [output.value, ...copies] }
          : output.value,
      );
    }
  }

  /** A filled dot, as on the molecules the design is made of. */
  draw() {
    super.draw();
    GlobalVariables.c.beginPath();
    GlobalVariables.c.fillStyle = "#949294";
    GlobalVariables.c.arc(
      GlobalVariables.widthToPixels(this.x),
      GlobalVariables.heightToPixels(this.y),
      GlobalVariables.widthToPixels(this.radius) / 2,
      0,
      Math.PI * 2,
    );
    GlobalVariables.c.fill();
    GlobalVariables.c.closePath();
  }

  sendToRender() {
    GlobalVariables.displayedAtom = this;
    GlobalVariables.writeToDisplay(
      this.design,
      this.getContext(),
      false,
      this.nonReplicadGeom,
    );
  }

  /** It can't be deleted: everything on the canvas starts here. */
  deleteNode() {}
}
