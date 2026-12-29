import { parse } from "mathjs";
import GlobalVariables from "../js/globalvariables.js";
import { ValueChangeCommand } from "../js/undoCommands.js";
import AttachmentPoint from "./attachmentpoint";
import { ObservableEntity, Status } from "./observableEntity.js";
import { getPredictedAtoms } from "../js/atomPrediction.js";
import { checkAtomGeometry } from "../js/geometryCheck.js";
import { combinationsOf, numbersIn } from "../js/arrayInputs.js";
import { assemblyOf } from "../worker/util";
import {
  computedWithoutMissingShapes,
  rebuildMissingShape,
} from "../js/missingShapes.js";
import { rangeStep } from "../js/rangeSlider.js";
import {
  MAX_SAVED_VALUE_LENGTH,
  noteDroppedValue,
} from "../js/savedValueLimit.js";
import {
  EQUATION_UNIT_WORDS,
  equationUnitFactor,
  unitsContextOf,
} from "../js/units.js";
import React from "react";

/*THREEJS*/
import * as THREE from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";

// Make this an enum once we're using typescript
const AlertType = Object.freeze({
  ERROR: "error",
  WARNING: "warning",
  INFO: "info",
  NONE: "none",
});

const labelViewport = new THREE.Vector2();
const labelPoint = new THREE.Vector3();

/** World units per screen pixel at an object's position, for the camera. */
function labelWorldPerPixel(renderer, camera, object) {
  renderer.getSize(labelViewport);
  if (!labelViewport.y) return 0;
  if (camera.isOrthographicCamera) {
    return (camera.top - camera.bottom) / camera.zoom / labelViewport.y;
  }
  const distance = camera.position.distanceTo(
    object.getWorldPosition(labelPoint),
  );
  const viewHeight =
    (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) /
    camera.zoom;
  return viewHeight / labelViewport.y;
}

/**
 * A label line's direction and length on screen, in pixels.
 * @returns {{dx: number, dy: number, length: number}}
 */
function labelLineOnScreen(renderer, camera, object, start, end) {
  renderer.getSize(labelViewport);
  const a = object.parent
    ? object.parent.localToWorld(start.clone())
    : start.clone();
  const b = object.parent
    ? object.parent.localToWorld(end.clone())
    : end.clone();
  a.project(camera);
  b.project(camera);
  const dx = ((b.x - a.x) * labelViewport.x) / 2;
  const dy = ((b.y - a.y) * labelViewport.y) / 2;
  return { dx, dy, length: Math.hypot(dx, dy) };
}

/**
 * This class is the prototype for all atoms.
 */
export default class Atom extends ObservableEntity {
  static SELECTED_COLOR = "#484848";
  static DEFAULT_COLOR = "#F3EFEF";
  // Distinct from UPSTREAM_ERROR's yellow
  static WARNING_COLOR = "#f28c28";
  // What a save stores in place of a geometry input's value: shapes aren't
  // saved. It isn't a value.
  static GEOMETRY_PLACEHOLDER = "__GEOMETRY_INPUT__";

  static statusAsColor(status, selected = false) {
    if (selected) {
      return Atom.SELECTED_COLOR;
    }
    switch (status) {
      case Status.DISABLED:
        return "#b3b2b3ff"; // light-Grey
      case Status.WAITING:
        return "#6bcfd6"; // light-blue
      case Status.PROCESSING:
        return "blue";
      case Status.ERROR:
        return "red";
      case Status.UPSTREAM_ERROR:
        return "#eed202";
      case Status.READY:
        return Atom.DEFAULT_COLOR;
    }
  }

  /**
   * The constructor function.
   * @param {object} values An array of values passed in which will be assigned to the class as this.x
   */
  constructor(values) {
    super();
    //Setup default values
    /**
     * An array of all of the input attachment points connected to this atom
     * @type {array}
     */
    this.inputs = [];
    /**
     * This atom's output attachment point if it has one
     * @type {object}
     */
    this.output = null;
    /**
     * This atom's unique ID. Often overwritten later when loading
     * @type {number}
     */
    this.uniqueID = values?.uniqueID || GlobalVariables.generateUniqueID();

    /**
     * A description of this atom
     * @type {string}
     */
    this.description = "none";
    /**
     * The X cordinate of this atom
     * @type {number}
     */
    this.x = 0;
    /**
     * The Y cordinate of this atom
     * @type {number}
     */
    this.y = 0;
    /**
     * This atom's radius as displayed on the screen is 1/72 width
     * @type {number}
     */
    this.radius = 1 / 60;

    /**
     * A flag to indicate if this atom is currently selected
     * @type {boolean}
     */
    this.selected = false;
    /**
     * This atom's current color
     * @type {string}
     */
    this.color = "#F3EFEF";
    /**
     * This atom's name
     * @type {string}
     */
    this.name = "name0";

    /**
     * A flag to indicate if this atom is currently being dragged on the screen.
     * @type {boolean}
     */
    this.isMoving = false;
    /**
     * A flag to indicate if we are hovering over this atom.
     * @type {boolean}
     */
    this.showHover = false;
    /**
     * A message displayed next to the atom. Set the type and the message to display the alert. Cleared each time the output is regenerated.
     * @type {object}
     */
    this.alert = {
      type: AlertType.NONE,
      message: "",
    };

    this.context = undefined;

    /**
     * An object that stores threeJS geometry and material to be rendered.
     * @type {object}
     */
    this.nonReplicadGeom = {
      geometry: [],
      material: null,
      hideMainMesh: false, // whether to hide the main mesh when rendering this geometry (used for gcode visualization)
    };

    this.subscribe(this.selfSubscriber.bind(this), "self-clear-alert");
  }

  selfSubscriber() {
    const status = this.getState().status;
    if (status != Status.ERROR) {
      this.alert = {
        type: AlertType.NONE,
        message: "",
      };
    }
    if (status == Status.READY && this.selected && this.ownsDisplay()) {
      // if status just became ready and we're selected, update the render
      this.sendToRender();
    }
  }

  /**
   * Whether this atom may push its value to the 3D view when it becomes ready.
   *
   * Several atoms can be selected at once (ctrl-click, box select), and during
   * a recompute each of them used to re-render as it finished, so whichever
   * finished last took over the viewport. The atom that most recently sent
   * itself to the foreground owns the display; other selected atoms in the
   * same project defer to it while it stays selected.
   */
  ownsDisplay() {
    const owner = GlobalVariables.displayedAtom;
    if (!owner || owner === this || !owner.selected) {
      return true;
    }
    const ownerProject = owner.getContext?.()?.project;
    return ownerProject !== this.getContext().project;
  }

  /**
   * Gets the context of this atom for passing to the worker functions.
   * See RequestContext type defined in geometryProvider.ts
   *
   * The project is looked up on every call: the top-level molecule's uniqueID
   * changes when a project loads into it, and an atom can move to a new parent.
   * A context kept from before then points the worker at another project's
   * cache, so lookups fail with "not found in cache".
   */
  getContext() {
    let curr = this;
    while (curr.parent) {
      curr = curr.parent;
    }
    if (this.context?.project !== curr.uniqueID) {
      this.context = { project: curr.uniqueID };
    }
    return this.context;
  }

  /**
   * Applies each of the passed values to this as this.x
   * @param {object} values - A list of values to set
   * @param {object} backCompatInputNames - A mapping of current input names to old input names for backwards compatibility when loading old saves. Format is {currentName: [oldName1, oldName2, ...]}
   */
  setValues(values, backCompatInputNames = {}) {
    //Assign the object to have the passed in values

    for (var key in values) {
      this[key] = values[key];
    }

    if (typeof this.ioValues !== "undefined") {
      // this.inputs is set by current version of this atom's code.

      this.inputs.forEach((ap) => {
        if (ap.name in backCompatInputNames) {
          ap.oldNames = backCompatInputNames[ap.name];
        }

        //Find the matching IO and set it to be the saved value
        const matchingSavedVal = this.ioValues?.find(
          (savedVal) =>
            savedVal.name === ap.name || ap.oldNames?.includes(savedVal.name),
        );
        // A save leaves GEOMETRY_PLACEHOLDER in place of a geometry input's
        // value. It isn't one, so the input stays empty, as it was before the
        // save. (Loaded as text, a Readme added it to the project's README.)
        const isPlaceholder =
          matchingSavedVal?.ioValue === Atom.GEOMETRY_PLACEHOLDER &&
          !this.keepsGeometryPlaceholder();

        if (matchingSavedVal && ap.type == "input" && !isPlaceholder) {
          ap.value = matchingSavedVal.ioValue;
          if (
            "currentEquation" in matchingSavedVal &&
            !Number.isFinite(Number(matchingSavedVal.currentEquation))
          ) {
            // only load currentEquation if it exists and isn't a numeric literal
            ap.currentEquation = matchingSavedVal.currentEquation;
          }
        }
      });
    }
  }

  /**
   * Whether a saved GEOMETRY_PLACEHOLDER is loaded back into a geometry input
   * as its value. Only Code atoms read it (see Code).
   * @returns {boolean}
   */
  keepsGeometryPlaceholder() {
    return false;
  }

  /**
   * Draws the atom on the screen
   */
  draw(drawType) {
    this.radius = GlobalVariables.atomSize;
    let xInPixels = GlobalVariables.widthToPixels(this.x);
    let yInPixels = GlobalVariables.heightToPixels(this.y);
    let radiusInPixels = GlobalVariables.widthToPixels(this.radius);

    this.inputs.forEach((child) => {
      child.draw();
    });

    GlobalVariables.c.beginPath();
    GlobalVariables.c.font = GlobalVariables.canvasFont;

    this.color = Atom.statusAsColor(this.getState().status, this.selected);
    // Ready but with a warning (or, for a molecule, broken geometry inside)
    if (
      !this.selected &&
      this.getState().status == Status.READY &&
      (this.alert.type == AlertType.WARNING || this.geometryWarning())
    ) {
      this.color = Atom.WARNING_COLOR;
    }
    GlobalVariables.c.fillStyle = this.color;
    GlobalVariables.c.strokeStyle = Atom.SELECTED_COLOR;
    let strokeColor = this.selected ? Atom.DEFAULT_COLOR : Atom.SELECTED_COLOR;

    GlobalVariables.c.beginPath();
    if (drawType == "rect") {
      GlobalVariables.c.rect(
        xInPixels - radiusInPixels * 1.25,
        yInPixels - this.height / 1.5,
        2.5 * radiusInPixels,
        this.height * 1.25,
      );
    } else if (drawType == "square") {
      GlobalVariables.c.rect(
        xInPixels - radiusInPixels,
        yInPixels - radiusInPixels,
        2 * radiusInPixels,
        2 * radiusInPixels,
      );
    } else {
      GlobalVariables.c.arc(
        xInPixels,
        yInPixels,
        radiusInPixels,
        0,
        Math.PI * 2,
        false,
      );
    }
    GlobalVariables.c.textAlign = "start";
    GlobalVariables.c.fill();
    GlobalVariables.c.strokeStyle = strokeColor;
    GlobalVariables.c.fillStyle = "white";
    GlobalVariables.c.stroke();
    GlobalVariables.c.closePath();

    GlobalVariables.c.beginPath();
    GlobalVariables.c.textAlign = "start";
    GlobalVariables.c.fillText(
      this.name,
      xInPixels + radiusInPixels,
      yInPixels - radiusInPixels,
    );
    GlobalVariables.c.fill();
    GlobalVariables.c.strokeStyle = strokeColor;
    GlobalVariables.c.lineWidth = 1;
    GlobalVariables.c.stroke();
    GlobalVariables.c.closePath();

    const geometryWarning = this.geometryWarning();

    if (this.showHover) {
      // A molecule shows the warning of something inside it
      const alert =
        this.alert.type == AlertType.NONE && geometryWarning
          ? { type: AlertType.WARNING, message: geometryWarning }
          : this.alert;
      if (alert.type != AlertType.NONE) {
        this.color = "red";
        let prefix = "ERROR: ";
        switch (alert.type) {
          case AlertType.WARNING:
            prefix = "WARNING: ";
            this.color = Atom.WARNING_COLOR;
            break;
          case AlertType.INFO:
            prefix = "INFO: ";
            this.color = Atom.DEFAULT_COLOR;
            break;
        }

        // Wrap text to maximum width
        const fullMessage = prefix + alert.message;
        const maxWidth = 300; // Maximum width in pixels
        const padding = 20;
        const lineHeight = parseInt(GlobalVariables.c.font) + 4;

        // Helper function to wrap text
        const wrapText = (text, maxPixelWidth) => {
          const lines = [];
          const words = text.split(" ");
          let currentLine = "";

          for (let word of words) {
            const testLine = currentLine ? currentLine + " " + word : word;
            const lineWidth = GlobalVariables.c.measureText(testLine).width;

            if (lineWidth > maxPixelWidth && currentLine) {
              lines.push(currentLine);
              currentLine = word;
            } else {
              currentLine = testLine;
            }
          }
          if (currentLine) {
            lines.push(currentLine);
          }

          return lines;
        };

        const wrappedLines = wrapText(fullMessage, maxWidth);
        const boxHeight = -(wrappedLines.length * lineHeight + padding);

        // Draw Alert block
        GlobalVariables.c.beginPath();
        GlobalVariables.c.fillStyle = this.color;
        GlobalVariables.c.rect(
          xInPixels + radiusInPixels - padding / 2,
          yInPixels - radiusInPixels + padding / 2,
          maxWidth + padding,
          boxHeight,
        );
        GlobalVariables.c.fill();
        GlobalVariables.c.strokeStyle = "black";
        GlobalVariables.c.lineWidth = 1;
        GlobalVariables.c.stroke();
        GlobalVariables.c.closePath();

        // Draw wrapped text lines
        GlobalVariables.c.beginPath();
        GlobalVariables.c.fillStyle = "black";
        wrappedLines.forEach((line, index) => {
          GlobalVariables.c.fillText(
            line,
            xInPixels + radiusInPixels,
            yInPixels - radiusInPixels + index * lineHeight + boxHeight / 2,
          );
        });
        GlobalVariables.c.closePath();
      }
    }
  }

  /**
   * Register this.onUpstreamChange as a subscriber to all inputs. If there are
   * more than zero inputs call back onUpstreamChange once after all inputs
   * are added and return True. Returns False if there were no inputs, and
   * therefore onUpstreamChange wasn't called.
   */
  _subscribeToInputs() {
    this.inputs.forEach((input) => {
      input.subscribe(
        () => {
          this.onUpstreamChange();
        },
        this.uniqueID,
        false, // Force no immediate callback
      );
    });
    if (this.inputs.length > 0) {
      this.onUpstreamChange();
      return true;
    }
    return false;
  }

  _addIOWithoutSubscribing(
    name,
    valueType,
    defaultValue = undefined,
    type = "input",
    options = {},
  ) {
    const prior = this.inputs.find((o) => o.name === name && o.type === type);
    if (prior == undefined) {
      var offset;
      if (type == "input") {
        offset = -1 * this.scaledRadius;
      } else {
        offset = this.scaledRadius;
      }
      var newAp = new AttachmentPoint({
        parentMolecule: this,
        defaultOffsetX: offset,
        defaultOffsetY: 0,
        type: type,
        valueType: valueType,
        name: name,
        value: defaultValue,
        defaultValue: defaultValue,
        uniqueID: GlobalVariables.generateUniqueID(),
        atomType: "AttachmentPoint",
        options: options,
      });
      if (type == "input") {
        this.inputs.push(newAp);
      } else {
        this.output = newAp;
      }
      return newAp;
    } else {
      return prior;
    }
  }

  /**
   * Add multiple IOs to this atom. Doesn't subscribe until all IOs have been added.
   *
   * ioList should be a list of {name: "inputName", valueType: "number"|"geometry", defaultValue: 0|undefined, type: "output"|undefined}
   */
  addAllIOs(ioList) {
    ioList.forEach((io) => {
      this._addIOWithoutSubscribing(
        io.name,
        io.valueType,
        io.defaultValue,
        io.type,
      );
    });
    this._subscribeToInputs();
  }

  /**
   * Adds a new attachment point to this atom
   * @param {string} name - The name of the new attachment point
   * @param {string} valueType - Describes the type of value the input is expecting options are number, geometry, array
   * @param {object} defaultValue - The default value to be used when the value is not yet set
   * @param {string} type - Default is "input", may be overwritten to "output"
   */
  //type, name, target, valueType, defaultValue, ready, primary = false)
  addIO(name, valueType, defaultValue = undefined, type = "input") {
    const io = this._addIOWithoutSubscribing(
      name,
      valueType,
      defaultValue,
      type,
    );
    this._subscribeToInputs();
    return io;
  }

  /**
   * Removes an attachment point from an atom.
   * @param {boolean} type - The type of the IO (input or output).
   * @param {string} name - The name of the new attachment point.
   * @param {object} target - The attom which the attachment point is attached to. Should
   * @param {object} silent - Should any connected atoms be informed of the change
   */
  removeIO(type, name, target, silent = false) {
    //Remove the target IO attachment point
    target.inputs.forEach((input) => {
      if (input.name == name && input.type == type) {
        target.inputs.splice(target.inputs.indexOf(input), 1);
        input.unsubscribe(this.uniqueID);
        input.deleteSelf(silent);
      }
    });
  }

  /**
   * Returns an error handler function usable with Promise.catch.
   * Prints the stack trace of a thrown error in the console and sets
   * an alert on this atom with the message of the error.
   * @returns
   */
  alertingErrorHandler() {
    return (err) => {
      console.error("Error in atom: " + this.getAtomPath());
      console.error(err);
      this.setError(err || "Unknown error occurred");
    };
  }

  /**
   * Set a warning alert on this atom. Indicates an issue but that
   * processing will continue.
   */
  setWarning(message) {
    this.alert = { type: AlertType.WARNING, message: String(message) };
  }

  /** Set an informational alert on this atom */
  setInfo(message) {
    this.alert = { type: AlertType.INFO, message: String(message) };
  }

  /**
   * Clears the alert message attached to this atom.
   */
  clearAlert() {
    this.color = Atom.DEFAULT_COLOR;
    this.alert = { type: AlertType.NONE, message: "" };
  }

  /**
   * Flags this atom's output as broken geometry (see js/geometryCheck.js).
   * Like other alerts it clears when the atom computes again.
   */
  setGeometryWarning(message) {
    this.alert = { type: AlertType.WARNING, message, geometry: true };
  }

  /**
   * The broken geometry warning to show on this atom, or null. Molecules
   * override this to report one from inside them.
   */
  geometryWarning() {
    return this.alert.type == AlertType.WARNING && this.alert.geometry
      ? this.alert.message
      : null;
  }

  /**
   * Delineates bounds for selection box.
   */
  selectBox(x, y, xEnd, yEnd) {
    let xIn = Math.min(x, xEnd);
    let xOut = Math.max(x, xEnd);
    let yIn = Math.min(y, yEnd);
    let yOut = Math.max(y, yEnd);
    let xInPixels = GlobalVariables.widthToPixels(this.x);
    let yInPixels = GlobalVariables.heightToPixels(this.y);
    if (xInPixels >= xIn && xInPixels <= xOut) {
      if (yInPixels >= yIn && yInPixels <= yOut) {
        //this.isMoving = true
        this.selected = true;
      }
    }
  }

  /**
   * The atoms this atom needs computed before it can compute: the sources
   * wired into its inputs, and the Inputs and Constants its inputs use by name
   * (which can be in any molecule around this one). Atoms that use more than
   * that, such as molecules, add to this. See js/demand.js.
   * @returns {object[]}
   */
  demandedDependencies() {
    const sources = [];
    for (const input of this.inputs) {
      for (const connector of input.connectors ?? []) {
        // attachmentPoint1 is the output (upstream), attachmentPoint2 is the input (this atom)
        const source = connector.attachmentPoint1?.parentMolecule;
        if (source && source !== this) sources.push(source);
      }
      input._nameSubscribedAtoms?.forEach((named) => {
        if (named !== this) sources.push(named);
      });
    }
    return sources;
  }

  /**
   * Enable this atom and everything it needs (demandedDependencies), which
   * enable what they need in turn.
   *
   * Returns a boolean indicating if the atom became enabled (true) or was already enabled (false).
   */
  enable() {
    // This atom is already enabled - this call is therefore a no-op. Return false.
    if (this.isEnabled()) {
      return false;
    }
    // Out of disabled first, so news from the sources switched on below reaches this atom
    this.setWaiting();
    for (const source of this.demandedDependencies()) {
      source.enable();
    }
    // A source that was already computed, or one that settled while it was
    // switched on without passing that on here, sends no news. Check the
    // inputs now, unless news that arrived already started a compute.
    if (this.status === Status.WAITING) {
      this.onUpstreamChange();
    }
    return true;
  }

  /**
   * Before checking the inputs, switch on anything this atom needs that is
   * deferred: a source wired in or used by name after this atom was switched
   * on. Returns true if a source that settled at once already ran
   * onUpstreamChange again, leaving the caller nothing to do.
   */
  pullDeferredSources() {
    const checks = this._upstreamChecks;
    let pulled = false;
    for (const source of this.demandedDependencies()) {
      if (source.status === Status.DISABLED && source.enable()) {
        pulled = true;
      }
    }
    return pulled && this._upstreamChecks !== checks;
  }

  /**
   * Stop computing this atom until something needs it again (see
   * js/demand.js). It keeps its last result but stops following changes
   * upstream; enable() computes it afresh.
   */
  defer() {
    if (!this.isEnabled()) return;
    // Discard any compute still in flight, so it can't make this atom READY
    this._computeGeneration = (this._computeGeneration || 0) + 1;
    this.setStatus(Status.DISABLED, this.value);
  }

  disable() {
    // TODO(tristan): do something clever about preserving value for cases
    // where we'll be re-enabled.
    // Discard any compute still in flight, so it can't flip this atom back to
    // READY after it was disabled. enable() recomputes from fresh inputs.
    this._computeGeneration = (this._computeGeneration || 0) + 1;
    this.setDisabled(false);
  }

  /**
   * Check if this atom is currently enabled (not in DISABLED status)
   * @returns {boolean} true if enabled, false if disabled
   */
  isEnabled() {
    return this.status !== Status.DISABLED;
  }

  /** Whether a point on the canvas, in pixels, is on this atom. */
  isUnder(x, y) {
    return (
      GlobalVariables.distBetweenPoints(
        x,
        GlobalVariables.widthToPixels(this.x),
        y,
        GlobalVariables.heightToPixels(this.y),
      ) < GlobalVariables.widthToPixels(this.radius)
    );
  }

  /**
   * Set the atom's response to a mouse click. This usually means selecting the atom and displaying it's contents in 3D
   * @param {number} x - The X coordinate of the click
   * @param {number} y - The Y coordinate of the click
   * @param {boolean} clickProcessed - A flag to indicate if the click has already been processed
   */
  clickDown(x, y, clickProcessed) {
    let atomSelected;
    //If none of the inputs processed the click see if the atom should, if not clicked, then deselected
    if (!clickProcessed && this.isUnder(x, y)) {
      this.isMoving = !GlobalVariables.readOnlyReason;
      this.selected = true;
      atomSelected = this;
      this.sendToRender();
    }
    //Deselect this if it wasn't clicked on, unless control is held
    else if (!GlobalVariables.ctrlDown) {
      this.selected = false;
    }
    //Returns true if something was done with the click
    this.inputs.forEach((child) => {
      if (child.clickDown(x, y, clickProcessed) == true) {
        clickProcessed = true;
      }
    });
    if (this.output && !atomSelected) {
      if (this.output.clickDown(x, y, clickProcessed) == true) {
        clickProcessed = true;
      }
    }

    return atomSelected;
  }

  /**
   * Set the atom's response to a mouse double click. By default this isn't to do anything other than mark the double click as handled.
   * @param {number} x - The X cordinate of the click
   * @param {number} y - The Y cordinate of the click
   */
  doubleClick(x, y) {
    //returns true if something was done with the click
    return this.isUnder(x, y);
  }

  /**
   * Set the atom's response to a mouse click up. If the atom is moving this makes it stop moving.
   * @param {number} x - The X cordinate of the click
   * @param {number} y - The Y cordinate of the click
   */
  clickUp(x, y) {
    this.isMoving = false;

    this.inputs.forEach((child) => {
      child.clickUp(x, y);
    });
    if (this.output) {
      this.output.clickUp(x, y);
    }
  }

  /**
   * Handle change in position of the mouse. If this atom is currently being moved it's position will be
   * dragged along with the mouse.
   * Also forwards the mouse move event to children of this atom so they can react if needed.
   * @param {number} x - The X cordinate of the click
   * @param {number} y - The Y cordinate of the click
   */
  mouseMove(x, y) {
    // Before any move, as it was drawn
    const isUnder = this.isUnder(x, y);
    if (this.isMoving == true) {
      const [wasX, wasY] = [this.x, this.y];
      if (this.atomType == "Input") {
        // Input atoms are locked to the left side, only update y position
        this.y = GlobalVariables.pixelsToHeight(y);
      } else {
        this.x = GlobalVariables.pixelsToWidth(x);
        this.y = GlobalVariables.pixelsToHeight(y);
      }
      if (this.x !== wasX || this.y !== wasY) {
        /**
         * The user has dragged this atom, so the AI agent's automatic layout
         * leaves it where they put it. Not saved.
         * @type {boolean}
         */
        this.movedByHand = true;
      }
    }

    this.inputs.forEach((child) => {
      child.mouseMove(x, y);
    });
    if (this.output) {
      this.output.mouseMove(x, y);
    }

    this.showHover = isUnder;
  }

  /**
   * Set the atom's response to a key press. Is used to delete the atom if it is selected.
   * @param {string} key - The key which has been pressed.
   */
  keyPress(key) {
    this.inputs.forEach((child) => {
      child.keyPress(key);
    });
  }

  /**
   * Delete this atom. Silent prevents it from telling its neighbors
   */
  deleteNode(backgroundClickAfter = true, deletePath = true, silent = false) {
    // Dispose of label geometries to free GPU memory
    this.disposeLabelGeometry();

    this.inputs.forEach((input) => {
      input.unsubscribe(this.uniqueID);
      input.deleteSelf(silent);
    });
    if (this.output) {
      this.output.deleteSelf(silent);
    }

    this.parent.nodesOnTheScreen.splice(
      this.parent.nodesOnTheScreen.indexOf(this),
      1,
    );
  }

  /**
   * Delete this atom because the user deleted it. Atoms that uploaded a file to
   * the project's repository delete it here. deleteNode also removes atoms that
   * are being moved, reloaded, or undone, so it must never delete files.
   */
  deleteByUser() {
    this.deleteNode();
  }

  /**
   * UI rendering update. Runs with each frame to draw the atom.
   */
  update() {
    this.inputs.forEach((child) => {
      child.update();
    });
    if (this.output) {
      this.output.update();
    }

    this.draw();
  }

  /**
   * Helper method to safely add a value to a serialized object.
   * Prevents accidentally serializing large objects or geometry data.
   * @param {object} target - The object to add the value to
   * @param {string} key - The property name
   * @param {any} value - The value to add
   * @param {string} atomName - Name of the atom for logging
   * @returns {boolean} - True if value was added, false if skipped
   */
  static safeSerializeValue(target, key, value, atomName = "unknown") {
    // Skip null/undefined
    if (value === null || value === undefined) {
      return false;
    }

    // Skip geometry objects
    if (
      typeof value === "object" &&
      value !== null &&
      (value.geometry || value.geometryType || value.tags)
    ) {
      console.warn(
        `Skipping serialization of geometry object for ${atomName}.${key}`,
      );
      return false;
    }

    // Check string size
    if (typeof value === "string" && value.length > MAX_SAVED_VALUE_LENGTH) {
      noteDroppedValue(atomName, key, value.length);
      return false;
    }

    // Check object size when stringified
    if (typeof value === "object" && value !== null) {
      try {
        const stringified = JSON.stringify(value);
        if (stringified.length > MAX_SAVED_VALUE_LENGTH) {
          noteDroppedValue(atomName, key, stringified.length);
          return false;
        }
      } catch (e) {
        console.warn(
          `Skipping serialization of non-serializable object for ${atomName}.${key}:`,
          e.message,
        );
        return false;
      }
    }

    // Value is safe to add
    target[key] = value;
    return true;
  }

  /**
   * Create an object containing the information about this atom that we want to save.
   */
  serialize(offset = { x: 0, y: 0 }) {
    //Offsets are used to make copy and pasted atoms move over a little bit
    var ioValues = [];
    this.inputs.forEach((ap) => {
      // Skip geometry outputs entirely
      if (ap.valueType === "geometry") {
        if (ap.type !== "input") {
          // Skip non-input geometry
          return;
        } else {
          // For geometry inputs, serialize a placeholder. Inputs of the
          // oldest Code atoms (//Inputs:[a, b]) all count as geometry, so
          // keep a number typed into one rather than losing it on save.
          // (Strings aren't kept: they may be stale geometry IDs.)
          const value = ap.getValue();
          const keepNumber =
            typeof value === "number" && Number.isFinite(value);
          ioValues.push({
            name: ap.name,
            ioValue: keepNumber ? value : Atom.GEOMETRY_PLACEHOLDER,
          });
          return;
        }
      }
      // Handle array values
      if (ap.valueType === "array" && Array.isArray(ap.getValue())) {
        const currentValue = ap.getValue();
        const isDifferentFromDefault =
          !Array.isArray(ap.defaultValue) ||
          JSON.stringify(ap.defaultValue) !== JSON.stringify(currentValue);
        const isMoleculeInput = ap.type === "input";
        if (isDifferentFromDefault || isMoleculeInput) {
          ioValues.push({
            name: ap.name,
            ioValue: currentValue,
          });
        }
        return;
      }

      // Handle point3d values, save as arrays
      if (ap.valueType === "point3d" && Array.isArray(ap.getValue())) {
        const currentValue = ap.getValue();
        const isDifferentFromDefault =
          !Array.isArray(ap.defaultValue) ||
          JSON.stringify(ap.defaultValue) !== JSON.stringify(currentValue);
        const isMoleculeInput = ap.type === "input";
        if (isDifferentFromDefault || isMoleculeInput) {
          ioValues.push({
            name: ap.name,
            ioValue: currentValue,
          });
        }
        return;
      }

      // An equation whose inputs are still computing has no value yet. Save
      // the equation anyway: skipping it would reload the input at its default.
      const value = ap.getValue();
      if (
        (value === null || value === undefined) &&
        typeof ap.currentEquation === "string" &&
        ap.currentEquation.trim() !== "" &&
        ap.currentEquation.length <= MAX_SAVED_VALUE_LENGTH
      ) {
        ioValues.push({
          name: ap.name,
          ioValue: ap.defaultValue,
          currentEquation: ap.currentEquation,
        });
        return;
      }

      if (
        typeof value == "number" ||
        typeof value == "string" ||
        typeof value == "boolean"
      ) {
        // Only save values that differ from defaults or have custom equations
        const currentValue = ap.getValue();
        const hasCustomEquation =
          ap.currentEquation && ap.currentEquation.trim() !== "";
        const isDifferentFromDefault = ap.defaultValue !== currentValue;

        // Skip runaway strings (likely serialized object data)
        if (
          typeof currentValue === "string" &&
          currentValue.length > MAX_SAVED_VALUE_LENGTH
        ) {
          noteDroppedValue(this.name, ap.name, currentValue.length);
          return;
        }

        // For attachment points that are inputs to molecules (created by Input atoms),
        // ALWAYS save values (even if they match defaults) because they define
        // the molecule's interface. Input attachments have type="input".
        const isMoleculeInput = ap.type === "input";

        // Save if value changed from default OR has custom equation OR is a molecule input
        if (isDifferentFromDefault || hasCustomEquation || isMoleculeInput) {
          var saveIO = {
            name: ap.name,
            ioValue: currentValue,
          };
          // Only include currentEquation if it exists and it's not too large
          if (hasCustomEquation) {
            if (ap.currentEquation.length > MAX_SAVED_VALUE_LENGTH) {
              noteDroppedValue(
                this.name,
                `${ap.name} equation`,
                ap.currentEquation.length,
              );
            } else {
              saveIO.currentEquation = ap.currentEquation;
            }
          }
          ioValues.push(saveIO);
        }
      }
    });
    var object = {
      atomType: this.atomType,
      // Fractions of the canvas: 4 decimals is under a pixel on a large screen
      x: Math.round((this.x + offset.x) * 10000) / 10000,
      y: Math.round((this.y - offset.y) * 10000) / 10000,
      uniqueID: this.uniqueID,
    };

    // Only save name if it differs from atomType or for special types that can have custom names
    const needsName =
      this.atomType === "Molecule" ||
      this.atomType === "GitHubMolecule" ||
      this.name !== this.atomType;
    if (needsName) {
      object.name = this.name;
    }

    // Only save ioValues if not empty
    if (ioValues.length > 0) {
      object.ioValues = ioValues;
    }

    return object;
  }

  /**
   * Return any contribution from this atom to the README file
   */
  requestReadme() {
    //request any contributions from this atom to the readme

    return [];
  }

  /**
   * Compute the value of this atom. This must be overwritten by each atom type.
   * Passed the list of input values.
   *
   * Return a promise which resolves to the computed value or throws an error
   * if computation fails.
   */
  compute(...args) {
    throw new Error(
      "compute method must be overwritten. Missing in subclass: " +
        this.constructor.name,
    );
  }

  /**
   * Compute this atom's value from its inputs, running compute once for each
   * combination of values when lists of numbers are wired into number inputs
   * (see arrayInputs.js).
   *
   * An atom class says how it takes lists with `static arrayInputs`:
   * "assembly" returns the results as one assembly with Make Disjoint off, and
   * "self" passes the lists to compute to handle itself. Other atoms can't
   * take a list.
   */
  computeOverLists(argsDict) {
    const listed = this.inputs.filter(
      (input) =>
        input.valueType === "number" && Array.isArray(argsDict[input.name]),
    );
    const mode = this.constructor.arrayInputs;
    if (listed.length === 0 || mode === "self") {
      return this.compute(argsDict);
    }
    if (mode !== "assembly") {
      return Promise.reject(
        new Error(
          `${this.atomType} can't take a list of numbers, but "${listed[0].name}" is one.`,
        ),
      );
    }
    let combinations;
    try {
      combinations = combinationsOf(
        listed.map((input) => [
          input.name,
          numbersIn(input.name, argsDict[input.name]),
        ]),
      );
    } catch (err) {
      return Promise.reject(err);
    }
    return Promise.all(
      combinations.map((values) => this.compute({ ...argsDict, ...values })),
    ).then((parts) => {
      const assembly = assemblyOf(parts);
      assembly.metadata = { mightOverlap: true };
      return assembly;
    });
  }

  setError(err) {
    if (err instanceof Error) {
      err = err.message;
    }
    const path = this.getAtomPath();
    const message = path ? `[${path}] ${err}` : String(err);
    this.alert = { type: AlertType.ERROR, message };
    this.setStatus(Status.ERROR);
  }

  /**
   * Get the full path of this atom in the molecule hierarchy.
   * Example: "top level/molecule1/moleculemimi/code"
   * @returns {string} The full path of this atom
   */
  getAtomPath() {
    const path = [];
    let current = this;

    // Walk up the parent chain
    while (current) {
      path.unshift(current.name || current.atomType || "unknown");
      current = current.parent || current.parentMolecule;
    }

    return path.join("/");
  }

  /**
   * Return true if our inputs are ready for us to compute a value.
   *
   * An optional input that has no value is left out. One that is PROCESSING
   * still blocks: its new value is on its way (its source is recomputing, or
   * the input itself is passing through READY -> PROCESSING -> READY), and
   * computing now would run with that input missing.
   */
  inputsAreReady() {
    return this.inputs.every((input) => {
      const status = input.getState().status;
      return (
        status == Status.READY ||
        (input.isOptional && status !== Status.PROCESSING)
      );
    });
  }

  /**
   * Return true if any of our inputs have an error or upstream error.
   */
  inputsHaveErrors() {
    return this.inputs.some((input) => {
      const status = input.getState().status;
      return status === Status.ERROR || status === Status.UPSTREAM_ERROR;
    });
  }

  // For label atoms, we serialize the geometry data in a custom way and reconstruct as THREEJS geometry here
  disposeLabelGeometry() {
    if (
      this.nonReplicadGeom?.geometry &&
      Array.isArray(this.nonReplicadGeom.geometry)
    ) {
      this.nonReplicadGeom.geometry.forEach((obj) => {
        if (obj && typeof obj === "object") {
          // Dispose geometry if it exists
          if (obj.geometry && obj.geometry.dispose) {
            obj.geometry.dispose();
          }
          // Dispose all materials and their textures
          if (obj.material) {
            if (Array.isArray(obj.material)) {
              obj.material.forEach((mat) => {
                if (mat && mat.dispose) {
                  mat.dispose();
                }
                if (mat && mat.map && mat.map.dispose) {
                  mat.map.dispose();
                }
              });
            } else if (obj.material.dispose) {
              obj.material.dispose();
              if (obj.material.map && obj.material.map.dispose) {
                obj.material.map.dispose();
              }
            }
          }
        }
      });
      this.nonReplicadGeom.geometry = null;
    }
  }

  /**
   * A label's text on a small white tag, beside the middle of the line. The
   * text is sized from the line's length on screen, between text.minSize and
   * text.size pixels, so it shrinks as you zoom out, and it hides when the
   * line is too short to fit it.
   * @param {{value: string, color: string, position: number[], size: number, minSize: number}} text
   * @param {number[][]} line - The label line's start and end
   */
  labelTagSprite(text, line) {
    const fontPx = 48;
    const padX = 18;
    const padY = 10;
    const border = 3;
    const font = `500 ${fontPx}px "Work Sans", Arial, sans-serif`;
    const measure = document.createElement("canvas").getContext("2d");
    measure.font = font;
    const value = String(text.value ?? "");

    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(measure.measureText(value).width) + padX * 2;
    canvas.height = fontPx + padY * 2;
    const ctx = canvas.getContext("2d");
    ctx.beginPath();
    ctx.roundRect(
      border / 2,
      border / 2,
      canvas.width - border,
      canvas.height - border,
      12,
    );
    ctx.fillStyle = "white";
    ctx.fill();
    ctx.lineWidth = border;
    ctx.strokeStyle = text.color;
    ctx.stroke();
    ctx.font = font;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // The label color, darkened, so the text reads on white
    ctx.fillStyle = `#${new THREE.Color(text.color).multiplyScalar(0.45).getHexString()}`;
    ctx.fillText(value, canvas.width / 2, canvas.height / 2 + 2);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({
      map: texture,
      depthTest: false,
      transparent: true,
    });
    const sprite = new THREE.Sprite(material);
    sprite.renderOrder = 2;
    sprite.position.set(...text.position);
    const start = new THREE.Vector3(...line[0]);
    const end = new THREE.Vector3(...line[1]);
    const tagPerFont = canvas.height / fontPx;
    const aspect = canvas.width / canvas.height;

    sprite.onBeforeRender = (renderer, scene, camera) => {
      const worldPerPixel = labelWorldPerPixel(renderer, camera, sprite);
      if (!worldPerPixel) return;
      const onScreen = labelLineOnScreen(renderer, camera, sprite, start, end);
      const fontSize = Math.min(
        text.size,
        Math.max(text.minSize, onScreen.length * 0.12),
      );
      // Too short to fit the text: show just the line
      material.opacity = onScreen.length < fontSize * 3 ? 0 : 1;

      const height = fontSize * tagPerFont;
      const width = height * aspect;
      // Beside the line: to its right, or above a horizontal line
      let nx = onScreen.length ? -onScreen.dy / onScreen.length : 0;
      let ny = onScreen.length ? onScreen.dx / onScreen.length : 1;
      if (nx < -1e-3 || (Math.abs(nx) <= 1e-3 && ny < 0)) {
        nx = -nx;
        ny = -ny;
      }
      const gap = (Math.abs(nx) * width) / 2 + (Math.abs(ny) * height) / 2 + 6;
      sprite.center.set(0.5 - (nx * gap) / width, 0.5 - (ny * gap) / height);
      sprite.scale.set(width * worldPerPixel, height * worldPerPixel, 1);
      sprite.updateMatrixWorld();
    };
    return sprite;
  }

  /**
   * An arrowhead at one end of a label line, pointing out along the line and
   * the same size on screen at any zoom.
   * @param {number[]} tip - The line end the arrow points at
   * @param {number[]} from - The line's other end
   * @param {string} color
   */
  labelArrowSprite(tip, from, color) {
    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.beginPath();
    ctx.moveTo(0, 2);
    ctx.lineTo(40, 16);
    ctx.lineTo(0, 30);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({
      map: texture,
      depthTest: false,
      transparent: true,
    });
    const sprite = new THREE.Sprite(material);
    sprite.renderOrder = 1;
    sprite.position.set(...tip);
    // The tip sits on the line end
    sprite.center.set(1, 0.5);
    const start = new THREE.Vector3(...from);
    const end = new THREE.Vector3(...tip);

    sprite.onBeforeRender = (renderer, scene, camera) => {
      const worldPerPixel = labelWorldPerPixel(renderer, camera, sprite);
      if (!worldPerPixel) return;
      const onScreen = labelLineOnScreen(renderer, camera, sprite, start, end);
      material.rotation = Math.atan2(onScreen.dy, onScreen.dx);
      sprite.scale.set(10 * worldPerPixel, 8 * worldPerPixel, 1);
      sprite.updateMatrixWorld();
    };
    return sprite;
  }

  /** Text for labels serialized before the tag style existed. */
  legacyLabelTextSprite(text) {
    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = 1024;
    const ctx = canvas.getContext("2d");
    ctx.font = text.font;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = text.color;
    ctx.lineWidth = 15;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeText(text.value, canvas.width / 2, canvas.height / 2);
    ctx.fillStyle = "white";
    ctx.fillText(text.value, canvas.width / 2, canvas.height / 2);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: texture, depthTest: false }),
    );
    sprite.scale.set(...text.scale);
    sprite.position.set(...text.position);
    return sprite;
  }

  reconstructLabelGeometry(serializedLabels) {
    // Accepts an array of label objects
    const labels = Array.isArray(serializedLabels)
      ? serializedLabels
      : [serializedLabels];
    const geometries = [];
    labels.forEach((serializedLabel, idx) => {
      // --- Line ---
      const start = new THREE.Vector3(...serializedLabel.line.start);
      const end = new THREE.Vector3(...serializedLabel.line.end);

      const lineGeo = new LineGeometry();
      lineGeo.setPositions([
        ...serializedLabel.line.start,
        ...serializedLabel.line.end,
      ]);

      const lineMat = new LineMaterial({
        color: serializedLabel.line.color,
        linewidth: serializedLabel.line.linewidth,
        resolution: new THREE.Vector2(window.innerWidth, window.innerHeight),
      });

      const line = new Line2(lineGeo, lineMat);
      line.name = `label-line-${idx}`;
      geometries.push(line);

      // --- End Segments (perpendicular marks at line endpoints) ---
      if (serializedLabel.endSegments) {
        // Start end segment
        const startSegGeo = new LineGeometry();
        startSegGeo.setPositions([
          ...serializedLabel.endSegments.start.p1,
          ...serializedLabel.endSegments.start.p2,
        ]);
        const segOpacity = serializedLabel.endSegments.opacity ?? 1;
        const startSegMat = new LineMaterial({
          color: serializedLabel.endSegments.color,
          linewidth: serializedLabel.endSegments.linewidth,
          transparent: segOpacity < 1,
          opacity: segOpacity,
          resolution: new THREE.Vector2(window.innerWidth, window.innerHeight),
        });
        const startSegLine = new Line2(startSegGeo, startSegMat);
        startSegLine.name = `label-end-segment-start-${idx}`;
        geometries.push(startSegLine);

        // End end segment
        const endSegGeo = new LineGeometry();
        endSegGeo.setPositions([
          ...serializedLabel.endSegments.end.p1,
          ...serializedLabel.endSegments.end.p2,
        ]);
        const endSegMat = new LineMaterial({
          color: serializedLabel.endSegments.color,
          linewidth: serializedLabel.endSegments.linewidth,
          transparent: segOpacity < 1,
          opacity: segOpacity,
          resolution: new THREE.Vector2(window.innerWidth, window.innerHeight),
        });
        const endSegLine = new Line2(endSegGeo, endSegMat);
        endSegLine.name = `label-end-segment-end-${idx}`;
        geometries.push(endSegLine);
      }

      // --- Arrowheads ---
      if (serializedLabel.arrows) {
        const { start: a, end: b, color } = serializedLabel.line;
        [
          [a, b],
          [b, a],
        ].forEach(([tip, from], i) => {
          const arrow = this.labelArrowSprite(tip, from, color);
          arrow.name = `label-arrow-${i}-${idx}`;
          geometries.push(arrow);
        });
      }

      // --- Text Sprite ---
      const sprite = serializedLabel.text.size
        ? this.labelTagSprite(serializedLabel.text, [
            serializedLabel.line.start,
            serializedLabel.line.end,
          ])
        : this.legacyLabelTextSprite(serializedLabel.text);
      sprite.name = `label-text-${idx}`;

      geometries.push(sprite);
    });
    return {
      geometry: geometries,
      material: null,
      hideMainMesh: false,
    };
  }

  //gets called after compute if there is a non-Replicad geometry result to convert it to threeJS geometry for rendering
  buildNonReplicadGeom(atomValue) {
    // Dispose old label geometries first
    this.disposeLabelGeometry();

    let nrs = atomValue.nonReplicadSerialized;

    // Filter out empty objects from the array
    if (Array.isArray(nrs)) {
      nrs = nrs.filter((item) => item && Object.keys(item).length > 0);
    }

    // Check if we have valid data to process
    if (!nrs || (Array.isArray(nrs) && nrs.length === 0)) {
      // No geometry to process
      this.nonReplicadGeom = {
        geometry: [],
        material: null,
        hideMainMesh: false,
      };
      return;
    }

    // Check if this is Label geometry
    const hasLabels =
      (Array.isArray(nrs) && nrs.length > 0 && nrs[0].type === "Label") ||
      nrs.type === "Label";

    if (hasLabels) {
      this.nonReplicadGeom = this.reconstructLabelGeometry(nrs);
    } else {
      // For non-Label geometry, pass it through as-is
      // The nonReplicadGeometry context will handle rendering
      this.nonReplicadGeom = {
        geometry: [],
        material: null,
        hideMainMesh: false,
      };
    }
  }

  /**
   * This method defines the core logic for propagating changes in the DAG.
   *
   * Called any time an input to this atom changes (including an input
   * becoming stale, becoming ready etc). There are two possible cases:
   * 1. After the change all inputs are ready. Set self to processing (and propagate this
   *   change downstream). Then compute a new value for this atom asynchronously and update
   *   to either READY or ERROR once that computation is done.
   * 2. If not all inputs are ready, set self to stale and propagate this change downstream
   *   as well.
   */
  onUpstreamChange() {
    // No-op if this atom isn't enabled
    if (!this.isEnabled()) {
      return;
    }
    this._upstreamChecks = (this._upstreamChecks || 0) + 1;
    if (this.pullDeferredSources()) {
      return;
    }

    // Every upstream change starts a new compute generation. A compute that
    // was started for an older generation may settle after a newer one (its
    // inputs changed while it ran); its result is stale and must not
    // overwrite the newer state.
    const generation = (this._computeGeneration =
      (this._computeGeneration || 0) + 1);
    const isCurrent = () => generation === this._computeGeneration;

    // Check for errors in inputs first
    if (this.inputsHaveErrors()) {
      this.setUpstreamError();
      return;
    }

    if (this.inputsAreReady()) {
      const argsDict = Object.fromEntries(
        this.inputs.map((input) => [input.name, input.getState().value]),
      );
      this.setProcessing();

      const handleError = this.alertingErrorHandler();
      this.computeOverLists(argsDict)
        .then((value) => {
          if (!isCurrent()) return;
          computedWithoutMissingShapes(this);
          this.buildNonReplicadGeom(value);
          this.setReady(value);
          checkAtomGeometry(this, value);

          if (
            this.setInputChanged &&
            typeof this.setInputChanged === "function"
          ) {
            this.setInputChanged(this.status);
          }
        })
        .catch((err) => {
          // A superseded CAD call was replaced by a newer compute of this
          // atom (see CadWorkerManager), whose result is still coming.
          if (!isCurrent() || err?.superseded) return;
          // A shape this atom reads left the geometry cache: the atoms that
          // made it compute again, which starts this one over after them
          if (rebuildMissingShape(this, err) && !isCurrent()) return;
          handleError(err);
        });
    } else {
      this.setWaiting();
    }
  }

  /**
   * Send the value of this atom to the 3D display.
   */
  sendToRender() {
    //Send code to JSxCAD to render
    GlobalVariables.displayedAtom = this;
    try {
      GlobalVariables.writeToDisplay(
        this.value,
        this.getContext(),
        false,
        this.nonReplicadGeom,
      );
    } catch (err) {
      this.setError(err);
    }
  }

  getCadTaskMeta(method) {
    const atomType = this.atomType || String(method);
    const moleculeName = this.parent?.name || null;
    return {
      atomId: this.uniqueID,
      atomType,
      moleculeName,
      displayLabel: moleculeName ? `${moleculeName}/${atomType}` : atomType,
    };
  }

  get cad() {
    if (!this._cadProxy || this._cadProxySource !== GlobalVariables.cad) {
      this._cadProxySource = GlobalVariables.cad;
      this._cadProxy = new Proxy(GlobalVariables.cad, {
        get: (target, prop) => {
          const value = target[prop];
          if (typeof prop === "symbol" || typeof value !== "function") {
            return value;
          }

          return (...args) =>
            value(...args, {
              __cadTaskMeta: this.getCadTaskMeta(prop),
            });
        },
      });
    }

    return this._cadProxy;
  }

  cadCall(method, ...args) {
    return this.cad[method](...args);
  }

  /**  */
  createPredictedParams() {
    if (this.atomType == "Molecule") {
      return {};
    }
    const predictedAtoms = getPredictedAtoms(this.atomType);
    // Nothing to suggest (e.g. Gcode, which has no output): no empty section
    if (predictedAtoms.length === 0) {
      return {};
    }
    let predictedParams = {};
    predictedParams[this.uniqueID + "spacer"] = {
      type: "spacer",
      height: 12,
    };
    // Create a buttongroup for all predicted atoms
    predictedParams[this.uniqueID + "predictedGroup"] = {
      type: "buttongroup",
      buttons: predictedAtoms.map((atom) => {
        const hasIcon =
          GlobalVariables.availableTypes &&
          Object.prototype.hasOwnProperty.call(
            GlobalVariables.availableTypes,
            atom.toLowerCase(),
          );
        return {
          icon: hasIcon
            ? React.createElement("span", {
                className: atom,
                style: {
                  display: "inline-block",
                  width: 24,
                  height: 24,
                  verticalAlign: "middle",
                  backgroundSize: "contain",
                  backgroundRepeat: "no-repeat",
                },
                //title: atom,
              })
            : undefined,
          ghostStyle: true,
          label: hasIcon ? `Add ${atom}` : `Add ${atom}`,
          onClick: () => {
            GlobalVariables.currentMolecule.placeAtom(
              {
                x: this.x + 0.1,
                y: this.y,
                parent: GlobalVariables.currentMolecule,
                atomType: atom,
                uniqueID: GlobalVariables.generateUniqueID(),
              },
              true,
            );
          },
        };
      }),
    };

    return predictedParams;
  }

  /**
   * Extract [x, y, z] coordinates from either an array or an Abundance Point3D object
   * Handles both direct coordinates and hash-based geometry IDs via geometryProvider lookup
   * @param {array|object} value - Either [x, y, z] array or Abundance Point3D object
   * @returns {array} [x, y, z] coordinates
   */
  async extractCoordinates(value) {
    // If it's already an array, return it
    if (Array.isArray(value)) {
      return [
        Number(value[0]) || 0,
        Number(value[1]) || 0,
        Number(value[2]) || 0,
      ];
    }

    // If it's a Point3D geometry object
    if (
      value &&
      typeof value === "object" &&
      value.geometryType === "replicad.Vertex"
    ) {
      // If we have geometryProvider and context, use them for hash ID lookup
      try {
        const vertex = await GlobalVariables.cad.getAsPoint3D(
          value.geometry,
          this.getContext(),
        );
        const coords = vertex;
        return [
          Number(coords[0]) || 0,
          Number(coords[1]) || 0,
          Number(coords[2]) || 0,
        ];
      } catch (err) {
        console.warn(
          "Failed to lookup vertex from geometry provider:",
          value.geometry,
          err,
        );
        // Fall through to fallback methods below
      }
      // Final fallback
      return [0, 0, 0];
    }
    return [0, 0, 0];
  }

  createInputParams(setInputChanged) {
    // Stash the React-side state setter so other code on this atom (e.g.
    // `Code#updateCode` after re-parsing its `Inputs = [...]` block, or
    // `Import#loadFile` after a file load completes) can ask the input
    // panel to re-derive its controls. Subclasses no longer need to
    // duplicate this assignment.
    if (typeof setInputChanged === "function") {
      this.setInputChanged = setInputChanged;
    }

    let inputParams = {};

    /** Runs through active atom inputs and adds IO parameters to default param*/
    if (this.inputs) {
      this.inputs.map((input) => {
        // Check if input has a connector attached
        const hasConnector = input.connectors.length > 0;

        // Handle import type inputs
        if (input.options?.importType) {
          const inputAtom = input.options.inputAtom;
          if (!hasConnector && inputAtom) {
            inputAtom._panelSetInputChanged = setInputChanged;
            const importOptions = input.options.importOptions || [
              "SVG",
              "STL",
              "STEP",
            ];
            if (inputAtom.needsFile?.()) {
              const fileType = importOptions[inputAtom.importIndex || 0];
              inputParams[this.uniqueID + input.name + "_needs_file"] = {
                type: "label",
                label: input.name,
                value: inputAtom.fileName
                  ? `Couldn't load ${inputAtom.fileName}. Choose a ${fileType} file.`
                  : `Choose a ${fileType} file to run this project.`,
              };
            }
            inputParams[this.uniqueID + input.name + "_load"] = {
              type: "button",
              label: "Import " + input.name,
              onClick: () => {
                if (inputAtom) {
                  const fileType = importOptions[inputAtom.importIndex || 0];
                  inputAtom.loadFile(fileType, () => {
                    // Trigger update after file is loaded
                    if (typeof inputAtom.setInputChanged === "function") {
                      inputAtom.setInputChanged(inputAtom.fileName);
                    }
                  });
                }
              },
            };
          }
        } else if (input.options?.partSelectType) {
          // Handle partselect type inputs — show selection count + button
          const inputAtom = input.options.inputAtom;
          if (inputAtom) {
            inputAtom._panelSetInputChanged = setInputChanged;
            const count = inputAtom.selectedLeafIndexes?.length ?? 0;
            inputParams[this.uniqueID + input.name + "_partselect_count"] = {
              type: "string",
              value: `${count} part${count !== 1 ? "s" : ""} selected`,
              label: input.name + " Selection",
              disabled: true,
            };
            if (hasConnector) {
              const isActiveSelection =
                GlobalVariables.selectionModeAtom === inputAtom;
              inputParams[this.uniqueID + input.name + "_select_parts_btn"] = {
                type: "button",
                label: isActiveSelection ? "Done" : "Select Parts",
                onClick: () => {
                  if (isActiveSelection) GlobalVariables.exitSelectionMode();
                  else GlobalVariables.enterSelectionMode(inputAtom);
                  if (typeof setInputChanged === "function")
                    setInputChanged(String(Date.now()));
                },
              };
            }
          }
        } else if (input.options?.edgeSelectType) {
          // Handle edgeselect type inputs
          const inputAtom = input.options.inputAtom;
          if (inputAtom) {
            inputAtom._panelSetInputChanged = setInputChanged;
            const totalEdges = Object.values(
              inputAtom.selectedEdgeData || {},
            ).reduce((sum, ids) => sum + ids.length, 0);
            inputParams[this.uniqueID + input.name + "_edgeselect_count"] = {
              type: "string",
              value: `${totalEdges} edge${totalEdges !== 1 ? "s" : ""} selected`,
              label: input.name + " Selection",
              disabled: true,
            };
            if (hasConnector) {
              const isActiveSelection =
                GlobalVariables.selectionModeAtom === inputAtom;
              inputParams[this.uniqueID + input.name + "_select_edges_btn"] = {
                type: "button",
                label: isActiveSelection ? "Done" : "Select Edges",
                onClick: () => {
                  if (isActiveSelection) GlobalVariables.exitSelectionMode();
                  else GlobalVariables.enterSelectionMode(inputAtom);
                  if (typeof setInputChanged === "function")
                    setInputChanged(String(Date.now()));
                },
              };
            }
          }
        } else if (input.options?.faceSelectType) {
          // Handle faceselect type inputs
          const inputAtom = input.options.inputAtom;
          if (inputAtom) {
            inputAtom._panelSetInputChanged = setInputChanged;
            const totalFaces = Object.values(
              inputAtom.selectedFaceData || {},
            ).reduce((sum, ids) => sum + ids.length, 0);
            inputParams[this.uniqueID + input.name + "_faceselect_count"] = {
              type: "string",
              value: `${totalFaces} face${totalFaces !== 1 ? "s" : ""} selected`,
              label: input.name + " Selection",
              disabled: true,
            };
            if (hasConnector) {
              const isActiveSelection =
                GlobalVariables.selectionModeAtom === inputAtom;
              inputParams[this.uniqueID + input.name + "_select_faces_btn"] = {
                type: "button",
                label: isActiveSelection ? "Done" : "Select Faces",
                onClick: () => {
                  if (isActiveSelection) GlobalVariables.exitSelectionMode();
                  else GlobalVariables.enterSelectionMode(inputAtom);
                  if (typeof setInputChanged === "function")
                    setInputChanged(String(Date.now()));
                },
              };
            }
          }
        } else if (input.options?.dropdownType) {
          const inputAtom = input.options.inputAtom;
          if (inputAtom) {
            inputAtom._panelSetInputChanged = setInputChanged;
            const dropdownOptions = Array.isArray(input.options.dropdownOptions)
              ? input.options.dropdownOptions
              : [];
            const displayValue = hasConnector ? input.getValue() : input.value;
            inputParams[this.uniqueID + input.name + "_dropdown"] = {
              type: "select",
              value:
                displayValue !== undefined && displayValue !== null
                  ? displayValue
                  : (dropdownOptions[0] ?? ""),
              label: input.name,
              options: dropdownOptions,
              disabled: hasConnector,
              onChange: (value) => {
                if (input.value !== value) {
                  if (!GlobalVariables.isUndoing && this.parent) {
                    const oldVal = input.value;
                    const inputName = input.name;
                    GlobalVariables.pushUndoCommand(
                      new ValueChangeCommand(
                        this.uniqueID,
                        this.parent,
                        inputName,
                        oldVal,
                        (atom, val) => {
                          const inp = atom.inputs.find(
                            (i) => i.name === inputName,
                          );
                          if (inp) inp.setValue(val);
                        },
                        `Change ${this.name} "${input.name}"`,
                      ),
                    );
                  }
                  input.setValue(value);
                }
              },
            };
          }
        } else if (input.valueType === "string") {
          /* Makes inputs for Io's other than geometry */
          // When connector is attached, show the value from upstream connection
          const displayValue = hasConnector ? input.getValue() : input.value;
          inputParams[this.uniqueID + input.name] = {
            type: input.valueType,
            value: displayValue,
            label: input.name,
            disabled: hasConnector,
            onChange: (value) => {
              if (input.value !== value) {
                if (!GlobalVariables.isUndoing && this.parent) {
                  const oldVal = input.value;
                  const inputName = input.name;
                  GlobalVariables.pushUndoCommand(
                    new ValueChangeCommand(
                      this.uniqueID,
                      this.parent,
                      inputName,
                      oldVal,
                      (atom, val) => {
                        const inp = atom.inputs.find(
                          (i) => i.name === inputName,
                        );
                        if (inp) inp.setValue(val);
                      },
                      `Change ${this.name} "${input.name}"`,
                    ),
                  );
                }
                input.setValue(value);
              }
            },
          };
        } else if (input.valueType === "point3d") {
          const displayValue = hasConnector
            ? this.extractCoordinates(input.value)
            : input.value;

          inputParams[this.uniqueID + input.name] = {
            type: "point",
            value: [
              displayValue?.[0] ?? 0,
              displayValue?.[1] ?? 0,
              displayValue?.[2] ?? 0,
            ],
            label: input.name,
            step: 0.1,
            disabled: hasConnector,
            onChange: (value) => {
              console.log(value);
              if (!GlobalVariables.isUndoing && this.parent) {
                const oldVal = Array.isArray(input.value)
                  ? [...input.value]
                  : [0, 0, 0];
                const inputName = input.name;
                GlobalVariables.pushUndoCommand(
                  new ValueChangeCommand(
                    this.uniqueID,
                    this.parent,
                    inputName,
                    oldVal,
                    (atom, val) => {
                      const inp = atom.inputs.find((i) => i.name === inputName);
                      if (inp) inp.setValue(val);
                    },
                    `Change ${this.name} "${input.name}"`,
                  ),
                );
              }
              input.setValue([value[0], value[1], value[2]]);
            },
          };
        } else if (input.valueType === "array") {
          // Handle array editor controls for array inputs
          // Value is the actual array; fall back to options (legacy
          // comma-separated default values) or an empty array.
          const arrVal = Array.isArray(input.value)
            ? input.value
            : Array.isArray(input.options)
              ? [...input.options]
              : [];
          inputParams[this.uniqueID + input.name] = {
            type: "array",
            value: arrVal,
            label: input.name,
            disabled: hasConnector,
            elementType: input.elementType,
            onChange: (value) => {
              const newArr = Array.isArray(value) ? [...value] : [];
              if (!GlobalVariables.isUndoing && this.parent) {
                const oldVal = Array.isArray(input.value)
                  ? [...input.value]
                  : input.value;
                const inputName = input.name;
                GlobalVariables.pushUndoCommand(
                  new ValueChangeCommand(
                    this.uniqueID,
                    this.parent,
                    inputName,
                    oldVal,
                    (atom, val) => {
                      const inp = atom.inputs.find((i) => i.name === inputName);
                      if (inp) inp.setValue(val);
                    },
                    `Change ${this.name} "${input.name}"`,
                  ),
                );
              }
              input.setValue(newArr);
            },
          };
        } else if (input.valueType === "range") {
          // Handle range slider for range inputs
          const min = input.options?.min ?? 0;
          const max = input.options?.max ?? 100;
          const step = rangeStep(min, max, input.options?.step);
          inputParams[this.uniqueID + input.name] = {
            type: "rangeSlider",
            value: input.value ?? min,
            label: input.name,
            min: min,
            max: max,
            step: step,
            disabled: hasConnector,
            onChange: (value) => {
              if (!GlobalVariables.isUndoing && this.parent) {
                const oldVal = Array.isArray(input.value)
                  ? [...input.value]
                  : input.value;
                const inputName = input.name;
                GlobalVariables.pushUndoCommand(
                  new ValueChangeCommand(
                    this.uniqueID,
                    this.parent,
                    inputName,
                    oldVal,
                    (atom, val) => {
                      const inp = atom.inputs.find((i) => i.name === inputName);
                      if (inp) inp.setValue(val);
                    },
                    `Change ${this.name} "${input.name}"`,
                  ),
                );
              }
              input.setValue(value);
            },
          };
        } else if (input.valueType === "boolean") {
          inputParams[this.uniqueID + input.name] = {
            type: "boolean",
            value: input.value,
            label: input.name,
            onChange: (value) => {
              if (!GlobalVariables.isUndoing && this.parent) {
                const oldVal = input.value;
                const inputName = input.name;
                GlobalVariables.pushUndoCommand(
                  new ValueChangeCommand(
                    this.uniqueID,
                    this.parent,
                    inputName,
                    oldVal,
                    (atom, val) => {
                      const inp = atom.inputs.find((i) => i.name === inputName);
                      if (inp) inp.setValue(val);
                    },
                    `Change ${this.name} "${input.name}"`,
                  ),
                );
              }
              input.setValue(value);
            },
          };
        } else if (input.valueType !== "geometry") {
          // When connector is attached, show the value from upstream connection
          let displayValue;
          if (hasConnector) {
            displayValue = input.getValue();
            if (Array.isArray(displayValue)) {
              displayValue = displayValue.join(", ");
            }
          } else {
            displayValue = input.currentEquation || input.value;
          }
          inputParams[this.uniqueID + input.name] = {
            type: "string", //forcing string type to evaluate as equation
            value: displayValue,
            label: input.name,
            disabled: hasConnector,
            onChange: (value) => {
              let currentEquation = String(value).trim();
              if (!GlobalVariables.isUndoing && this.parent) {
                const oldEquation =
                  input.currentEquation != null
                    ? input.currentEquation
                    : input.value;
                const inputName = input.name;
                GlobalVariables.pushUndoCommand(
                  new ValueChangeCommand(
                    this.uniqueID,
                    this.parent,
                    inputName,
                    oldEquation,
                    (atom, val) => {
                      const inp = atom.inputs.find((i) => i.name === inputName);
                      if (inp) {
                        inp.currentEquation = val;
                        try {
                          atom.ensureInputsForEquation(val);
                          if (
                            inp._nameSubscriptionActive &&
                            inp._nameSubscribedAtoms &&
                            inp._nameSubscribedAtoms.size > 0
                          )
                            return;
                          const result = atom.evaluateEquation(val);
                          if (Number.isFinite(result)) inp.setValue(result);
                        } catch (err) {
                          // Invalid equation - don't update the value to NaN
                          // Keep the previous value instead
                        }
                      }
                    },
                    `Change ${this.name} "${input.name}"`,
                  ),
                );
              }
              input.currentEquation = currentEquation;
              try {
                // Ensure inputs exist for variables in the equation before evaluating
                this.ensureInputsForEquation(currentEquation);

                // If the AttachmentPoint has active name-based subscriptions, it will handle
                // the evaluation and value updates. Skip duplicate evaluation.
                if (
                  input._nameSubscriptionActive &&
                  input._nameSubscribedAtoms &&
                  input._nameSubscribedAtoms.size > 0
                ) {
                  // Subscriptions are handling updates, no need to evaluate here
                  return;
                }

                const result = this.evaluateEquation(currentEquation);

                if (Number.isFinite(result)) {
                  if (result !== input.value) {
                    input.setValue(result);
                  }
                }
              } catch (err) {
                // Invalid equation - don't update the value, which prevents NaN from propagating
                // The error is shown to user via alertingErrorHandler, and the value remains unchanged
                this.alertingErrorHandler()(err);
              }
            },
          };
        }
      });
    }
    const flowCanvas = document.getElementById("flow-canvas");
    if (
      GlobalVariables.isMobile() &&
      flowCanvas &&
      flowCanvas.style.display !== "none" //in runMode don't show delete button
    ) {
      inputParams[this.uniqueID + "delete"] = {
        type: "button",
        label: "Delete Selected",
        onClick: () => {
          flowCanvas.focus();
          const event = new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key: "Delete",
            code: "Delete",
            keyCode: 46,
          });
          flowCanvas.dispatchEvent(event);
        },
      };
    }

    return inputParams;
  }

  /**
   * Create parameters for export menu. Base implementation returns empty object.
   * Override in subclasses that support export functionality (e.g., Molecule).
   * @param {function} setInputChanged - Callback to trigger re-render of input panel
   * @returns {object} Object of export menu parameters
   */
  createExportMenuInputs(setInputChanged) {
    return {};
  }

  /**
   * Ensure that inputs exist for all variables in the given equation.
   * This method adds missing inputs dynamically but doesn't remove existing ones.
   * NOTE: Only Equation and Code atoms are allowed to dynamically add new inputs.
   * Other atoms will get an error when evaluating if variables are not found.
   * @param {string} equation - The equation to check for variables
   */
  ensureInputsForEquation(equation) {
    // Only Equation and Code atoms are allowed to dynamically add new inputs
    // Other atoms should get an error if variables are not recognized
    if (this.atomType !== "Equation" && this.atomType !== "Code") {
      return; // Don't add inputs for other atom types
    }

    const variables = this.extractVariablesFromEquation(equation);
    const BUILTIN_CONSTS = new Set(["pi", "e", "tau", "Infinity", "NaN"]);
    // Check all ancestor molecules, not just the immediate parent
    const ancestorInputs = this.getInputsFromAncestors();

    // Get parent input names to avoid duplicating them
    const parentInputNames = ancestorInputs.map((input) => input.name);

    const inputsToAdd = [];

    for (const variable of variables) {
      if (BUILTIN_CONSTS.has(variable)) {
        continue; // Skip built-in constants
      }

      // Check if variable already exists as an input on this atom
      const existsAsInput = this.inputs.some(
        (input) => input.name === variable,
      );

      // Check if variable exists as a parent input
      const existsAsParentInput = parentInputNames.includes(variable);

      // Only add input if variable doesn't exist anywhere
      if (!existsAsInput && !existsAsParentInput) {
        inputsToAdd.push({
          name: variable,
          valueType: "number",
          defaultValue: 1,
        });
      }
    }

    // Add all needed inputs at once to avoid multiple subscription updates
    if (inputsToAdd.length > 0) {
      this.addAllIOs(inputsToAdd);
    }
  }

  /**
   * Evaluate the equation. Variables named in `overrides` take the value
   * given there instead of their input's value.
   */
  evaluateEquation(equation, overrides = {}) {
    let substitutedEquation = String(equation ?? "").trim();

    // Handle empty or whitespace-only equations gracefully
    if (!substitutedEquation) {
      // If the equation is empty, treat it as zero
      substitutedEquation = "0";
    }

    // Normalize smart/curly quotes to standard ASCII quotes
    // This handles copy-paste from Word, Google Docs, etc.
    substitutedEquation = substitutedEquation
      .replace(/[\u201C\u201D\u201E\u201F\u2033\u2036]/g, '"') // Various double quote styles
      .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'"); // Various single quote styles

    // Check if equation contains string literals (quoted text)
    const hasStringLiterals = /["']/.test(substitutedEquation);

    if (hasStringLiterals) {
      // Handle as string concatenation
      return this.evaluateStringExpression(substitutedEquation, overrides);
    } else {
      // Handle as mathematical expression (existing behavior)
      return this.evaluateMathExpression(substitutedEquation, overrides);
    }
  }

  /**
   * Evaluate string concatenation expressions
   */
  evaluateStringExpression(equation, overrides = {}) {
    // Parse string concatenation expression
    const parts = [];
    let current = "";
    let inQuotes = false;
    let quoteChar = "";

    for (let i = 0; i < equation.length; i++) {
      const char = equation[i];

      if ((char === '"' || char === "'") && !inQuotes) {
        inQuotes = true;
        quoteChar = char;
        current += char; // Keep the quote
      } else if (char === quoteChar && inQuotes) {
        inQuotes = false;
        current += char; // Keep the quote
        quoteChar = "";
      } else if (char === "+" && !inQuotes) {
        if (current.trim()) {
          parts.push(current.trim());
        }
        current = "";
      } else {
        current += char;
      }
    }
    if (current.trim()) {
      parts.push(current.trim());
    }

    // Evaluate each part and concatenate
    let result = "";
    for (const part of parts) {
      if (part.startsWith('"') && part.endsWith('"')) {
        // String literal with double quotes - remove quotes and keep content
        result += part.slice(1, -1);
      } else if (part.startsWith("'") && part.endsWith("'")) {
        // String literal with single quotes - remove quotes and keep content
        result += part.slice(1, -1);
      } else {
        // Variable or number - resolve its value
        const trimmed = part.trim();
        if (trimmed) {
          const value = this.resolveVariable(trimmed, overrides);
          result += String(value);
        }
      }
    }

    return result;
  }

  /**
   * Converts lengths typed with a unit ("5 inches", "12mm", "1/2 inch") into
   * the units this atom works in, so values can be entered in whichever unit
   * is handy. Only a number directly followed by a unit word converts, so an
   * input named like a unit still works as a variable elsewhere ("cm * 2").
   */
  convertEquationUnits(equation) {
    const pattern = new RegExp(
      String.raw`(?<![\w.])(\d+(?:\.\d+)?|\.\d+)(?:\s*\/\s*(\d+(?:\.\d+)?))?\s*(` +
        EQUATION_UNIT_WORDS.join("|") +
        String.raw`)\b`,
      "g",
    );
    const units = unitsContextOf(this);
    return equation.replace(pattern, (match, number, divisor, word) => {
      const factor = equationUnitFactor(word, units);
      if (factor === null) {
        throw new Error(
          `"${match.trim()}" has a unit, but this project has no units set, so it can't be converted.`,
        );
      }
      const value = divisor ? Number(number) / Number(divisor) : Number(number);
      return `(${value * factor})`;
    });
  }

  /**
   * Evaluate mathematical expressions (existing logic extracted)
   */
  evaluateMathExpression(substitutedEquation, overrides = {}) {
    substitutedEquation = this.convertEquationUnits(substitutedEquation);
    const variables = this.extractVariablesFromEquation(substitutedEquation);
    const notFound = [];
    const nonFinite = [];
    const resolvedValues = {};
    const BUILTIN_CONSTS = new Set(["pi", "e", "tau", "Infinity", "NaN"]);
    if (variables.length > 0) {
      // Get inputs from all ancestors up the chain, not just immediate parent
      const parentInputs = this.getInputsFromAncestors();
      for (const variable of variables) {
        if (BUILTIN_CONSTS.has(variable)) {
          continue; // let evaluator handle it
        }
        let value = null;
        let wasFound = false;
        if (Object.hasOwn(overrides, variable)) {
          value = overrides[variable];
          wasFound = true;
        }
        // Try parent inputs first (now includes all ancestors)
        for (let j = 0; j < parentInputs.length && !wasFound; j++) {
          if (parentInputs[j].name === variable) {
            value =
              typeof parentInputs[j].getValue === "function"
                ? parentInputs[j].getValue()
                : parentInputs[j].value;
            wasFound = true;

            break;
          }
        }
        // Then this atom's inputs
        if (!wasFound) {
          for (let i = 0; i < this.inputs.length; i++) {
            if (this.inputs[i].name === variable) {
              value = this.findIOValue(this.inputs[i].name);
              wasFound = true;
              break;
            }
          }
        }

        // If variable was never found in any inputs
        if (!wasFound) {
          notFound.push(variable);
        } else {
          // Variable was found, but check if it resolves to a finite number
          let num = Number(value);
          if (
            value === null ||
            value === undefined ||
            (typeof value === "string" && value.trim() === "") ||
            !Number.isFinite(num)
          ) {
            nonFinite.push({ name: variable, value });
          } else {
            resolvedValues[variable] = num;
          }
        }
      }
    }
    // Check for errors and throw appropriate message
    if (notFound.length) {
      const msg = `Variable(s) not found: ${notFound.join(
        ", ",
      )}. Make sure the variables you are using exist as inputs in ${this.getAtomPath()}`;
      console.warn(msg);
      throw new Error(msg);
    }
    if (nonFinite.length) {
      const details = nonFinite
        .map((item) => `"${item.name}" (value: ${JSON.stringify(item.value)})`)
        .join(", ");
      const msg = `Variable(s) could not be resolved to finite number: ${details}. Ensure equations in input values are fully resolvable in ${this.getAtomPath()}`;
      console.warn(msg);
      throw new Error(msg);
    }

    this.clearAlert();
    // Substitute all resolved variables
    for (const variable of Object.keys(resolvedValues)) {
      const safeVar = variable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const variablePattern = new RegExp(`\\b${safeVar}\\b`, "gu");
      substitutedEquation = substitutedEquation.replace(
        variablePattern,
        String(resolvedValues[variable]),
      );
    }

    // Safely evaluate the mathematical expression with error handling
    try {
      const result = GlobalVariables.limitedEvaluate(substitutedEquation);
      return result;
    } catch (error) {
      // Handle mathematical expression parsing errors gracefully
      const msg = `Invalid mathematical expression: "${substitutedEquation}". ${error.message}`;
      console.warn("Mathematical expression evaluation failed:", msg);
      throw new Error(msg);
    }
  }

  /**
   * Get all inputs from this atom and all ancestor molecules up the chain
   * @returns {Array} Array of all ancestor inputs
   */
  getInputsFromAncestors() {
    const allInputs = [];
    let current = this;

    // Traverse up the parent chain (molecule hierarchy)
    while (current) {
      const parentInputs =
        (current.parent && current.parent.inputs) ||
        (current.parentMolecule && current.parentMolecule.inputs) ||
        null;

      if (parentInputs) {
        // Add inputs from this level, avoiding duplicates (prefer higher in hierarchy)
        parentInputs.forEach((input) => {
          if (!allInputs.some((i) => i.name === input.name)) {
            allInputs.push(input);
          }
        });
      }

      // Move up to parent molecule
      current = current.parent || current.parentMolecule;
      if (current && !current.inputs) {
        // Stop if we hit a non-molecule parent
        break;
      }
    }

    return allInputs;
  }

  /**
   * Resolve a variable name to its value
   */
  resolveVariable(variableName, overrides = {}) {
    const BUILTIN_CONSTS = new Set(["pi", "e", "tau", "Infinity", "NaN"]);

    if (BUILTIN_CONSTS.has(variableName)) {
      return variableName; // Let it be handled as constant
    }

    // Check if it's a number
    const num = Number(variableName);
    if (!isNaN(num) && isFinite(num)) {
      return num;
    }

    if (Object.hasOwn(overrides, variableName)) {
      return overrides[variableName];
    }

    // Try parent inputs first (now includes all ancestors up the chain)
    const parentInputs = this.getInputsFromAncestors();
    for (let j = 0; j < parentInputs.length; j++) {
      if (parentInputs[j].name === variableName) {
        const value =
          typeof parentInputs[j].getValue === "function"
            ? parentInputs[j].getValue()
            : parentInputs[j].value;
        return value !== null && value !== undefined ? value : variableName;
      }
    }

    // Then this atom's inputs
    for (let i = 0; i < this.inputs.length; i++) {
      if (this.inputs[i].name === variableName) {
        const value = this.findIOValue(this.inputs[i].name);
        return value !== null && value !== undefined ? value : variableName;
      }
    }

    // If variable not found, return the variable name itself
    return variableName;
  }

  /**
   * Extracts variable names from the current equation using mathjs AST parsing.
   * Only true variables (not function names) are returned.
   * @returns {string[]} Array of variable names
   */
  extractVariablesFromEquation(equation) {
    let variables = [];
    try {
      const node = parse(equation);
      node.traverse(function (n, path, parent) {
        if (
          n.isSymbolNode &&
          !(
            parent &&
            parent.isFunctionNode &&
            parent.fn &&
            parent.fn.name === n.name
          )
        ) {
          variables.push(n.name);
        }
      });
      // Remove duplicates
      variables = [...new Set(variables)];
    } catch (e) {
      variables = [];
    }
    return variables;
  }

  /**
   * Find the value of an input for with a given name.
   * @param {string} ioName - The name of the target attachment point.
   */
  findIOValue(ioName) {
    ioName = ioName.split("~").join("");
    var ioValue = null;

    this.inputs.forEach((child) => {
      if (child.name == ioName && child.type == "input") {
        ioValue = child.getValue();
      }
    });
    return ioValue;
  }
}
