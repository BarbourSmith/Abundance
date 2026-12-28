import Atom from "../prototypes/atom";
import GlobalVariables from "../js/globalvariables.js";
import { Status } from "../prototypes/observableEntity.js";
import { ValueChangeCommand } from "../js/undoCommands.js";
import { Octokit } from "../js/githubClient.js";
import { unitAbbreviation } from "../js/units.js";
import { rangeStep, validStep } from "../js/rangeSlider.js";

// Default values for range type inputs
const DEFAULT_RANGE_MIN = 0;
const DEFAULT_RANGE_MAX = 100;

function isGeometry(value) {
  return !!value && typeof value === "object" && "geometry" in value;
}

/** The property holding the picks of each Input type that has them. */
const PICKS = {
  partselect: "selectedLeafIndexes",
  edgeselect: "selectedEdgeData",
  faceselect: "selectedFaceData",
};

const isEmpty = (picks) => Object.keys(picks).length === 0;
const samePicks = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The picks of an Input type that a shape comes with, in the form that type
 * keeps its own. Leaves are numbered in flattenAssembly order.
 */
function picksOn(assembly, type) {
  const picks = type === "partselect" ? [] : {};
  let leafIndex = 0;
  const walk = (node) => {
    if (!node) return;
    if (Array.isArray(node.geometry)) {
      node.geometry.forEach(walk);
      return;
    }
    const index = leafIndex++;
    const { part, edges, faces } = node.selection ?? {};
    if (type === "partselect") {
      if (part) picks.push(index);
      return;
    }
    const ids = type === "edgeselect" ? edges : faces;
    if (ids?.length) picks[index] = [...ids];
  };
  walk(assembly);
  return picks;
}

/**
 * The default values of an array Input. When every entry is a number, they
 * come back as numbers: the editor saves what's typed as text, so older
 * projects have ["1", "2.5"].
 */
export function arrayDefaults(options) {
  if (!Array.isArray(options)) return [];
  const numeric =
    options.length > 0 &&
    options.every(
      (entry) =>
        (typeof entry === "number" && Number.isFinite(entry)) ||
        (typeof entry === "string" &&
          entry.trim() !== "" &&
          Number.isFinite(Number(entry))),
    );
  return numeric ? options.map(Number) : [...options];
}

/**
 * This class creates the input atom.
 */
export default class Input extends Atom {
  /**
   * The constructor function.
   * @param {object} values An array of values passed in which will be assigned to the class as this.x
   */
  constructor(values) {
    super(values);

    // Counts geometry unit conversions so a stale one can't overwrite a newer value
    this.unitScaleRequest = 0;

    /**
     * This atom's name
     * @type {string}
     */
    this.name = "Input";
    /**
     * A description of this atom
     * @type {string}
     */
    this.description =
      "Adds an input to the parent molecule. If the parent molecule is the top level of the project then the input will be available when the project is shared or imported into another project. Name is editable";
    /**
     * The value the input is set to, defaults to 10. Is this still used or are we using the value of the attachmentPoint now?
     * @type {number}
     */
    this.value = 10;
    /**
     * This atom's type
     * @type {string}
     */
    this.atomType = "Input";
    /**
     * This atom's height for drawing
     * @type {number}
     */
    this.height;

    this.width;

    this.type = "number";

    this.radius = 1 / 75;

    /**
     * The step of a range Input's slider. Undefined (as in projects saved
     * before it existed) steps by the finest decimal place of min and max.
     * @type {number|undefined}
     */
    this.step = undefined;

    /**
     * Properties for point type inputs
     */
    this.pointValue = null;

    /**
     * Properties for import type inputs
     */
    this.fileName = null;
    this.fileType = null;
    this.fileSha = null;
    this.repoOwner = null;
    this.repoName = null;
    this.SVGwidth = 10;
    this.importOptions = ["SVG", "STL", "STEP"];
    this.importIndex = 0;
    this.options = [];

    /**
     * Properties for local file processing (not saved to GitHub)
     * Used for unauthenticated users or temporary imports
     */
    this.isLocalFile = false;
    this.localFileContent = null;

    /**
     * Leaf indexes selected in partselect mode.
     * @type {number[]}
     */
    this.selectedLeafIndexes = [];

    /**
     * Per-leaf selected edge IDs for edgeselect mode.
     * Maps flat leaf index -> array of edgeId values.
     * @type {Object.<number, number[]>}
     */
    this.selectedEdgeData = {};

    /**
     * Per-leaf selected face IDs for faceselect mode.
     * Maps flat leaf index -> array of faceId values.
     * @type {Object.<number, number[]>}
     */
    this.selectedFaceData = {};

    /**
     * The picks the wired-in shape last came with, in the form of this type's
     * own picks. Undefined if it hasn't come with any.
     * @type {number[]|Object.<number, number[]>|undefined}
     */
    this.upstreamPicks = undefined;

    /**
     * Flag indicating if the name text is currently truncated
     * @type {boolean}
     */
    this.isTextTruncated = false;

    /**
     * Timer for tooltip delay
     * @type {number}
     */
    this.tooltipTimer = null;

    /**
     * Reference to the tooltip DOM element
     * @type {HTMLElement}
     */
    this.tooltipElement = null;

    // Set values first to ensure type is set correctly
    this.setValues(values);

    if (
      this.type === "dropdown" &&
      Array.isArray(this.options) &&
      this.options.length > 0 &&
      (this.value === 10 || this.value === null || this.value === undefined)
    ) {
      this.value = this.options[0];
    }

    // An array Input outputs its default values, not the number default.
    if (this.type === "array") {
      this.options = arrayDefaults(this.options);
      if (!Array.isArray(this.value)) this.value = [...this.options];
    }

    if (this.fileType && this.importOptions.includes(this.fileType)) {
      this.importIndex = this.importOptions.indexOf(this.fileType);
    }

    // Determine the output valueType (import, partselect, edgeselect, faceselect output geometry)
    const outputValueType =
      this.type === "import" ||
      this.type === "partselect" ||
      this.type === "edgeselect" ||
      this.type === "faceselect"
        ? "geometry"
        : this.type;
    this.addIO("number or geometry", outputValueType, this.value, "output");

    /**
     * This atom's old name, used during name changes. Set after values are applied.
     * @type {string}
     */
    this.oldName = this.name;

    // Apply Y-offset to prevent overlapping with existing Input atoms
    this.adjustYForCollision();

    //Add a new input to the current molecule
    if (typeof this.parent !== "undefined") {
      // For import type, pass additional metadata through options
      const inputOptions =
        this.type === "import"
          ? {
              ...this.options,
              importType: true,
              importOptions: this.importOptions,
              fileName: this.fileName,
              fileType: this.fileType,
              SVGwidth: this.SVGwidth,
              inputAtom: this,
            }
          : this.type === "partselect"
            ? { ...this.options, partSelectType: true, inputAtom: this }
            : this.type === "edgeselect"
              ? { ...this.options, edgeSelectType: true, inputAtom: this }
              : this.type === "faceselect"
                ? { ...this.options, faceSelectType: true, inputAtom: this }
                : this.type === "dropdown"
                  ? {
                      dropdownType: true,
                      dropdownOptions: Array.isArray(this.options)
                        ? [...this.options]
                        : [],
                      inputAtom: this,
                    }
                  : this.options;

      // parent should subscribe so it can manage it's ready/processing/etc state
      this.parentAP = this.parent.addIO(
        this.name,
        this.type === "import" ||
          this.type === "partselect" ||
          this.type === "edgeselect" ||
          this.type === "faceselect"
          ? "geometry"
          : this.type === "dropdown"
            ? "string"
            : this.type,
        this.value,
        "input",
        inputOptions,
      );
      // We also subscribe directly to the parent ap.
      this.parentAP.subscribe(() => {
        this.onUpstreamChange(); // Subscribe with our callback instead of our parent's which is default.
        // A molecule in error only hears that its inputs work again if its
        // output depends on them
        if (
          this.parent.status === Status.UPSTREAM_ERROR &&
          !this.parent.inputsHaveErrors()
        ) {
          this.parent.onUpstreamChange();
        }
      }, this.uniqueID);

      // If this is a range type, propagate min/max/step to parentAP (restored from serialized data)
      if (this.type === "range") {
        this.updateParentAPRangeOptions();
      } else if (this.type === "dropdown" && Array.isArray(this.options)) {
        this.updateParentAPDropdownOptions();
      }
    } else {
      throw new Error(
        "constructed an input with undefined parent. IDK what to do here",
      );
    }

    // Load import file if this is an import type with file data
    if (this.type === "import" && this.fileName) {
      this.loadAndPropagate();
    }
  }

  /**
   * Positions Input atoms in a vertical stack on the left side of the canvas.
   * First input spawns at top left, subsequent inputs spawn below existing ones.
   * Dynamically adjusts spacing to ensure all inputs fit within the canvas height.
   *
   * Note: The x position is also set in draw() to ensure Inputs remain locked
   * to the left side even if a user attempts to move them. Setting it here
   * ensures correct initial positioning during construction.
   */
  adjustYForCollision() {
    if (!this.parent || !this.parent.nodesOnTheScreen) return;

    // Always position Input atoms on the left side of the canvas
    // This is also enforced in draw() to prevent horizontal movement
    this.x = GlobalVariables.atomSize * 1.65;

    // Find all existing Input atoms in the parent molecule (excluding this one)
    const existingInputs = this.parent.nodesOnTheScreen.filter(
      (atom) => atom.atomType === "Input" && atom !== this,
    );

    // Calculate total number of inputs including this one
    const totalInputs = existingInputs.length + 1;

    // Default spacing and starting position
    const defaultSpacing = GlobalVariables.atomSize * 6;
    const defaultStartY = GlobalVariables.atomSize * 10;

    // Calculate available canvas height (in fractional units, where 1.0 = full height)
    // Reserve some space at the bottom for safety
    const maxY = 0.95;

    // Calculate the height required with default spacing
    const requiredHeight = defaultStartY + (totalInputs - 1) * defaultSpacing;

    // Adjust spacing if inputs would exceed canvas height
    let atomSpacing = defaultSpacing;
    let startY = defaultStartY;

    if (requiredHeight > maxY) {
      // Calculate the maximum spacing that will fit all inputs
      const availableHeight = maxY - defaultStartY;
      atomSpacing =
        totalInputs > 1 ? availableHeight / (totalInputs - 1) : defaultSpacing;

      // Ensure minimum spacing for usability (at least 1.5x atomSize)
      const minSpacing = GlobalVariables.atomSize * 1.5;
      if (atomSpacing < minSpacing) {
        atomSpacing = minSpacing;
        // Adjust start position to fit more inputs by starting higher
        const adjustedRequiredHeight = (totalInputs - 1) * atomSpacing;
        startY = Math.max(
          GlobalVariables.atomSize * 2,
          maxY - adjustedRequiredHeight,
        );
      }
    }

    if (existingInputs.length === 0) {
      // This is the first Input atom - position it at the top left
      this.y = startY;
    } else {
      // Find the Input with the lowest (highest y value) position
      const lowestInput = existingInputs.reduce((lowest, current) => {
        return current.y > lowest.y ? current : lowest;
      });

      // Position this Input below the lowest existing Input
      this.y = lowestInput.y + atomSpacing;

      // Ensure we don't exceed the canvas height
      if (this.y > maxY) {
        this.y = maxY;
      }
    }
  }

  /**
   * What this input needs computed: whatever is wired into its molecule's
   * input, and the inputs and constants that input uses by name.
   */
  demandedDependencies() {
    const sources = [];
    for (const connector of this.parentAP?.connectors ?? []) {
      const source = connector.attachmentPoint1?.parentMolecule;
      if (source && source !== this) sources.push(source);
    }
    this.parentAP?._nameSubscribedAtoms?.forEach((named) => {
      if (named !== this) sources.push(named);
    });
    return sources;
  }

  defer() {
    // Discard a unit conversion still in flight, as Atom.defer does a compute
    this.unitScaleRequest++;
    super.defer();
  }

  enable() {
    // Instead of the usual enable behavior, we want to push the propagation of
    // enable-ment up to our parent's attachment points if any.
    if (this.status !== Status.DISABLED) {
      return false;
    }
    const sources = this.demandedDependencies();
    // Waiting first, and only once, so news of the value reaches this input:
    // switching on one of several names can be what completes the value.
    if (sources.length) this.setWaiting();
    let didPropagateUpstream = false;
    for (const source of sources) {
      if (source.enable()) didPropagateUpstream = true;
    }
    if (didPropagateUpstream && this.status !== Status.WAITING) {
      // The news already arrived
      return true;
    }
    // A source switched on here may have completed the value without passing
    // that on (it was the last of several names), so look at it now
    if (!didPropagateUpstream || this.type !== "import") {
      // For import type inputs with file data
      if (this.type === "import" && this.fileName) {
        // If we already have the geometry value, just set to ready
        // No need to reload from GitHub/memory every time
        if (this.value && typeof this.value === "object") {
          this.setReady(this.value);
          if (this.parentAP) {
            this.parentAP.setValue(this.value);
          }
          return true;
        }
        // Otherwise, load and propagate the geometry
        this.loadAndPropagate();
        return true;
      }

      if (this.parentAP) {
        const apState = this.parentAP.getState();
        // "__GEOMETRY_INPUT__" is what a save stores for a geometry input, not
        // a value: an unwired geometry input waits (blue) instead of running
        // what's inside the molecule on nothing.
        if (apState.value === "__GEOMETRY_INPUT__") {
          this.setWaiting();
          return true;
        }
        if (this.replaceStaleArrayValue()) {
          this.setStatus(Status.READY, this.parentAP.getValue());
          return true;
        }
        if (apState.value !== null && apState.value !== undefined) {
          if (this.parentAP.connectors?.length > 0) {
            // Came in while this was disabled. Treat it like any other value
            // wired in, so that picks are marked on it and units converted.
            this.onUpstreamChange();
          } else {
            this.setStatus(Status.READY, apState.value);
          }
          return true;
        }
      }
      // No value yet. It can come later from something used by name, such as a
      // constant that isn't enabled yet, and a disabled input would ignore it.
      this.setWaiting();
    }
    return true;
  }

  onUpstreamChange() {
    // No-op if this atom is disabled
    if (this.status === Status.DISABLED) {
      return;
    }
    // Something wired into the molecule's input, or used by name, after this
    // was switched on is switched on too
    this._upstreamChecks = (this._upstreamChecks || 0) + 1;
    if (this.pullDeferredSources()) {
      return;
    }

    // Store the previous value to detect changes
    const previousValue = this.value;
    const scaleRequest = ++this.unitScaleRequest;

    // This is called when the parent attachment point changes
    // We need to update the value of this input atom
    if (this.parentAP) {
      const parentState = this.parentAP.getState();

      // For import type inputs with cached geometry, maintain READY state
      // Don't sync with parent AP status changes that might temporarily set to WAITING
      if (
        this.type === "import" &&
        this.value &&
        typeof this.value === "object"
      ) {
        // Keep the cached geometry and stay READY
        // Parent AP status changes shouldn't affect import inputs with loaded files
        if (this.status !== Status.READY) {
          this.setReady(this.value);
        }
        return;
      }

      const sourceFailed =
        parentState.status === Status.ERROR ||
        parentState.status === Status.UPSTREAM_ERROR;
      if (
        sourceFailed !== (this.status === Status.UPSTREAM_ERROR) &&
        typeof this.parent?.propagateInputChange === "function"
      ) {
        // Tell the equations that use this input by name that it failed, or
        // started again: they aren't wired to it
        this.parent.propagateInputChange(this.name);
      }
      if (sourceFailed) {
        // Pass it on. The molecule this input belongs to doesn't listen to its
        // own inputs, only to its output atom, so waiting for a value that
        // isn't coming would leave it waiting forever.
        this.setUpstreamError();
        return;
      }

      // For partselect type, transform the incoming geometry with selection flags
      if (this.type === "partselect") {
        if (parentState.status === Status.READY && parentState.value != null) {
          this.inheritSelectionFromAssembly(parentState.value);
          const transformed = this.applyPartSelection(
            parentState.value,
            this.selectedLeafIndexes,
          );
          this.setReady(transformed);
          this.value = transformed;
        } else {
          this.setWaiting();
        }
        return;
      }

      // For edgeselect type
      if (this.type === "edgeselect") {
        if (parentState.status === Status.READY && parentState.value != null) {
          this.inheritSelectionFromAssembly(parentState.value);
          const transformed = this.applyEdgeSelection(
            parentState.value,
            this.selectedEdgeData,
          );
          this.setReady(transformed);
          this.value = transformed;
        } else {
          this.setWaiting();
        }
        return;
      }

      // For faceselect type
      if (this.type === "faceselect") {
        if (parentState.status === Status.READY && parentState.value != null) {
          this.inheritSelectionFromAssembly(parentState.value);
          const transformed = this.applyFaceSelection(
            parentState.value,
            this.selectedFaceData,
          );
          this.setReady(transformed);
          this.value = transformed;
        } else {
          this.setWaiting();
        }
        return;
      }

      const factor = this.incomingScaleFactor();
      if (
        factor !== null &&
        parentState.status === Status.READY &&
        isGeometry(parentState.value)
      ) {
        this.scaleIncoming(parentState.value, factor, scaleRequest);
        return;
      }

      if (this.replaceStaleArrayValue()) return; // re-entered with the array

      if (parentState.status === Status.DISABLED) {
        // Its source isn't computed yet. This input is, so it waits for it
        // rather than switching itself off.
        this.setWaiting();
      } else {
        this.setStatus(parentState.status, parentState.value);
      }

      // Update our internal value if status is READY
      if (parentState.status === Status.READY) {
        this.value = parentState.value;
      }
    } else {
      // This is a top-level input atom. Set to our value and mark as ready
      if (this.value) {
        this.setReady(this.value);
      } else {
        this.setWaiting();
      }
    }

    // Notify parent molecule of input value change if value actually changed
    // and the status is READY (successful state change)
    if (
      this.status === Status.READY &&
      this.value !== previousValue &&
      this.parent &&
      typeof this.parent.propagateInputChange === "function"
    ) {
      this.parent.propagateInputChange(this.name);
    }
  }

  /**
   * The factor converting geometry wired into this input from outside to the
   * units of the molecule it belongs to, or null if none applies. Only a
   * GitHub molecule that scales its output to its host's units converts what
   * comes in (by the inverse factor), so a shape passing through it keeps its
   * real size.
   */
  incomingScaleFactor() {
    const factor = this.parent?.getOutputScaleFactor?.();
    return factor ? 1 / factor : null;
  }

  scaleIncoming(value, factor, request) {
    this.setProcessing();
    this.cad
      .scale(value, factor, this.getContext())
      .then((scaled) => {
        if (request !== this.unitScaleRequest) return;
        this.setReady(scaled);
      })
      .catch((err) => {
        if (request !== this.unitScaleRequest) return;
        const molecule = this.parent;
        this.setError(
          `Failed to convert from ${unitAbbreviation(molecule.getHostUnits())} to ${unitAbbreviation(molecule.unitsKey)}: ${err?.message || err}`,
        );
      });
  }

  /**
   * Override setReady to trigger propagation when input value changes
   */
  setReady(value) {
    const previousValue = this.value;
    super.setReady(value);

    // Update internal value and trigger propagation if changed
    this.value = value;
    if (
      this.value !== previousValue &&
      this.parent &&
      typeof this.parent.propagateInputChange === "function"
    ) {
      this.parent.propagateInputChange(this.name);
    }
  }

  /**
   * Walk an AbundanceObject tree in the same order as flattenAssembly,
   * stamping selection flags onto leaf nodes.
   * @param {object} node - AbundanceObject (branch or leaf)
   * @param {number[]} selectedIndexes - Leaf indexes that are selected
   * @returns {{ node: object, counter: number }}
   */
  applyPartSelection(assembly, selectedIndexes) {
    let leafCounter = 0;
    const walk = (node) => {
      if (!Array.isArray(node.geometry)) {
        const selected = selectedIndexes.includes(leafCounter);
        leafCounter++;
        const existing = node.selection || {};
        return { ...node, selection: { ...existing, part: selected } };
      } else {
        return { ...node, geometry: node.geometry.map((child) => walk(child)) };
      }
    };
    return walk(assembly);
  }

  /**
   * Walk the tree stamping edge selection onto leaf nodes.
   * @param {object} assembly - AbundanceObject tree
   * @param {Object.<number, number[]>} edgeData - leafIndex -> edgeId[]
   */
  applyEdgeSelection(assembly, edgeData) {
    let leafCounter = 0;
    const walk = (node) => {
      if (!Array.isArray(node.geometry)) {
        const leafIndex = leafCounter++;
        const edges = edgeData[leafIndex] || [];
        const existing = node.selection || {};
        return { ...node, selection: { ...existing, edges } };
      } else {
        return { ...node, geometry: node.geometry.map((child) => walk(child)) };
      }
    };
    return walk(assembly);
  }

  /**
   * Walk the tree stamping face selection onto leaf nodes.
   * @param {object} assembly - AbundanceObject tree
   * @param {Object.<number, number[]>} faceData - leafIndex -> faceId[]
   */
  applyFaceSelection(assembly, faceData) {
    let leafCounter = 0;
    const walk = (node) => {
      if (!Array.isArray(node.geometry)) {
        const leafIndex = leafCounter++;
        const faces = faceData[leafIndex] || [];
        const existing = node.selection || {};
        return { ...node, selection: { ...existing, faces } };
      } else {
        return { ...node, geometry: node.geometry.map((child) => walk(child)) };
      }
    };
    return walk(assembly);
  }

  /**
   * Reset all selection state for this input. Used when its connection is
   * removed or a new one is made, since the picks may not exist on the newly
   * connected shape. That shape's own picks are taken over once it arrives.
   */
  resetSelectionState() {
    this.selectedLeafIndexes = [];
    this.selectedEdgeData = {};
    this.selectedFaceData = {};
    this.upstreamPicks = undefined;
    GlobalVariables.bumpSelectionVersion();
    if (typeof this._panelSetInputChanged === "function") {
      this._panelSetInputChanged(String(Date.now()));
    }
  }

  /**
   * Take over the picks a wired-in shape comes with (e.g. from a molecule that
   * selects edges by a rule), and again whenever those change. Any other change
   * to the shape keeps the picks on this input, which the user may have made
   * here: shapes also carry along the picks made on earlier molecules' inputs.
   */
  inheritSelectionFromAssembly(assembly) {
    const picks = picksOn(assembly, this.type);
    if (isEmpty(picks) || samePicks(picks, this.upstreamPicks)) return;
    this.upstreamPicks = picks;
    this[PICKS[this.type]] = picks;
  }

  /**
   * Take over the picks made on this input in an older copy of its molecule.
   * @param {object} saved - This input in the older copy, as serialize() saved it
   */
  restoreSelection(saved) {
    const property = PICKS[this.type];
    if (!property || !saved) return;
    this[property] = saved[property];
    this.upstreamPicks = saved.upstreamPicks;
  }

  /**
   * Projects saved before upstreamPicks existed don't say whether the shape
   * came with other picks than the ones here. If it's from a molecule that
   * takes picks itself, it comes with those, so they aren't new when it arrives.
   */
  recallUpstreamPicks(source) {
    const property = PICKS[this.type];
    if (!property || this.upstreamPicks || isEmpty(this[property])) return;
    const theirs = source.nodesOnTheScreen?.find(
      (atom) => atom.atomType === "Input" && atom.type === this.type,
    )?.[property];
    if (theirs && !isEmpty(theirs)) this.upstreamPicks = theirs;
  }

  /**
   * Toggle a leaf index in the partselect selection, then recompute the output.
   * @param {number} index - Leaf index from the flat render array
   */
  toggleLeafIndex(index) {
    const idx = this.selectedLeafIndexes.indexOf(index);
    if (idx === -1) {
      this.selectedLeafIndexes = [...this.selectedLeafIndexes, index];
    } else {
      this.selectedLeafIndexes = this.selectedLeafIndexes.filter(
        (i) => i !== index,
      );
    }
    GlobalVariables.bumpSelectionVersion();
    if (typeof this._panelSetInputChanged === "function") {
      this._panelSetInputChanged(String(Date.now()));
    }
  }

  /**
   * Toggle an edge ID within a specific leaf for edgeselect mode.
   * @param {number} leafIndex - Flat leaf index
   * @param {number} edgeId - Edge ID from edgeGroups
   */
  toggleEdgeForLeaf(leafIndex, edgeId) {
    const current = this.selectedEdgeData[leafIndex] || [];
    const idx = current.indexOf(edgeId);
    if (idx === -1) {
      this.selectedEdgeData = {
        ...this.selectedEdgeData,
        [leafIndex]: [...current, edgeId],
      };
    } else {
      this.selectedEdgeData = {
        ...this.selectedEdgeData,
        [leafIndex]: current.filter((id) => id !== edgeId),
      };
    }
    GlobalVariables.bumpSelectionVersion();
    if (typeof this._panelSetInputChanged === "function") {
      this._panelSetInputChanged(String(Date.now()));
    }
  }

  /**
   * Toggle a face ID within a specific leaf for faceselect mode.
   * @param {number} leafIndex - Flat leaf index
   * @param {number} faceId - Face ID from faceGroups
   */
  toggleFaceForLeaf(leafIndex, faceId) {
    const current = this.selectedFaceData[leafIndex] || [];
    const idx = current.indexOf(faceId);
    if (idx === -1) {
      this.selectedFaceData = {
        ...this.selectedFaceData,
        [leafIndex]: [...current, faceId],
      };
    } else {
      this.selectedFaceData = {
        ...this.selectedFaceData,
        [leafIndex]: current.filter((id) => id !== faceId),
      };
    }
    GlobalVariables.bumpSelectionVersion();
    if (typeof this._panelSetInputChanged === "function") {
      this._panelSetInputChanged(String(Date.now()));
    }
  }

  /** Solution to canvas overflow https://stackoverflow.com/questions/10508988/html-canvas-text-overflow-ellipsis*/
  fittingString(c, str, maxWidth) {
    if (!str) {
      this.isTextTruncated = false;
      return str || "";
    }

    var width = c.measureText(str).width;
    var ellipsis = "…";
    var ellipsisWidth = c.measureText(ellipsis).width;
    if (width <= maxWidth || width <= ellipsisWidth) {
      this.isTextTruncated = false;
      return str;
    } else {
      this.isTextTruncated = true;
      var len = str.length;
      while (width >= maxWidth - ellipsisWidth && len-- > 0) {
        str = str.substring(0, len);
        width = c.measureText(str).width;
      }
      return str + ellipsis;
    }
  }

  /**
   * Size the atom to show its whole name. One too long to leave room for
   * anything else is cut off at half the canvas, and shown in a tooltip.
   */
  measure() {
    const { c, canvasFont, canvasSize } = GlobalVariables;
    const radius = GlobalVariables.widthToPixels(
      GlobalVariables.atomSize * 1.3,
    );
    // Canvas font is e.g. "12px Work Sans Bold"; 7px of padding above and below
    this.height = (parseInt(canvasFont) || 12) + 14;

    c.font = canvasFont;
    const padding = 15; // 5px on the left, 10px on the right
    const minWidth = radius * 2.5;
    const maxWidth = Math.max(minWidth, canvasSize.width / 2);
    this.width = Math.max(
      minWidth,
      Math.min(maxWidth, c.measureText(this.name).width + padding),
    );
  }

  /**
   * The point of the atom's arrow, where its wires start, as a fraction of the
   * canvas width.
   */
  get tipX() {
    const { c, canvasSize, atomSize } = GlobalVariables;
    if (!c || !canvasSize?.width) return atomSize * 3.9;
    this.measure();
    return GlobalVariables.pixelsToWidth(this.width) + atomSize * 0.65;
  }

  /** Whether a point on the canvas, in pixels, is on this atom. */
  isUnder(x, y) {
    const yInPixels = GlobalVariables.heightToPixels(this.y);
    return (
      x >= 0 && x <= this.width && Math.abs(y - yInPixels) <= this.height / 2
    );
  }

  /**
   * Draws the atom on the screen.
   */
  draw() {
    // Guard: skip drawing if canvas context is not available (e.g., during deserialization)
    if (!GlobalVariables.c) {
      return;
    }

    // Always lock the inputs to the left side
    /**
     * The x position of the atom
     * @type {number}
     */
    this.x = GlobalVariables.atomSize * 1.65;
    this.radius = GlobalVariables.atomSize * 1.3;

    let yInPixels = GlobalVariables.heightToPixels(this.y);
    let radiusInPixels = GlobalVariables.widthToPixels(this.radius);

    this.measure();

    //Check if the name has been updated
    if (this.name != this.oldName) {
      this.updateParentName();
    }

    //Set colors based on status
    GlobalVariables.c.fillStyle = Atom.DEFAULT_COLOR;
    this.color = Atom.statusAsColor(this.status, this.selected);

    GlobalVariables.c.strokeStyle = this.selected
      ? Atom.DEFAULT_COLOR
      : Atom.SELECTED_COLOR;

    GlobalVariables.c.beginPath();
    GlobalVariables.c.moveTo(0, yInPixels + this.height / 2);
    GlobalVariables.c.lineTo(this.width, yInPixels + this.height / 2);
    GlobalVariables.c.lineTo(this.width + radiusInPixels / 2, yInPixels);
    GlobalVariables.c.lineTo(this.width, yInPixels - this.height / 2);
    GlobalVariables.c.lineTo(0, yInPixels - this.height / 2);
    GlobalVariables.c.lineWidth = 1;
    GlobalVariables.c.fillStyle = this.color;
    GlobalVariables.c.fill();
    GlobalVariables.c.fillStyle = Atom.DEFAULT_COLOR;
    GlobalVariables.c.closePath();
    GlobalVariables.c.stroke();
    GlobalVariables.c.font = GlobalVariables.canvasFont;
    GlobalVariables.c.textAlign = "start";
    GlobalVariables.c.fillStyle = "black";
    GlobalVariables.c.width = 20;
    GlobalVariables.c.textOverflow = "ellipsis";

    // Use the actual width minus padding for text overflow calculation
    const maxTextWidth = this.width - 10; // Leave 5px on each side
    GlobalVariables.c.fillText(
      this.fittingString(GlobalVariables.c, this.name, maxTextWidth),
      5,
      yInPixels + 3,
    );

    // Draw the inputs
    this.inputs.forEach((input) => {
      input.draw();
    });

    // Draw the output
    if (this.output) {
      // Its wires follow the tip as the name or the canvas changes
      if (!this.output.isVisible) this.output.unexpand();
      this.output.draw();
    }
  }

  /**
   * Remove the input from the parent molecule, then delete the atom normally.
   */
  deleteNode(backgroundClickAfter = true, deletePath = true, silent = false) {
    // Clean up tooltip
    this.clearTooltipTimer();
    this.hideTooltip();

    //Remove this input from the parent molecule
    if (typeof this.parent !== "undefined") {
      this.parent.removeIO("input", this.name, this.parent, silent);
    }

    super.deleteNode(backgroundClickAfter, deletePath, silent);
  }

  /**
   * The user deleted this input, so delete its uploaded file too.
   */
  deleteByUser() {
    this.deleteFile();
    super.deleteByUser();
  }

  deleteFile() {
    // Delete uploaded file if this is an import type
    if (this.type === "import" && this.fileName) {
      if (GlobalVariables.deleteFile) {
        GlobalVariables.deleteFile(this.fileName, this.fileSha);
        this.fileName = null;
        this.fileSha = null;
        this.repoOwner = null;
        this.repoName = null;
        this.fileType = null;
        this.value = null;
        this.updateParentAPOptions();
        this.setWaiting();
      } else {
        console.warn("deleteFile not available in GlobalVariables");
      }
      this.setInputChanged?.(this.name);
    }
  }

  /**
   * Called when the name has changed to updated the name of the parent molecule IO
   */
  updateParentName() {
    //Run through the parent molecule and find the input with the same name
    this.parent.inputs.forEach((child) => {
      if (child.name == this.oldName) {
        child.name = this.name;
      }
    });
    this.oldName = this.name;

    // Clear tooltip if name is no longer truncated
    // Note: isTextTruncated will be updated in the next draw() call
    // But we can hide tooltip immediately to avoid showing outdated info
    if (this.tooltipElement) {
      this.hideTooltip();
    }
  }

  /**
   * Creates and shows the tooltip element
   */
  showTooltip(x, y) {
    if (!this.isTextTruncated || !this.name || this.tooltipElement) {
      return;
    }

    // Get canvas position to properly position tooltip
    const canvas = GlobalVariables.canvas.current;
    // Trigger layout reflow to ensure getBoundingClientRect returns current values
    void canvas.offsetHeight;

    const canvasRect = canvas.getBoundingClientRect();

    this.tooltipElement = document.createElement("div");
    this.tooltipElement.className = "tooltip";
    this.tooltipElement.textContent = this.name;

    // Position tooltip relative to the page, not just the canvas
    this.tooltipElement.style.left = x + canvasRect.left + "px";
    this.tooltipElement.style.top = y + canvasRect.top - 35 + "px";
    this.tooltipElement.style.display = "block";
    this.tooltipElement.style.padding = "4px 8px";
    this.tooltipElement.style.borderRadius = "4px";
    this.tooltipElement.style.whiteSpace = "nowrap";

    document.body.appendChild(this.tooltipElement);
  }

  /**
   * Hides and removes the tooltip element
   */
  hideTooltip() {
    if (this.tooltipElement) {
      document.body.removeChild(this.tooltipElement);
      this.tooltipElement = null;
    }
  }

  /**
   * Override mouseMove to handle tooltip functionality
   */
  mouseMove(x, y) {
    super.mouseMove(x, y);

    // Only show tooltip if text is truncated
    if (!this.isTextTruncated) {
      this.clearTooltipTimer();
      this.hideTooltip();
      return;
    }

    if (this.isUnder(x, y)) {
      // Mouse is over the atom
      if (!this.tooltipTimer) {
        // Start timer for delayed tooltip
        this.tooltipTimer = setTimeout(() => {
          this.showTooltip(x, y);
          this.tooltipTimer = null;
        }, 1000); // 1 second delay
      }
    } else {
      // Mouse is not over the atom
      this.clearTooltipTimer();
      this.hideTooltip();
    }
  }

  /**
   * Clears the tooltip timer
   */
  clearTooltipTimer() {
    if (this.tooltipTimer) {
      clearTimeout(this.tooltipTimer);
      this.tooltipTimer = null;
    }
  }

  /**
   * Get a file from github. Called when loading a saved project with import input.
   */
  getAFile = async function () {
    const filePath = this.fileName;
    const repoOwner = this.repoOwner;
    const repoName = this.repoName;
    // Set while an earlier version of the project is shown
    const ref = this.gitRef || undefined;

    // Use authenticated fetch if available (required for private repos)
    if (GlobalVariables.fetchFileContent) {
      return GlobalVariables.fetchFileContent(
        repoOwner,
        repoName,
        filePath,
        ref,
      );
    }

    const octokit = new Octokit({
      headers: { "X-GitHub-Api-Version": "2022-11-28" },
    });
    return octokit.rest.repos.getContent({
      owner: repoOwner,
      repo: repoName,
      path: filePath,
      ...(ref ? { ref } : {}),
    });
  };

  /**
   * Load the imported file and propagate the geometry value
   */
  loadAndPropagate() {
    if (this.type !== "import" || this.fileName === null) {
      return Promise.resolve(this.value);
    }

    // If this is a local file (not stored in GitHub), process from memory
    if (this.isLocalFile && this.localFileContent) {
      return this.processLocalFileContent();
    }

    // Otherwise, load from GitHub
    this.setProcessing();

    return this.getAFile()
      .then(async (result) => {
        this.fileSha = result.data.sha;

        // GitHub's getContent API returns empty content for files >1MB.
        // In that case, fetch the raw file via the authenticated git blob API.
        let file;
        if (!result.data.content) {
          if (!GlobalVariables.fetchRawFileContent) {
            throw new Error("Authenticated file fetch is not available");
          }
          file = await GlobalVariables.fetchRawFileContent(
            this.repoOwner,
            this.repoName,
            result.data.sha,
            this.fileType,
          );
        } else {
          file = this.newBlobFromBase64(result);
        }

        const fileType = this.fileType;

        let funcToCall =
          fileType === "STL"
            ? GlobalVariables.cad.importingSTL
            : fileType === "SVG"
              ? GlobalVariables.cad.importingSVG
              : fileType === "STEP"
                ? GlobalVariables.cad.importingSTEP
                : null;

        if (funcToCall === null) {
          throw new Error("Invalid file type");
        }

        return funcToCall(file, this.getContext(), this.SVGwidth);
      })
      .then((result) => {
        this.value = result;
        this.setReady(result);
        //this.setInputChanged(result);
        if (this.parentAP) {
          this.parentAP.setValue(result);
        }
        return result;
      })
      .catch((err) => {
        // Provide a user-friendly error message for missing files
        if (err && err.status === 404) {
          const errorMessage = `Import file not found: "${this.fileName}". The file may have been deleted or moved from the repository.`;
          this.setError(errorMessage);
        } else {
          this.alertingErrorHandler()(err);
        }
        this.refreshImportPanel();
        window.dispatchEvent(new CustomEvent("import-file-needed"));
      });
  }

  /**
   * Make new Blob from Github repo content results
   */
  newBlobFromBase64(result) {
    let base64String = result.data.content;
    // GitHub API returns base64 with \n every 60 chars; atob() rejects whitespace
    let binary = atob(base64String.replace(/\s/g, ""));

    if (this.fileType === "SVG") {
      return binary;
    }

    let array = [];
    for (let i = 0; i < binary.length; i++) {
      array.push(binary.charCodeAt(i));
    }

    return new Blob([new Uint8Array(array)], {
      type: "application/octet-stream",
    });
  }

  /**
   * Process a file locally without uploading to GitHub
   * Used for unauthenticated users or temporary imports
   */
  async processFileLocally(file, type) {
    this.fileName = file.name;
    this.fileType = type;
    this.fileSha = null; // No SHA for local files
    this.isLocalFile = true; // Flag to indicate this is a local file

    // Store the file data as a data URL for later processing
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = async (e) => {
        try {
          // Store the data URL or raw content
          if (type === "SVG") {
            // For SVG, store as text
            const text = e.target.result;
            this.localFileContent = text;
          } else {
            // For binary files (STL, STEP), store as data URL
            this.localFileContent = e.target.result;
          }

          // Process the file immediately
          await this.processLocalFileContent();
          resolve();
        } catch (error) {
          console.error("Error processing local file:", error);
          reject(error);
        }
      };

      reader.onerror = () => {
        reject(new Error("Failed to read file"));
      };

      // Read as text for SVG, as data URL for binary formats
      if (type === "SVG") {
        reader.readAsText(file);
      } else {
        reader.readAsDataURL(file);
      }
    });
  }

  /**
   * Process the locally stored file content into geometry
   */
  async processLocalFileContent() {
    if (!this.localFileContent || !this.fileType) {
      return Promise.resolve(this.value);
    }

    this.setProcessing();

    try {
      let fileData;

      if (this.fileType === "SVG") {
        // SVG is already text
        fileData = this.localFileContent;
      } else {
        // Convert data URL to Blob for STL/STEP
        const base64String = this.localFileContent.split(",")[1];
        const binary = atob(base64String);
        const array = [];
        for (let i = 0; i < binary.length; i++) {
          array.push(binary.charCodeAt(i));
        }
        fileData = new Blob([new Uint8Array(array)], {
          type: "application/octet-stream",
        });
      }

      let funcToCall =
        this.fileType === "STL"
          ? GlobalVariables.cad.importingSTL
          : this.fileType === "SVG"
            ? GlobalVariables.cad.importingSVG
            : this.fileType === "STEP"
              ? GlobalVariables.cad.importingSTEP
              : null;

      if (funcToCall === null) {
        throw new Error("Invalid file type");
      }

      const result = await funcToCall(
        fileData,
        this.getContext(),
        this.SVGwidth,
      );

      this.value = result;
      this.setReady(result);
      if (this.parentAP) {
        this.parentAP.setValue(result);
      }

      // Update parent AP options with file metadata
      this.updateParentAPOptions();
      this.refreshImportPanel();

      return result;
    } catch (error) {
      console.error("Error processing local file content:", error);
      this.alertingErrorHandler()(error);
      this.refreshImportPanel();
      throw error;
    }
  }

  /**
   * Trigger file upload using FileImportContext
   */
  loadFile(type, setInputChanged) {
    // Use the new FileImportContext approach
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "." + type.toLowerCase();
    input.style.display = "none";

    input.onchange = async (event) => {
      const file = event.target.files[0];
      if (file) {
        // Only create mode commits files to the project's repository. Run
        // mode and other views read the file in the browser, so a visitor
        // trying their own file never touches the creator's repository.
        const uploadToRepo = Boolean(
          GlobalVariables.importUploadsEnabled && GlobalVariables.uploadFile,
        );

        // Delete previous file if exists (only if it was uploaded to GitHub)
        if (
          uploadToRepo &&
          this.fileName &&
          this.fileSha &&
          GlobalVariables.deleteFile &&
          !this.isLocalFile
        ) {
          await GlobalVariables.deleteFile(this.fileName, this.fileSha);
        }

        this.fileType = type;

        if (!uploadToRepo) {
          // Process file locally without GitHub upload
          try {
            await this.processFileLocally(file, type);

            // Call input changed callback
            if (setInputChanged && typeof setInputChanged === "function") {
              setInputChanged(file.name);
            }
          } catch (error) {
            console.error("Failed to process file locally:", error);
          }
        } else {
          // Upload the file to GitHub using GlobalVariables.uploadFile
          const inputChangedCallback =
            typeof setInputChanged === "function" ? setInputChanged : null;

          this.isLocalFile = false; // Mark as GitHub file
          GlobalVariables.uploadFile(file, this);

          // Call input changed callback after file name is set
          if (inputChangedCallback) {
            setTimeout(() => inputChangedCallback(this.fileName), 100);
          }
        }
      }
      // Clean up
      document.body.removeChild(input);
    };

    document.body.appendChild(input);
    input.click();
  }

  /**
   * Whether this is an import input still waiting for someone to pick a
   * file: none was saved with the project, or the saved one failed to load.
   */
  needsFile() {
    return (
      this.type === "import" && (!this.fileName || this.status === Status.ERROR)
    );
  }

  /**
   * Ask the panel listing this input on its molecule to rebuild, so its
   * import button and file note match the file's current state.
   */
  refreshImportPanel() {
    if (typeof this._panelSetInputChanged === "function") {
      this._panelSetInputChanged(String(Date.now()));
    }
  }

  /**
   * Update the file, filename and sha of the input
   */
  updateFile(file, sha) {
    this.fileName = file.name;
    this.fileSha = sha;
    // This is a GitHub file, not a local file
    this.isLocalFile = false;
    this.localFileContent = null;

    if (
      !GlobalVariables.currentAWSnode?.owner ||
      !GlobalVariables.currentAWSnode?.repoName
    ) {
      console.warn("Repository information not available");
      return;
    }
    this.repoOwner = GlobalVariables.currentAWSnode.owner;
    this.repoName = GlobalVariables.currentAWSnode.repoName;

    // Update parent AP options with file metadata
    this.updateParentAPOptions();

    if (file instanceof File) {
      // File object was passed directly from a fresh upload — process it immediately
      // without re-fetching from GitHub (avoids CDN propagation-delay 404s)
      this.processFileFromBlob(file);
    } else {
      this.loadAndPropagate();
    }
  }

  /**
   * Process a File/Blob object directly without fetching from GitHub.
   * Used after a fresh upload where we already have the file in memory.
   */
  processFileFromBlob(file) {
    this.setProcessing();

    const fileType = this.fileType;
    const funcToCall =
      fileType === "STL"
        ? GlobalVariables.cad.importingSTL
        : fileType === "SVG"
          ? GlobalVariables.cad.importingSVG
          : fileType === "STEP"
            ? GlobalVariables.cad.importingSTEP
            : null;

    if (funcToCall === null) {
      this.alertingErrorHandler()(new Error(`Unknown file type: ${fileType}`));
      return;
    }

    funcToCall(file, this.getContext(), this.SVGwidth)
      .then((result) => {
        this.value = result;
        this.setReady(result);
        if (this.parentAP) {
          this.parentAP.setValue(result);
        }
        this.updateParentAPOptions();
      })
      .catch((err) => {
        this.alertingErrorHandler()(err);
      });
  }

  /**
   * Update the parent attachment point's options with current import metadata
   */
  updateParentAPPartSelectOptions() {
    if (this.parentAP && this.type === "partselect") {
      this.parentAP.options = {
        ...this.parentAP.options,
        partSelectType: true,
        inputAtom: this,
      };
    }
  }

  updateParentAPEdgeSelectOptions() {
    if (this.parentAP && this.type === "edgeselect") {
      this.parentAP.options = {
        ...this.parentAP.options,
        edgeSelectType: true,
        inputAtom: this,
      };
    }
  }

  updateParentAPFaceSelectOptions() {
    if (this.parentAP && this.type === "faceselect") {
      this.parentAP.options = {
        ...this.parentAP.options,
        faceSelectType: true,
        inputAtom: this,
      };
    }
  }

  updateParentAPOptions() {
    if (this.parentAP && this.type === "import") {
      this.parentAP.options = {
        ...this.parentAP.options,
        importType: true,
        importOptions: this.importOptions,
        fileName: this.fileName,
        fileType: this.fileType,
        SVGwidth: this.SVGwidth,
        inputAtom: this,
      };
    }
  }

  updateParentAPDropdownOptions() {
    if (this.parentAP && this.type === "dropdown") {
      this.parentAP.options = {
        ...this.parentAP.options,
        dropdownType: true,
        dropdownOptions: Array.isArray(this.options) ? [...this.options] : [],
        inputAtom: this,
      };
    }
  }

  /**
   * Projects saved before array Inputs had a real default hold 10 for them.
   * Replace a value that isn't an array with the defaults, unless something
   * is wired in. Returns true if it replaced one.
   */
  replaceStaleArrayValue() {
    const ap = this.parentAP;
    if (
      this.type !== "array" ||
      !ap ||
      ap.status !== Status.READY ||
      Array.isArray(ap.value) ||
      ap.connectors.length > 0
    ) {
      return false;
    }
    ap.defaultValue = [...this.options];
    ap.setValue([...this.options]);
    return true;
  }

  /**
   * Set an array Input's default values and send them downstream. A value
   * set from outside (wired in, or changed in the parent's panel) is kept.
   */
  setArrayDefaults(values) {
    const previous = Array.isArray(this.options)
      ? arrayDefaults(this.options)
      : [];
    this.options = arrayDefaults(values);
    if (!this.parentAP) return;
    this.parentAP.options = this.options;
    this.parentAP.defaultValue = [...this.options];
    const current = this.parentAP.getValue();
    const followsDefaults =
      !Array.isArray(current) ||
      JSON.stringify(arrayDefaults(current)) === JSON.stringify(previous);
    if (this.parentAP.connectors.length === 0 && followsDefaults) {
      this.parentAP.setValue([...this.options]);
    }
  }

  /**
   * The step this range Input's slider moves by: its Step when set, else the
   * finest decimal place of Min and Max (0 to 113.9 steps by 0.1).
   */
  rangeStep() {
    return rangeStep(
      this.min ?? DEFAULT_RANGE_MIN,
      this.max ?? DEFAULT_RANGE_MAX,
      this.step,
    );
  }

  /**
   * Helper method to update parent attachment point options with current min/max/step values
   */
  updateParentAPRangeOptions() {
    if (this.parentAP) {
      this.parentAP.options = {
        min: this.min,
        max: this.max,
        step: this.rangeStep(),
      };
    }
  }

  createInputParams(setInputChanged) {
    // Forward to super so it can register `setInputChanged`. We discard
    // its returned controls because Input builds a fully custom panel.
    super.createInputParams(setInputChanged);
    let inputParams = {};
    inputParams[this.uniqueID] = {
      type: "string",
      value: this.name,
      label: "Input Name",
      disabled: false,
      onChange: (newName) => {
        // Replace spaces and equation operator characters (-, +, *, /, %) with underscores
        // to prevent them from being mistaken as operators in equations
        let sanitizedName = newName.replace(/[\s\-+*/%]+/g, "_");
        sanitizedName = GlobalVariables.incrementVariableName(
          sanitizedName,
          this.parent,
          [this],
        );
        if (this.name !== sanitizedName) {
          if (!GlobalVariables.isUndoing && this.parent) {
            const oldName = this.name;
            GlobalVariables.pushUndoCommand(
              new ValueChangeCommand(
                this.uniqueID,
                this.parent,
                "inputName",
                oldName,
                (atom, val) => {
                  atom.name = val;
                  if (atom.parentAP) atom.parentAP.name = val;
                  if (typeof atom.setInputChanged === "function")
                    atom.setInputChanged(val);
                },
                `Rename input "${this.name}" → "${sanitizedName}"`,
              ),
            );
          }
          this.name = sanitizedName;
          this.parentAP.name = sanitizedName; // Update the attachment point name
          setInputChanged(sanitizedName);
        } else if (newName !== sanitizedName) {
          setInputChanged(sanitizedName);
        }
      },
    };
    inputParams[this.uniqueID + "type"] = {
      type: "select",
      value: this.type,
      label: "Input Type",
      disabled: false,
      options: [
        "number",
        "string",
        "dropdown",
        "geometry",
        "array",
        "boolean",
        "range",
        "point3d",
        "import",
        "partselect",
        "edgeselect",
        "faceselect",
      ],
      onChange: (newType) => {
        if (this.type !== newType) {
          if (!GlobalVariables.isUndoing && this.parent) {
            const oldState = {
              type: this.type,
              outputValueType: this.output.valueType,
              parentAPValueType: this.parentAP?.valueType,
              parentAPOptions: this.parentAP
                ? { ...this.parentAP.options }
                : {},
            };
            GlobalVariables.pushUndoCommand(
              new ValueChangeCommand(
                this.uniqueID,
                this.parent,
                "inputType",
                oldState,
                (atom, val) => {
                  atom.type = val.type;
                  if (atom.output) atom.output.valueType = val.outputValueType;
                  if (atom.parentAP) {
                    atom.parentAP.valueType = val.parentAPValueType;
                    atom.parentAP.options = val.parentAPOptions;
                  }
                  if (typeof atom.setInputChanged === "function")
                    atom.setInputChanged(val.type);
                },
                `Change input type to "${newType}"`,
              ),
            );
          }
          this.type = newType;
          // Import and select types output geometry
          const outputType =
            newType === "import" ||
            newType === "partselect" ||
            newType === "edgeselect" ||
            newType === "faceselect"
              ? "geometry"
              : newType;
          this.output.valueType = outputType;

          if (this.parentAP) {
            this.parentAP.valueType = outputType;
            if (newType === "import") {
              this.updateParentAPOptions();
            } else if (newType === "dropdown") {
              this.updateParentAPDropdownOptions();
              if (
                Array.isArray(this.options) &&
                this.options.length > 0 &&
                (this.value === 10 ||
                  this.value === null ||
                  this.value === undefined)
              ) {
                this.value = this.options[0];
                if (this.output) {
                  this.output.setReady(this.value);
                }
              }
            } else if (newType === "partselect") {
              this.updateParentAPPartSelectOptions();
            } else if (newType === "edgeselect") {
              this.updateParentAPEdgeSelectOptions();
            } else if (newType === "faceselect") {
              this.updateParentAPFaceSelectOptions();
            } else if (newType === "array") {
              this.setArrayDefaults(
                Array.isArray(this.options) ? this.options : [],
              );
            } else if (newType === "range") {
              this.updateParentAPRangeOptions();
            } else if (
              this.parentAP.options?.importType ||
              this.parentAP.options?.dropdownType ||
              this.parentAP.options?.partSelectType ||
              this.parentAP.options?.edgeSelectType ||
              this.parentAP.options?.faceSelectType
            ) {
              this.parentAP.options = {};
            }
          }
          if (typeof setInputChanged === "function") {
            setInputChanged(newType);
          }
          // Reset selection state when switching away from selection types
          if (newType !== "partselect") this.selectedLeafIndexes = [];
          if (newType !== "edgeselect") this.selectedEdgeData = {};
          if (newType !== "faceselect") this.selectedFaceData = {};
          this.upstreamPicks = undefined;
        }
      },
    };

    // If type is array, add a control to edit the default array values
    if (this.type === "array") {
      const defaultArr = Array.isArray(this.options) ? [...this.options] : [];
      inputParams[this.uniqueID + "arrayOptions"] = {
        type: "array",
        value: defaultArr,
        label: "Default Values",
        disabled: false,
        onChange: (val) => {
          const newArr = Array.isArray(val) ? [...val] : [];
          if (!GlobalVariables.isUndoing && this.parent) {
            const oldOptions = Array.isArray(this.options)
              ? [...this.options]
              : [];
            GlobalVariables.pushUndoCommand(
              new ValueChangeCommand(
                this.uniqueID,
                this.parent,
                "arrayOptions",
                oldOptions,
                (atom, oldVal) => {
                  atom.setArrayDefaults(oldVal);
                  if (typeof atom.setInputChanged === "function")
                    atom.setInputChanged(oldVal);
                },
                `Change array default values`,
              ),
            );
          }
          this.setArrayDefaults(newArr);
          this.setInputChanged(newArr);
        },
      };
    }

    // If type is dropdown, add a multiline editor for the valid options list.
    if (this.type === "dropdown") {
      const dropdownOptionsText = Array.isArray(this.options)
        ? this.options.join("\n")
        : "";
      inputParams[this.uniqueID + "dropdownOptions"] = {
        type: "string",
        value: dropdownOptionsText,
        label: "Dropdown Options",
        disabled: false,
        multiline: true,
        rows: 5,
        onChange: (value) => {
          const newOptions = String(value)
            .split(/\r?\n/)
            .map((option) => option.trim())
            .filter((option) => option.length > 0);
          if (!GlobalVariables.isUndoing && this.parent) {
            const oldOptions = Array.isArray(this.options)
              ? [...this.options]
              : [];
            GlobalVariables.pushUndoCommand(
              new ValueChangeCommand(
                this.uniqueID,
                this.parent,
                "dropdownOptions",
                oldOptions,
                (atom, oldVal) => {
                  atom.options = Array.isArray(oldVal) ? [...oldVal] : [];
                  atom.updateParentAPDropdownOptions();
                  if (typeof atom.setInputChanged === "function")
                    atom.setInputChanged(oldVal);
                },
                `Change dropdown options`,
              ),
            );
          }
          this.options = newOptions;
          if (
            newOptions.length > 0 &&
            (this.value === 10 ||
              this.value === null ||
              this.value === undefined)
          ) {
            this.value = newOptions[0];
            if (this.output) {
              this.output.setReady(this.value);
            }
          }
          this.updateParentAPDropdownOptions();
          this.setInputChanged(newOptions);
        },
      };
    }

    // If type is range, add controls for min and max values
    if (this.type === "range") {
      // Initialize min/max if not set
      if (this.min === undefined) {
        this.min = DEFAULT_RANGE_MIN;
      }
      if (this.max === undefined) {
        this.max = DEFAULT_RANGE_MAX;
      }

      inputParams[this.uniqueID + "rangeMin"] = {
        type: "number",
        value: this.min,
        label: "Min Value",
        disabled: false,
        onChange: (val) => {
          if (!GlobalVariables.isUndoing && this.parent) {
            const oldMin = this.min;
            GlobalVariables.pushUndoCommand(
              new ValueChangeCommand(
                this.uniqueID,
                this.parent,
                "rangeMin",
                oldMin,
                (atom, oldVal) => {
                  atom.min = oldVal;
                  atom.updateParentAPRangeOptions();
                  if (typeof atom.setInputChanged === "function")
                    atom.setInputChanged(oldVal);
                },
                `Change min value`,
              ),
            );
          }
          this.min = val;
          this.updateParentAPRangeOptions();
          this.setInputChanged(val);
        },
      };

      inputParams[this.uniqueID + "rangeMax"] = {
        type: "number",
        value: this.max,
        label: "Max Value",
        disabled: false,
        onChange: (val) => {
          if (!GlobalVariables.isUndoing && this.parent) {
            const oldMax = this.max;
            GlobalVariables.pushUndoCommand(
              new ValueChangeCommand(
                this.uniqueID,
                this.parent,
                "rangeMax",
                oldMax,
                (atom, oldVal) => {
                  atom.max = oldVal;
                  atom.updateParentAPRangeOptions();
                  if (typeof atom.setInputChanged === "function")
                    atom.setInputChanged(oldVal);
                },
                `Change max value`,
              ),
            );
          }
          this.max = val;
          this.updateParentAPRangeOptions();
          this.setInputChanged(val);
        },
      };

      // Shows the step in use. Until one is set, that follows the decimals
      // of Min and Max; 0 or an empty field goes back to that.
      inputParams[this.uniqueID + "rangeStep"] = {
        type: "number",
        value: this.rangeStep(),
        label: "Step",
        disabled: false,
        onChange: (val) => {
          const newStep = validStep(val);
          if (
            newStep !== this.step &&
            !GlobalVariables.isUndoing &&
            this.parent
          ) {
            const oldStep = this.step;
            GlobalVariables.pushUndoCommand(
              new ValueChangeCommand(
                this.uniqueID,
                this.parent,
                "rangeStep",
                oldStep,
                (atom, oldVal) => {
                  atom.step = oldVal;
                  atom.updateParentAPRangeOptions();
                  if (typeof atom.setInputChanged === "function")
                    atom.setInputChanged(oldVal);
                },
                `Change step`,
              ),
            );
          }
          this.step = newStep;
          this.updateParentAPRangeOptions();
          this.setInputChanged(val);
        },
      };
    }

    // If type is import, add controls for file upload
    if (this.type === "import") {
      const selectedImportType = this.importOptions.includes(this.fileType)
        ? this.fileType
        : this.importOptions[this.importIndex] || this.importOptions[0];

      this.importIndex = this.importOptions.indexOf(selectedImportType);

      if (this.fileName === null) {
        inputParams[this.uniqueID + "file_ops"] = {
          type: "select",
          value: selectedImportType,
          options: this.importOptions,
          label: "File Type",
          onChange: (value) => {
            if (!value) {
              value = this.importOptions[0];
            }
            this.fileType = value;
            this.importIndex = this.importOptions.indexOf(value);
          },
        };
        inputParams[this.uniqueID + "Load File"] = {
          type: "button",
          label: "Load File",
          onClick: () => {
            this.loadFile(
              this.importOptions[this.importIndex],
              this.setInputChanged,
            );
          },
        };
      } else {
        // File is loaded, show SVG width control if applicable
        if (this.fileType === "SVG") {
          inputParams[this.uniqueID + "Width"] = {
            type: "number",
            value: this.SVGwidth,
            label: "Width",
            step: 1,
            onChange: (value) => {
              if (!GlobalVariables.isUndoing && this.parent) {
                const oldWidth = this.SVGwidth;
                GlobalVariables.pushUndoCommand(
                  new ValueChangeCommand(
                    this.uniqueID,
                    this.parent,
                    "SVGwidth",
                    oldWidth,
                    (atom, oldVal) => {
                      atom.SVGwidth = oldVal;
                      atom.loadAndPropagate();
                    },
                    `Change SVG width`,
                  ),
                );
              }
              this.SVGwidth = value;
              this.loadAndPropagate();
            },
          };
        }
      }
      inputParams[this.uniqueID + "file_info"] = {
        type: "string",
        label: `Loaded File`,
        value: `${this.fileName}`,
        onRemove: () => {
          this.deleteFile();
        },
      };
    }

    return inputParams;
  }

  /**
   * Returns the current value being output
   */
  getOutput() {
    return this.output.getValue();
  }

  /**
   * Add the input Type choice to the object which is saved for this molecule
   */
  serialize(offset = { x: 0, y: 0 }) {
    var superSerialObject = super.serialize(offset);

    //Write the current color selection to the serialized object
    superSerialObject.type = this.type;
    superSerialObject.options = this.options;

    // Save range min/max, and step once one is set, if type is range
    if (this.type === "range") {
      superSerialObject.min = this.min;
      superSerialObject.max = this.max;
      if (this.step !== undefined) superSerialObject.step = this.step;
    }

    // Save point coordinates if type is  point3d
    if (this.type === "point3d") {
      superSerialObject.pointValue = this.pointValue;
    }

    // Save import-related properties if type is import
    if (this.type === "import") {
      superSerialObject.fileName = this.fileName;
      superSerialObject.fileSha = this.fileSha;
      superSerialObject.fileType = this.fileType;
      superSerialObject.repoOwner = this.repoOwner;
      superSerialObject.repoName = this.repoName;
      superSerialObject.SVGwidth = this.SVGwidth;
    }

    const property = PICKS[this.type];
    if (property) {
      superSerialObject[property] = this[property];
      // The shape came with other picks. Save those too, so that they don't
      // replace these when it arrives after loading.
      if (
        this.upstreamPicks &&
        !samePicks(this[property], this.upstreamPicks)
      ) {
        superSerialObject.upstreamPicks = this.upstreamPicks;
      }
    }

    return superSerialObject;
  }
}
