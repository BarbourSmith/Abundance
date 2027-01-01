import Atom from "../prototypes/atom.js";
import GlobalVariables from "../js/globalvariables.js";
import {
  computedWithoutMissingShapes,
  missingShapeId,
  rebuildMissingShape,
} from "../js/missingShapes.js";
//import GlobalVariables from '../js/globalvariables.js'
import { proxy } from "comlink";
import { Status } from "../prototypes/observableEntity.js";
import * as THREE from "three";
import { sheetCenter } from "../worker/cutLayoutSheets";

/**
 * The names of a shape's parts in order, by their Part tags, as one string.
 * Null when none has a tag.
 */
function partsIn(shape) {
  let tagged = false;
  const namesIn = (node, inherited) => {
    const tags = node?.bom?.map((entry) => entry.BOMitemName) ?? [];
    if (tags.length) tagged = true;
    const name = tags.length ? tags : inherited;
    return Array.isArray(node?.geometry)
      ? node.geometry.flatMap((child) => namesIn(child, name))
      : [name];
  };
  const names = namesIn(shape, []);
  return tagged ? JSON.stringify(names) : null;
}

/**
 * Whether parts take up the same room on a sheet, so a layout made for some is
 * good for the others.
 * @param {number[][]} a - From the worker's partFootprints
 * @param {number[][]} b
 * @param {number} slack - How far a side may be off
 */
function sameFootprints(a, b, slack) {
  return (
    a.length === b.length &&
    a.every(
      ([width, height, area], i) =>
        Math.abs(width - b[i][0]) <= slack &&
        Math.abs(height - b[i][1]) <= slack &&
        Math.abs(area - b[i][2]) <= 0.001 * width * height,
    )
  );
}

/**
 * What the panel of a file shows while the file waits for this layout: a
 * button that computes it, or one that stops it. Empty once it's laid out.
 */
export function computeParams(layout, setInputChanged, start = "") {
  layout.setInputChanged = setInputChanged;
  const key = `${layout.uniqueID}-compute`;
  if (layout.computing) {
    return {
      [key]: {
        type: "button",
        label: "Halt Layout",
        title: "Stop, and use the best layout so far",
        onClick: () => layout.haltAndDisplay(setInputChanged),
      },
    };
  }
  if (!layout.needsLayout()) return {};
  return {
    [`${key}-note`]: {
      type: "note",
      value: `${start}Arrange the parts on sheets to get the cut files. This can take a couple of minutes.`,
    },
    [key]: {
      type: "button",
      label: "Compute Layout",
      onClick: () => layout.computeValueButton(setInputChanged),
    },
  };
}

/**
 * Rearrange all input geometries to fit on a sheet of material. Parts are packed
 * as densely as possible while still respecting part padding. In general, all parts
 * will be arranged to be as thin as possible, however there are some exceptions in
 * order to fit into a sheet of stock with some uniform thickness.
 *
 * Params:
 * - geometry: The geometry or assembly to be arranged
 * - width: The width of the sheet
 * - height: The height of the sheet
 * - partPadding: The padding between parts
 */
export default class CutLayout extends Atom {
  /**
   * The constructor function.
   * @param {object} values An array of values passed in which will be assigned to the class as this.x
   */
  constructor(values) {
    super(values);

    /**
     * This atom's type
     * @type {string}
     */
    this.atomType = "Cut Layout";
    /**
     * This atom's type
     * @type {string}
     */
    this.type = "cutLayout";
    /**
     * This atom's name
     * @type {string}
     */
    this.name = "Cut Layout";
    /**
     * A description of this atom
     * @type {string}
     */
    this.description =
      "Lays out every part in the input flat on sheets for cutting. Press Compute Layout to nest them; feed it from Cut Orient so parts lie flat, and filter with Extract Tag to lay out only the parts to cut.";
    /**
     * The array of placements returned by the layout function
     * @type {array}
     */
    this.placements = [];
    this.placementsFor = "";
    /** The parts the placements are for, as listed by partsIn */
    this.placedParts = undefined;
    /** The footprints of those parts, once measured */
    this.placedSizes = undefined;
    /** Layouts set aside while their parts are away or another size */
    this.pastLayouts = [];
    // 2: placements are relative to each part's bounding-box centre.
    this.placementsVersion = undefined;

    this.progress = 0.0;

    this.computing = false;

    this.cancelationHandle = undefined;

    /**
     * Counts displayLayout requests so a slow display of an older layout
     * can't overwrite a newer one.
     * @type {number}
     */
    this.displayRequest = 0;

    this.addAllIOs([
      { name: "geometry", valueType: "geometry", type: "input" },
      {
        name: "Sheet Width",
        valueType: "number",
        defaultValue:
          GlobalVariables.topLevelMolecule.unitsKey == "MM" ? 2438 : 96,
      },
      {
        name: "Sheet Height",
        valueType: "number",
        defaultValue:
          GlobalVariables.topLevelMolecule.unitsKey == "MM" ? 1219 : 48,
      },
      {
        name: "Part Padding",
        valueType: "number",
        defaultValue:
          GlobalVariables.topLevelMolecule.unitsKey == "MM" ? 10 : 0.4,
      },
      {
        name: "Orientations",
        valueType: "number",
        defaultValue: 12,
      },
      {
        name: "Search Time (minutes)",
        valueType: "number",
        defaultValue: 2,
      },
      { name: "geometry", valueType: "geometry", type: "output" },
    ]);

    this.setValues(values);
    if (this.placementsVersion !== 2 && this.placements?.length > 0) {
      this.placements = [];
      this.placementsFor = "";
      window.dispatchEvent(
        new CustomEvent("user-notification", {
          detail: {
            message:
              "Cut Layout placements were saved in an older format and have been reset. Press Compute Layout to lay the parts out again.",
            type: "warning",
          },
        }),
      );
    }
    this.placementsVersion = 2;
  }

  /**
   * Draw the cutlayout icon
   */
  draw() {
    super.draw(); //Super call to draw the rest

    const xInPixels = GlobalVariables.widthToPixels(this.x);
    const yInPixels = GlobalVariables.heightToPixels(this.y);
    const radiusInPixels = GlobalVariables.widthToPixels(this.radius);

    GlobalVariables.c.beginPath();
    GlobalVariables.c.fillStyle = "#949294";
    GlobalVariables.c.moveTo(
      xInPixels - radiusInPixels / 2,
      yInPixels + radiusInPixels / 2,
    );
    GlobalVariables.c.lineTo(
      xInPixels + radiusInPixels / 2,
      yInPixels + radiusInPixels / 2,
    );
    GlobalVariables.c.lineTo(xInPixels + radiusInPixels / 2, yInPixels);
    GlobalVariables.c.lineTo(xInPixels - radiusInPixels / 2, yInPixels);
    GlobalVariables.c.lineTo(
      xInPixels - radiusInPixels / 2,
      yInPixels + radiusInPixels / 2,
    );
    //GlobalVariables.c.fill()
    GlobalVariables.c.setLineDash([3, 3]);
    GlobalVariables.c.stroke();
    GlobalVariables.c.closePath();
    GlobalVariables.c.beginPath();
    GlobalVariables.c.lineTo(
      xInPixels + radiusInPixels / 4,
      yInPixels - radiusInPixels / 1.7,
    );
    GlobalVariables.c.lineTo(
      xInPixels - radiusInPixels / 4,
      yInPixels - radiusInPixels / 2,
    );
    GlobalVariables.c.lineTo(xInPixels - radiusInPixels / 4, yInPixels);
    GlobalVariables.c.lineTo(xInPixels + radiusInPixels / 2, yInPixels);
    GlobalVariables.c.lineTo(
      xInPixels + radiusInPixels / 4,
      yInPixels - radiusInPixels / 1.7,
    );

    //GlobalVariables.c.fill()
    GlobalVariables.c.lineWidth = 1;
    GlobalVariables.c.lineJoin = "round";
    GlobalVariables.c.stroke();
    GlobalVariables.c.setLineDash([]);
    GlobalVariables.c.closePath();

    //draw progress circle in the middle
    if (this.progress < 1.0) {
      GlobalVariables.c.beginPath();
      GlobalVariables.c.fillStyle = this.centerColor;
      GlobalVariables.c.moveTo(
        GlobalVariables.widthToPixels(this.x),
        GlobalVariables.heightToPixels(this.y),
      );
      GlobalVariables.c.arc(
        GlobalVariables.widthToPixels(this.x),
        GlobalVariables.heightToPixels(this.y),
        GlobalVariables.widthToPixels(this.radius) / 1.5,
        0,
        this.progress * Math.PI * 2,
        false,
      );
      GlobalVariables.c.closePath();
      GlobalVariables.c.fill();
    }
  }

  deleteNode(backgroundClickAfter = true, deletePath = true, silent = false) {
    // Ensure any running layout computation is terminated to free up workers
    if (this.cancelationHandle) {
      this.cancelationHandle();
      this.cancelationHandle = undefined;
    }

    // Dispose of Three.js geometries and materials to free GPU memory
    if (this.nonReplicadGeom) {
      if (this.nonReplicadGeom["geometry"]) {
        this.nonReplicadGeom["geometry"].forEach((geom) => {
          if (geom && geom.dispose) {
            geom.dispose();
          }
        });
        this.nonReplicadGeom["geometry"] = null;
      }
      if (this.nonReplicadGeom["material"]) {
        if (this.nonReplicadGeom["material"].dispose) {
          this.nonReplicadGeom["material"].dispose();
        }
        this.nonReplicadGeom["material"] = null;
      }
    }

    // Clear large data structures
    this.placements = [];
    this.placementsFor = null;

    // Reset computing flag to free up UI resources
    this.computing = false;
    this.progress = 0;

    return super.deleteNode(backgroundClickAfter, deletePath, silent);
  }

  /**
   * Take new placements and show them. `layoutWarning` is what nesting had to
   * say about them, such as a part it could not place.
   * @returns {Promise} Resolves once the layout is displayed.
   */
  handleNewPlacements(
    placements,
    forGeom,
    isFinalPlacement = false,
    layoutWarning = "",
  ) {
    if (forGeom !== this.placementsFor) {
      // Another layout, rather than a part moved by hand in this one
      this.placedSizes = undefined;
      this.sizing = forGeom
        ? this.measureFootprints(forGeom).then((sizes) => {
            if (this.placementsFor === forGeom) this.placedSizes = sizes;
          })
        : undefined;
    }
    this.placements = placements;
    this.placementsFor = forGeom;
    this.placedParts = partsIn(forGeom) ?? this.placedParts;
    const displayed = this.displayLayout(isFinalPlacement, layoutWarning);
    if (this.setInputChanged) {
      this.setInputChanged(this.placements);
    }
    return displayed;
  }

  /**
   * Placements go by a part's place in the list. When there are other parts
   * than the layout was made for, they would put parts in each other's places,
   * so set that layout aside until its parts are back. Parts without a Part tag
   * have no name to know them by, so only their sizes are checked, along with
   * everyone else's, in displayLayout.
   * @returns {boolean} Whether a layout was set aside, with none to replace it
   */
  matchPlacementsToParts() {
    const parts = this.inputsAreReady()
      ? partsIn(this.findIOValue("geometry"))
      : null;
    const hadLayout = this.getPlacements()?.length > 0;
    if (parts && parts !== this.placedParts) {
      if (this.placedParts) this.setLayoutAside();
      this.placedParts = parts;
    }
    if (this.placements?.length) return false;
    // displayLayout checks that the parts are still the size it was made for
    this.restoreLayout((past) => past.parts === this.placedParts);
    return hadLayout && !this.placements?.length;
  }

  setLayoutAside() {
    if (this.placements?.length) {
      this.pastLayouts.push({
        parts: this.placedParts,
        sizes: this.placedSizes,
        placements: this.placements,
      });
    }
    this.clearLayout();
  }

  clearLayout() {
    this.placements = [];
    this.placementsFor = "";
    this.placedSizes = undefined;
    this.sizing = undefined;
  }

  /** Go back to the last layout set aside that `isRight`, if there is one. */
  restoreLayout(isRight) {
    const at = this.pastLayouts.findLastIndex(isRight);
    if (at < 0) return false;
    const [past] = this.pastLayouts.splice(at, 1);
    this.placements = past.placements;
    this.placementsFor = "";
    this.placedSizes = past.sizes;
    this.sizing = undefined;
    return true;
  }

  /** Null when they can't be measured. */
  async measureFootprints(geometry) {
    try {
      return await GlobalVariables.cad.partFootprints(
        geometry,
        this.getContext(),
      );
    } catch (err) {
      console.warn("Couldn't measure the parts for Cut Layout:", err);
      return null;
    }
  }

  /**
   * Positions made for parts of another size could leave these overlapping or
   * off the sheet, so set that layout aside and look for one made for them.
   * @param {number[][]|null} sizes - The parts' footprints now
   * @returns {boolean} Whether the layout was changed or set aside
   */
  matchPlacementsToSizes(sizes) {
    if (!sizes) return false;
    if (!this.placedSizes) {
      this.placedSizes = sizes; // a layout saved before sizes were kept
      return false;
    }
    const slack =
      GlobalVariables.topLevelMolecule?.unitsKey === "MM" ? 0.1 : 0.004;
    const fits = (other) => other && sameFootprints(other, sizes, slack);
    if (fits(this.placedSizes)) return false;
    this.setLayoutAside();
    this.restoreLayout(
      (past) => past.parts === this.placedParts && fits(past.sizes),
    );
    return true;
  }

  /** Whether the only thing missing is a press of Compute Layout. */
  needsLayout() {
    return (
      !this.computing &&
      this.status === Status.WAITING &&
      this.inputsAreReady() &&
      !this.getPlacements()?.length
    );
  }

  waitForNewLayout() {
    this.setWaiting();
    this.setInfo(
      "The parts have changed. Press Compute Layout to arrange them again.",
    );
    this.setInputChanged?.(`new layout needed ${Date.now()}`);
  }

  /**
   * Read placements in backward compatible way. Updates this.placements to the
   * current format if necessary. Returns well-formatted placements.
   */
  getPlacements() {
    if (
      this.placements != undefined &&
      this.placements.length > 0 &&
      !Array.isArray(this.placements[0])
    ) {
      this.placements = [this.placements];
    }
    // Placements are keyed by the index of the part within the assembly. Projects
    // saved while ids were geometry strings can never be matched back to a part,
    // so drop them rather than silently leaving every part where it is.
    if (
      this.placements?.some((sheet) =>
        sheet.some((placement) => typeof placement.id !== "number"),
      )
    ) {
      this.placements = [];
      this.placementsFor = "";
    }
    return this.placements;
  }

  /**
   * Add an empty sheet after the last one, for parts to be moved onto by hand.
   * Does nothing until there is a layout to add to.
   * @returns {boolean} Whether a sheet was added.
   */
  addSheet() {
    const placements = this.getPlacements();
    if (!placements || placements.length === 0) {
      return false;
    }
    placements.push([]);
    return true;
  }

  /**
   * Remove every sheet with no parts on it, keeping at least one sheet. Later
   * sheets move down to fill the gap, keeping their parts' positions.
   * @returns {number} How many sheets were removed.
   */
  removeEmptySheets() {
    const placements = this.getPlacements();
    if (!placements || placements.length === 0) {
      return 0;
    }
    let kept = placements.filter((sheet) => sheet.length > 0);
    if (kept.length === 0) {
      kept = [placements[0]];
    }
    const removed = placements.length - kept.length;
    this.placements = kept;
    return removed;
  }

  /**
   * Move one part to another sheet, keeping its position and rotation relative
   * to the sheet.
   * @param {number} partId The part's id in the placements.
   * @param {number} toSheet The sheet to move it to, counting from 0.
   * @returns {boolean} Whether the part moved.
   */
  movePartToSheet(partId, toSheet) {
    const placements = this.getPlacements();
    if (
      !Number.isInteger(toSheet) ||
      toSheet < 0 ||
      toSheet >= placements.length
    ) {
      return false;
    }
    const fromSheet = placements.findIndex((sheet) =>
      sheet.some((placement) => placement.id === partId),
    );
    if (fromSheet === -1 || fromSheet === toSheet) {
      return false;
    }
    const at = placements[fromSheet].findIndex(
      (placement) => placement.id === partId,
    );
    const [placement] = placements[fromSheet].splice(at, 1);
    placements[toSheet].push(placement);
    return true;
  }

  /**
   * Get the layout configuration from the current inputs
   * @returns {object} Layout configuration object
   */
  getLayoutConfig() {
    return {
      width: this.findIOValue("Sheet Width"),
      height: this.findIOValue("Sheet Height"),
      partPadding: this.findIOValue("Part Padding"),
      units:
        GlobalVariables.topLevelMolecule.units[
          GlobalVariables.topLevelMolecule.unitsKey
        ],
      rotations: this.findIOValue("Orientations"),
      searchMinutes: this.findIOValue("Search Time (minutes)"),
    };
  }
  /** Creates three.js shape to display the size of the cutlayout sheet and set it to nonReplicadGeom */
  displaySheet(sheetCount) {
    var sheetWidth = this.findIOValue("Sheet Width");
    var sheetHeight = this.findIOValue("Sheet Height");

    // Dispose of old geometries and materials before creating new ones
    if (this.nonReplicadGeom["geometry"]) {
      this.nonReplicadGeom["geometry"].forEach((geom) => {
        if (geom && geom.dispose) {
          geom.dispose();
        }
      });
    }
    if (this.nonReplicadGeom["material"]) {
      if (this.nonReplicadGeom["material"].dispose) {
        this.nonReplicadGeom["material"].dispose();
      }
    }

    const geometryArray = [];
    for (let i = 0; i < sheetCount; i++) {
      // Drawn where the worker puts each sheet's parts (sheetCenter).
      const yOffset = sheetCenter(i, sheetHeight)[1];
      const sheetShape = new THREE.Shape()
        .moveTo(-sheetWidth / 2, -sheetHeight / 2 + yOffset)
        .lineTo(-sheetWidth / 2, sheetHeight / 2 + yOffset)
        .lineTo(sheetWidth / 2, sheetHeight / 2 + yOffset)
        .lineTo(sheetWidth / 2, -sheetHeight / 2 + yOffset)
        .lineTo(-sheetWidth / 2, -sheetHeight / 2 + yOffset)
        .closePath();
      const shapeGeometry = new THREE.ShapeGeometry(sheetShape);
      shapeGeometry.name = "sheet " + (i + 1);
      geometryArray.push(shapeGeometry);
    }
    this.nonReplicadGeom["geometry"] = geometryArray;
    this.nonReplicadGeom["material"] = new THREE.MeshBasicMaterial({
      color: "lightgray",
      side: THREE.DoubleSide,
    });
  }

  /**
   * Show the parts where the placements put them. A final layout that has
   * parts overlapping, off their sheet or without a place carries a warning
   * saying so, after any `layoutWarning` from nesting.
   */
  displayLayout(isFinalPlacement = false, layoutWarning = "") {
    if (this.matchPlacementsToParts()) {
      this.waitForNewLayout();
      return Promise.resolve();
    }
    const placements = this.getPlacements();

    if (this.inputsAreReady()) {
      var inputGeom = this.findIOValue("geometry");
      const priorStatus = this.status;
      this.setProcessing();
      // While nesting runs, each new best layout is displayed as it arrives.
      // Displays can finish out of order, so only the latest request may
      // update the value; an older layout must not replace a newer one.
      const request = ++this.displayRequest;
      const sizes = isFinalPlacement
        ? Promise.all([this.measureFootprints(inputGeom), this.sizing]).then(
            ([now]) => now,
          )
        : null;
      let problems = "";
      const display = GlobalVariables.cad.displayLayout(
        inputGeom,
        placements,
        // Layouts shown while nesting is still running are not checked:
        // each is replaced by the next one.
        isFinalPlacement
          ? proxy((message) => {
              problems = message;
            })
          : null,
        this.getLayoutConfig(),
        this.getContext(),
      );
      return Promise.all([display, sizes]).then(([result, partSizes]) => {
        if (request !== this.displayRequest) {
          return;
        }
        this.displaySheet(placements.length);
        // Only update our status if this is the final placement
        if (isFinalPlacement) {
          if (this.findIOValue("geometry") !== inputGeom) {
            // The parts changed meanwhile, which was ignored until now
            this.setWaiting();
            this.onUpstreamChange();
            return;
          }
          if (this.matchPlacementsToSizes(partSizes)) {
            if (this.placements.length) return this.displayLayout(true);
            this.waitForNewLayout();
            return;
          }
          computedWithoutMissingShapes(this);
          // setReady stores the value and re-renders a selected atom.
          this.setReady(result);
          // Becoming ready clears the atom's alert, so the warning goes on
          // afterwards and stays until the layout changes.
          const warning = [layoutWarning, problems].filter(Boolean).join(" ");
          if (warning) {
            this.setWarning(warning);
          }
          if (this.setInputChanged) {
            this.setInputChanged(this.status);
          }
        } else {
          this.setStatus(priorStatus);
          // Set the value before rendering, or the view shows the
          // previous layout and only catches up when the atom is clicked.
          this.value = result;
          if (this.selected && this.ownsDisplay()) {
            this.sendToRender();
          }
        }
      });
    } else {
      return Promise.resolve();
    }
  }

  onUpstreamChange() {
    // No-op if this atom is disabled
    if (this.status === Status.DISABLED) {
      return;
    }
    this._upstreamChecks = (this._upstreamChecks || 0) + 1;
    if (this.pullDeferredSources()) {
      return;
    }
    // No-op if we're currently processing a layout.
    if (this.status === Status.PROCESSING) {
      return;
    }

    // Check for errors in inputs first
    if (this.inputsHaveErrors()) {
      this.setUpstreamError();
      return;
    }

    // Until the new parts arrive, the old layout isn't one to cut
    if (!this.inputsAreReady()) {
      this.setWaiting();
      return;
    }

    // If the upstream geometry has changed, we need to reset our status as stale
    // However, computation must be manually triggered via the "compute layout" button
    // so there's not much else to do here.

    if (this.matchPlacementsToParts()) {
      this.waitForNewLayout();
      return;
    }

    // If we have saved placements, try to display them with the current geometry.
    // If the geometry structure has changed, displayLayout will fail and we'll warn the user and reset placements.
    if (this.getPlacements()?.length > 0) {
      this.displayLayout(true).catch((err) => {
        if (missingShapeId(err)) {
          // A part left the geometry cache: the geometry didn't change, so
          // the placements stay. Out of PROCESSING first, or the news that
          // the atoms making it again are done wouldn't reach this atom.
          this.setError(err);
          rebuildMissingShape(this, err);
          return;
        }
        console.warn(
          "Failed to display saved placements with new geometry. Clearing placements.",
        );
        const event = new CustomEvent("user-notification", {
          detail: {
            message:
              "Your geometry has changed since you last computed cutLayout. CutLayout is resetting to default placements.",
            type: "warning",
          },
        });
        window.dispatchEvent(event);
        // If displayLayout fails we have an inconsistent state between the current geom and whatever
        // saved placements are here. Clear the placements and create default ones instead.
        this.placements = [];
        this.placementsFor = "";
        this.createDefaultPlacements();
      });
    } else {
      // No saved placements, set to waiting and wait for user to compute layout with the new geometry.
      if (this.pastLayouts.length) {
        this.waitForNewLayout();
        return;
      }
      this.setStatus(Status.WAITING);
      console.log("No saved placements, waiting for user to compute layout.");
    }
  }

  /**
   * Create default placements for all parts at (0,0) with 0° rotation
   */
  createDefaultPlacements() {
    // Don't start if already processing
    if (this.getState().status === Status.PROCESSING) {
      console.warn(
        "CutLayout is already processing, skipping createDefaultPlacements",
      );
      return;
    }

    // Cancel any in-progress layout computation
    if (this.cancelationHandle) {
      this.cancelationHandle();
      this.cancelationHandle = undefined;
    }

    if (!this.inputsAreReady()) {
      this.setWaiting();
      return;
    }

    var inputGeom = this.findIOValue("geometry");

    if (!inputGeom) {
      this.setWaiting();
      return;
    }

    this.setProcessing();

    GlobalVariables.cad
      .createAndDisplayDefaultLayout(
        inputGeom,
        proxy((message) => {
          this.setWarning(message);
        }),
        this.getLayoutConfig(),
        this.getContext(),
      )
      .then(([, placements]) =>
        // Displays the placements and becomes ready with them.
        this.handleNewPlacements(placements, inputGeom, true),
      )
      .catch((err) => {
        this.alertingErrorHandler()(err);
        this.selected = false; // Deselect self so that the atom renders in red with the warning attached.
      })
      .finally(() => {
        this.cancelationHandle = undefined;
        this.progress = 1.0;
        // Clear the worker cache to free up memory
        if (GlobalVariables.cad.clearRotateCache) {
          GlobalVariables.cad.clearRotateCache();
        }
      });
  }

  /**
   * Pass the input geometry to a worker function to compute the translation.
   */
  computeValueButton(setInputChanged) {
    //this.setInputsChanged = setInputsChanged;

    // Don't allow compute if we're already processing (including createDefaultPlacements)
    if (this.getState().status === Status.PROCESSING) {
      console.warn("CutLayout is already processing, ignoring compute request");
      return;
    }

    // Only checks AP inputs, not the placement values themselves. Check before
    // flipping `computing`, otherwise an atom whose inputs aren't ready yet is
    // left showing "Halt Layout" forever with nothing actually running.
    if (!this.inputsAreReady()) {
      console.warn("CutLayout inputs are not ready, ignoring compute request");
      return;
    }

    this.computing = true;
    setInputChanged(this.progress);
    if (this.cancelationHandle) {
      // There's an in-progress nesting worker. Cancel it and start another nesting
      // computation with the new inputs.
      this.cancelationHandle();
      this.cancelationHandle = undefined;
      // Give the worker a moment to terminate before starting a new one
      // This prevents accumulation of background workers
      setTimeout(() => this.startLayout(setInputChanged), 100);
      return;
    }
    this.startLayout(setInputChanged);
  }

  /**
   * Helper method to start the layout computation
   */
  startLayout(setInputChanged) {
    this.setProcessing();
    var inputGeom = this.findIOValue("geometry");

    if (!inputGeom) {
      this.setError('"geometry" input is missing');
      return;
    }

    // What nesting has to say about its result, such as a part it could not
    // place. Kept to go back on the atom once the layout is displayed.
    let layoutWarning = "";
    GlobalVariables.cad
      .layout(
        inputGeom,
        proxy((progress, cancelationHandle) => {
          if (this.getState().status == Status.PROCESSING) {
            this.progress = progress;
            this.cancelationHandle = cancelationHandle;
          }
        }),
        proxy((message) => {
          layoutWarning = message;
          this.setWarning(message);
        }),
        proxy((placements) => {
          this.handleNewPlacements(placements, inputGeom);
        }),
        this.getLayoutConfig(),
        this.getContext(),
        this.getPlacements(),
      )
      .then((layoutAndPositions) => {
        const [layout, positions] = layoutAndPositions;
        return this.handleNewPlacements(
          positions,
          inputGeom,
          true,
          layoutWarning,
        );
      })
      .catch((err) => {
        this.alertingErrorHandler()(err);
        this.selected = false; // Deselect self so that the atom renders in red with the warning attached.
      })
      .finally(() => {
        this.cancelationHandle = undefined;
        this.computing = false;
        // Clear the worker cache to free up memory
        if (GlobalVariables.cad.clearRotateCache) {
          GlobalVariables.cad.clearRotateCache();
        }
        setInputChanged(this.progress);
        this.progress = 1.0;
      });
  }

  haltAndDisplay(setInputChanged) {
    if (this.cancelationHandle) {
      this.cancelationHandle();
      this.cancelationHandle = undefined;
    }
    this.progress = 1.0;
    this.computing = false;
    this.setWaiting();
    if (this.placements != undefined) {
      this.displayLayout(true);
    }
    setInputChanged(this.progress);
  }

  createInputParams(setInputChanged) {
    const placements = this.getPlacements();

    let inputParams = super.createInputParams(setInputChanged);

    // If computing, disable all input params
    if (this.computing) {
      for (const key in inputParams) {
        if (Object.prototype.hasOwnProperty.call(inputParams, key)) {
          inputParams[key].disabled = true;
        }
      }
    }

    if (!this.computing) {
      inputParams["Compute Layout"] = {
        type: "button",
        label: "Compute Layout",
        title:
          "Compute the ideal layout based on the current geometry and layout configuration",
        onClick: () => {
          this.computeValueButton(setInputChanged);
        },
      };
    } else {
      inputParams["Halt Layout"] = {
        type: "button",
        label: "Halt Layout",
        title: "Halt the current layout computation",
        onClick: () => {
          this.haltAndDisplay(setInputChanged);
        },
      };
    }

    inputParams["Reset Layout"] = {
      type: "button",
      label: "Reset Layout",
      disabled: this.computing,
      title:
        "Reset all part placements to a default position to manually arrange them",
      onClick: () => {
        this.placements = [];
        this.placementsFor = "";
        this.createDefaultPlacements();
        setInputChanged();
      },
    };

    // Show a change to the sheets and rebuild the panel to match.
    const applySheetChange = () => {
      this.handleNewPlacements(this.getPlacements(), this.placementsFor, true);
      setInputChanged();
    };

    if (placements.length > 0) {
      inputParams["Add Sheet"] = {
        type: "button",
        label: "Add Sheet",
        disabled: this.computing,
        title:
          "Add an empty sheet to move parts onto. Compute Layout replaces it with its own sheets.",
        onClick: () => {
          if (this.addSheet()) {
            applySheetChange();
          }
        },
      };
      if (
        placements.length > 1 &&
        placements.some((sheet) => sheet.length === 0)
      ) {
        inputParams["Remove Empty Sheets"] = {
          type: "button",
          label: "Remove Empty Sheets",
          disabled: this.computing,
          title:
            "Remove the sheets with no parts on them. Later sheets move down to fill the gap.",
          onClick: () => {
            if (this.removeEmptySheets() > 0) {
              applySheetChange();
            }
          },
        };
      }
    }

    const sheetOptions = placements.map((_, i) => String(i + 1));

    let prepareLabel = (sheet, index, totalsheets) => {
      if (totalsheets > 1) {
        // Counting from 1, like the Gcode atom's per-sheet files.
        return "sheet " + (sheet + 1) + " p" + index;
      } else {
        return " " + index;
      }
    };

    //Expose the stored positions
    let part_counter = 0;
    const totalSheets = placements.length;
    placements.forEach((sheet, index) => {
      sheet.forEach((placement, part_num) => {
        inputParams[this.uniqueID + "position" + part_counter] = {
          type: "point",
          value: [
            placement.translate.x,
            placement.translate.y,
            placement.rotate,
          ],
          label: prepareLabel(index, part_num, totalSheets),
          step: 0.01,
          onChange: (value, index) => {
            const match = index.match(/position(\d+)/);
            const indexNumber = match ? parseInt(match[1], 10) : null;

            if (indexNumber != null) {
              const placement = placements.flat()[indexNumber];
              //Update the placement with the new value];
              //If anything has changed we need to update the value and recompute
              const [x, y, z] = Array.isArray(value)
                ? value
                : [value?.x, value?.y, value?.z];
              if (
                placement.translate.x !== x ||
                placement.translate.y !== y ||
                placement.rotate !== z
              ) {
                placement.translate.x = x;
                placement.translate.y = y;
                placement.rotate = z;
                this.handleNewPlacements(
                  this.getPlacements(),
                  this.placementsFor,
                  true,
                );
              }
            }
          },
          disabled: this.computing,
        };
        // Move this part to another sheet; its position on the sheet is kept.
        if (totalSheets > 1) {
          inputParams[this.uniqueID + "sheet" + part_counter] = {
            type: "select",
            value: sheetOptions[index],
            options: sheetOptions,
            label: "on sheet",
            title: "The sheet this part is cut from",
            onChange: (value) => {
              const toSheet = sheetOptions.indexOf(value);
              if (this.movePartToSheet(placement.id, toSheet)) {
                applySheetChange();
              }
            },
            disabled: this.computing,
          };
        }
        part_counter++;
      });
    });

    return inputParams;
  }

  /**
   * Save the placements to be loaded next time
   */
  serialize(values) {
    //Save the readme text to the serial stream
    var valuesObj = super.serialize(values);
    valuesObj.placements = this.placements;
    valuesObj.placementsVersion = this.placementsVersion;
    if (this.placements?.length && this.placedParts) {
      valuesObj.placedParts = this.placedParts;
    }
    if (this.placements?.length && this.placedSizes) {
      valuesObj.placedSizes = this.placedSizes;
    }

    return valuesObj;
  }
}
