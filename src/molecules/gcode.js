import { computeParams } from "./cutLayout.js";
import Atom from "../prototypes/atom.js";
import { toolpathPicture } from "../js/toolpathPicture.js";
import { isReferenceLeaf } from "../worker/references";
import { groupPartsBySheet } from "../worker/cutLayoutSheets";
import GlobalVariables from "../js/globalvariables.js";
import {
  computedWithoutMissingShapes,
  rebuildMissingShape,
} from "../js/missingShapes.js";

import { saveAs } from "file-saver";
import { Status } from "../prototypes/observableEntity.js";

import { GCodeLoader } from "../js/GCodeAbundanceLoader.js";
import { Group } from "three";
import {
  getMachineAddress,
  saveMachineAddress,
  sendToMaslow,
  sendFilesToMaslow,
} from "../js/maslowSender.js";

/**
 * How far, in mm, the mesh Kiri:Moto is given may stray from the part's true
 * surface. Parts are scaled to mm before they are meshed, so this is mm in
 * every project. It is an Export atom's default STL tolerance. Left unset,
 * replicad meshes to 0.001 mm, far finer than a router cuts: one part came to
 * 457,450 triangles where this gives 33,044, and Kiri:Moto took about 1 GB
 * and 26 to 30 s on every load to slice it.
 */
const GCODE_MESH_TOLERANCE_MM = 0.05;

/**
 * The angle limit, in radians, of the mesh Kiri:Moto is given (see the CAD
 * worker's downExport). It decides how many facets a circle under about
 * 40 mm across gets: 64 here. Kiri:Moto writes a move for every facet it is
 * given, unless facets lie within about 0.0025 mm of a straight line, which
 * it merges. With replicad's default of 0.1 a circle is 126 facets and so
 * 126 moves, more than the 79 to 122 Kiri:Moto kept from a 0.001 mm mesh for
 * holes under 13 mm.
 */
const GCODE_MESH_ANGLE_RAD = 0.2;

/**
 * This class creates the circle atom.
 */
export default class Gcode extends Atom {
  /**
   * Static lock to serialize Kirimoto operations across all Gcode instances
   * Prevents concurrent Kirimoto calls from cancelling each other
   * @type {Promise}
   */
  static kirimotoLock = Promise.resolve();
  /**
   * The constructor function.
   * @param {object} values An array of values passed in which will be assigned to the class as this.x
   */
  constructor(values) {
    super(values);

    /**
     * This atom's name
     * @type {string}
     */
    this.name = "Gcode";
    /**
     * This atom's type
     * @type {string}
     */
    this.atomType = "Gcode";
    /**
     * This atom's height as drawn on the screen
     */

    this.height = 16;
    /**
     * The center color for progress indicator
     * @type {string}
     */
    this.centerColor = "#949294";
    /**
     * A description of this atom
     * @type {string}
     */
    this.description =
      "Generates Maslow gcode from the input geometry. For single parts, generates one gcode file. For assemblies, extracts individual parts, sorts them based on the selected direction (Left, Right, Top, or Bottom) using bounding boxes, generates gcode for each part sequentially, and concatenates the results into one file. When a Cut Layout put the parts on several sheets, makes one file per sheet, each with its own sheet's centre as the origin.";

    this.blob = null;
    /**
     * The generated gcode string
     * @type {string}
     */
    this.gcodeString = "";

    /**
     * The generated files, one per Cut Layout sheet (just one when the input
     * isn't spread over several sheets): {sheet, sheetCount, center, gcode,
     * partsGcode}. sheet counts from 1; center is the sheet's centre in
     * design coordinates. gcodeString is the first file's gcode.
     * @type {Array<object>}
     */
    this.gcodeFiles = [];

    /**
     * Whether gcode has been generated
     * @type {boolean}
     */
    this.gcodeGenerated = false;

    /**
     * Progress indicator for gcode generation (0.0 to 1.0)
     * @type {number}
     */
    this.progress = 1.0;
    this.parent = values?.parent;
    this.partName = this.parent?.name ?? "output";
    this.tools = [
      {
        id: 1000,
        number: 1,
        type: "endmill",
        name: "end 1/4",
        metric: false,
        shaft_diam: 0.25,
        shaft_len: 1,
        flute_diam: 0.25,
        flute_len: 2,
        taper_tip: 0,
        order: 5,
      },
    ];

    this.addAllIOs([
      { name: "geometry", valueType: "geometry" },
      {
        name: "Tool Size",
        valueType: "number",
        defaultValue:
          GlobalVariables.topLevelMolecule?.unitsKey === "MM" ? 3.175 : 0.125,
      },
      { name: "Passes", valueType: "number", defaultValue: 1 },
      { name: "Speed", valueType: "number", defaultValue: 1500 },
      { name: "Spindle RPM", valueType: "number", defaultValue: 20000 },
      {
        name: "Cut Through",
        valueType: "number",
        defaultValue: 0,
      },
      {
        name: "Part Name",
        valueType: "string",
        defaultValue: this.partName,
      },
      /*{
        name: "output",
        valueType: "geometry",
        defaultValue: null,
        type: "output",
      },*/
    ]);

    this.stlURL = null; // Store the STL URL

    this.center = [0, 0, 0]; //Used to correctly position the gcode

    this.setValues(values);

    /**
     * Direction to sort parts in assemblies
     * @type {string}
     */
    if (!this.sortDirection) {
      this.sortDirection = "Left";
    }
  }

  /**
   * Draw the gcode atom & icon with progress indicator.
   */
  draw() {
    super.draw(); //Super call to draw the rest

    const centerX = GlobalVariables.widthToPixels(this.x);
    const centerY = GlobalVariables.heightToPixels(this.y);
    const radiusInPixels = GlobalVariables.widthToPixels(this.radius);

    GlobalVariables.c.beginPath();
    GlobalVariables.c.fillStyle = "#484848";
    GlobalVariables.c.font = `${radiusInPixels}px Work Sans Bold`;
    const text = "G";
    const textWidth = GlobalVariables.c.measureText(text).width;
    const textX = centerX - textWidth / 2;
    const textY = centerY + radiusInPixels / 2.8; // visually center the G
    GlobalVariables.c.fillText(text, textX, textY);
    GlobalVariables.c.fill();
    GlobalVariables.c.closePath();

    // Draw progress circle in the middle when generating gcode
    if (this.progress < 1.0) {
      GlobalVariables.c.beginPath();
      GlobalVariables.c.fillStyle = this.centerColor;
      GlobalVariables.c.moveTo(centerX, centerY);
      GlobalVariables.c.arc(
        centerX,
        centerY,
        radiusInPixels / 1.5,
        0,
        this.progress * Math.PI * 2,
        false,
      );
      GlobalVariables.c.closePath();
      GlobalVariables.c.fill();
    }
  }

  /**
   * Generates gcode using Kirimoto with the current parameters
   * Handles both single parts and assemblies
   * Uses global serialization lock to prevent concurrent Kirimoto calls
   */
  async _generateGcode() {
    // When something changes meanwhile, these files are for the old parts
    const run = this.gcodeRun;
    const isCurrent = () => run === this.gcodeRun;
    // Initialize progress tracking
    this.progress = 0.0;
    this.processing = true;

    try {
      // Kiri:Moto leaves the spindle off at 0 and reverses it below that
      if (this.findIOValue("Spindle RPM") <= 0) {
        throw new Error("Spindle RPM must be greater than 0.");
      }

      // Get the current input ID
      let inputGeometry = this.findIOValue("geometry");

      // Check if the input is an assembly
      const isAssembly = await this._checkIfAssembly(inputGeometry);

      // One file per Cut Layout sheet; input without a layout is one sheet.
      const parts = isAssembly
        ? await this._extractPartsFromAssembly(inputGeometry)
        : [inputGeometry];
      const sheets = await this._partsBySheet(parts);
      if (isAssembly) {
        for (const sheet of sheets) {
          sheet.parts = await this._sortParts(sheet.parts);
        }
      }
      if (!isCurrent()) return;
      await this._generateSheetsGcode(sheets, isCurrent);
    } catch (err) {
      if (!isCurrent()) return;
      // A shape the toolpaths are made from left the geometry cache: the
      // atoms that made it compute again, and this one after them, unless
      // that didn't reach this atom's inputs
      if (rebuildMissingShape(this, err) && !this.inputsAreReady()) {
        this.progress = 1.0;
        this.processing = false;
        return;
      }
      console.error(
        "Error generating G-code in " + this.getAtomPath() + ":",
        err,
      );
      this.setError(err);
      this.progress = 1.0;
      this.processing = false;
      //this.sendToRender();
    } finally {
      console.log("G-code generated successfully in " + this.getAtomPath());
    }
  }

  /**
   * Handle geometry input - either single part or assembly
   * @param {string} inputID - The input geometry ID
   */
  async _handleGeometryInput(inputID) {
    try {
      // Check if the input is an assembly
      const isAssembly = await this._checkIfAssembly(inputID);
      if (isAssembly) {
        // Process as assembly - extract parts and generate G-code sequentially
        await this._processAssembly(inputID);
      } else {
        // Process as single part (original behavior)
        await this._processSinglePart(inputID);
      }
    } catch (err) {
      console.error(
        "Error handling geometry input in " + this.getAtomPath() + ":",
        err,
      );
      this.setError(err);
    }
  }

  /**
   * Check if the input geometry is an assembly
   * @param {string} inputID - The input geometry ID
   * @returns {Promise<boolean>} True if it's an assembly
   * @throws {Error} If the input ID is not found
   */
  async _checkIfAssembly(inputID) {
    return GlobalVariables.cad.isAssembly(inputID);
  }

  /**
   * Process a single part (original behavior)
   * @param {string} inputID - The input geometry ID
   */
  async _processSinglePart(inputID) {
    /*Because kirimoto defaults to MM units and we want to support both MM and IN, we will scale the geometry before exporting to STL for kirimoto. This is a temporary solution until we can pass units directly to kirimoto.*/
    const scaledMesh = await GlobalVariables.cad.scale(
      inputID,
      GlobalVariables.topLevelMolecule?.unitsKey === "MM" ? 1 : 25.4, // Scale to MM if in IN, otherwise keep the same
      this.getContext(),
    );
    /* Find flat faces for area operation */
    GlobalVariables.cad
      .findFlatFaces(scaledMesh, this.getContext())
      .then((flatFaces) => {});
    // Export the geometry to STL and generate G-code
    GlobalVariables.cad
      .visExport(scaledMesh, "STL", this.getContext())
      .then((visExported) => {
        // scaledMesh is already in MM, so export without further unit conversion.
        // Binary, as in _generatePartsGcode.
        GlobalVariables.cad
          .downExport(
            visExported,
            "STL",
            null,
            "MM",
            this.getContext(),
            GCODE_MESH_TOLERANCE_MM,
            true,
            GCODE_MESH_ANGLE_RAD,
          )
          .then((result) => {
            //Delete anything previously stored
            if (this.stlURL) {
              URL.revokeObjectURL(this.stlURL); // Clean up the previous URL
            }

            this.stlURL = URL.createObjectURL(result); // Store the STL URL

            GlobalVariables.cad
              .getBoundingBox(visExported, this.getContext())
              .then((bounds) => {
                this.center = [
                  (bounds.max[0] + bounds.min[0]) / 2,
                  (bounds.max[1] + bounds.min[1]) / 2,
                  (bounds.max[2] + bounds.min[2]) / 2,
                ];
                // Always generate gcode when geometry input is processed
                this._generateGcode();
              });
          });
      })
      .catch((err) => {
        console.error("Error creating STL for gcode:", err);
      });
  }

  /**
   * Process an assembly by extracting parts and generating G-code sequentially
   * @param {string} inputID - The input assembly ID
   */
  async _processAssembly(inputID) {
    try {
      // Extract individual parts from assembly
      const parts = await this._extractPartsFromAssembly(inputID);

      // Sort parts based on selected direction
      const sortedParts = await this._sortParts(parts);

      // Always generate G-code when assembly is processed
      // Generate G-code for each part sequentially
      await this._generateSequentialGcode(sortedParts);
    } catch (err) {
      console.error("Error processing assembly:", err);
      this.setError(err);
    }
  }

  /**
   * Extract individual parts from an assembly
   * @param {string} assemblyID - The assembly ID
   * @returns {Promise<Array>} Array of part IDs
   */
  async _extractPartsFromAssembly(assemblyID) {
    // References (images, PDFs, models) aren't parts to cut
    const parts = await GlobalVariables.cad.extractParts(
      assemblyID,
      this.getContext(),
    );
    return parts.filter((part) => !isReferenceLeaf(part));
  }

  /**
   * Check if bounding box A is entirely inside bounding box B (in XY plane)
   * @param {Object} boundsA - Bounding box with min/max arrays [x, y, z]
   * @param {Object} boundsB - Bounding box with min/max arrays [x, y, z]
   * @returns {boolean} True if A is entirely inside B
   */
  _isBoundsInsideBounds(boundsA, boundsB) {
    // Check if A's min is greater than B's min AND A's max is less than B's max
    // in both X and Y dimensions (ignoring Z for 2D cutting)
    return (
      boundsA.min[0] > boundsB.min[0] &&
      boundsA.max[0] < boundsB.max[0] &&
      boundsA.min[1] > boundsB.min[1] &&
      boundsA.max[1] < boundsB.max[1]
    );
  }

  /**
   * Reorder parts so that interior parts come before their containing exterior parts
   * Uses topological sort to handle nested containment
   * @param {Array} partsWithBounds - Array of parts with bounds info
   * @returns {Array} Reordered array with interior parts before exterior parts
   */
  _reorderForNestedParts(partsWithBounds) {
    const n = partsWithBounds.length;
    if (n <= 1) return partsWithBounds;

    // Build containment relationships: contains[i] = indices of parts that are inside part i
    const contains = partsWithBounds.map(() => []);

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i !== j) {
          // Check if part j is inside part i
          if (
            this._isBoundsInsideBounds(
              partsWithBounds[j].bounds,
              partsWithBounds[i].bounds,
            )
          ) {
            contains[i].push(j);
          }
        }
      }
    }

    // Topological sort: when we visit a part, first add all parts it contains
    const visited = new Set();
    const result = [];

    const visit = (index) => {
      if (visited.has(index)) return;
      visited.add(index);

      // First recursively add all parts contained within this part
      for (const containedIndex of contains[index]) {
        visit(containedIndex);
      }

      // Then add this part
      result.push(partsWithBounds[index]);
    };

    // Visit in original order to maintain directional sort as tiebreaker
    for (let i = 0; i < n; i++) {
      visit(i);
    }

    return result;
  }

  /**
   * Sort parts based on the selected direction using their bounding boxes
   * Also ensures interior parts are cut before their containing exterior parts
   * @param {Array} parts - Array of part IDs
   * @returns {Promise<Array>} Sorted array of part IDs
   */
  async _sortParts(parts) {
    const partsWithBounds = [];

    for (const part of parts) {
      try {
        const bounds = await GlobalVariables.cad.getBoundingBox(
          part,
          this.getContext(),
        );
        const centerX = (bounds.max[0] + bounds.min[0]) / 2;
        const centerY = (bounds.max[1] + bounds.min[1]) / 2;
        partsWithBounds.push({
          partGeom: part,
          centerX: centerX,
          centerY: centerY,
          bounds: bounds,
        });
      } catch (err) {
        console.warn(`Could not get bounds for part ${part}:`, err);
      }
    }

    // Sort based on the selected direction
    switch (this.sortDirection) {
      case "Left":
        // Sort by X coordinate ascending (left to right)
        partsWithBounds.sort((a, b) => a.centerX - b.centerX);
        break;
      case "Right":
        // Sort by X coordinate descending (right to left)
        partsWithBounds.sort((a, b) => b.centerX - a.centerX);
        break;
      case "Top":
        // Sort by Y coordinate descending (top to bottom, assuming Y+ is up)
        partsWithBounds.sort((a, b) => b.centerY - a.centerY);
        break;
      case "Bottom":
        // Sort by Y coordinate ascending (bottom to top)
        partsWithBounds.sort((a, b) => a.centerY - b.centerY);
        break;
      default:
        // Default to left to right
        partsWithBounds.sort((a, b) => a.centerX - b.centerX);
        break;
    }

    // Reorder to ensure interior parts are cut before their containing exterior parts
    const reorderedParts = this._reorderForNestedParts(partsWithBounds);

    return reorderedParts.map((part) => part.partGeom);
  }

  /**
   * Generate G-code for multiple parts sequentially and concatenate
   * @param {Array} sortedPartIDs - Array of part IDs sorted left to right
   */
  async _generateSequentialGcode(sortedPartIDs) {
    return this._generateSheetsGcode([
      { index: 0, center: [0, 0], parts: sortedPartIDs },
    ]);
  }

  /**
   * Split parts by the Cut Layout sheet they were laid out on, and move each
   * sheet's parts so that sheet's centre is the origin, as sheet 1's already
   * is. Parts that didn't come from a Cut Layout all go on one sheet, unmoved.
   * @param {Array} parts - Parts (leaves) to cut
   * @returns {Promise<Array<{index: number, center: number[], parts: Array}>>}
   *   Sheets in order, each with its parts
   */
  async _partsBySheet(parts) {
    const sheets = groupPartsBySheet(parts);
    for (const sheet of sheets) {
      const [cx, cy] = sheet.center;
      if (cx !== 0 || cy !== 0) {
        sheet.parts = await Promise.all(
          sheet.parts.map((part) =>
            GlobalVariables.cad.move(part, -cx, -cy, 0, this.getContext()),
          ),
        );
      }
    }
    return sheets;
  }

  /**
   * Generate one G-code file per sheet, each from its parts in cutting order.
   * @param {Array<{index: number, center: number[], parts: Array}>} sheets
   *   From _partsBySheet, with each sheet's parts sorted
   * @param {() => boolean} [isCurrent] - Whether the files are still wanted
   */
  async _generateSheetsGcode(sheets, isCurrent = () => true) {
    this.setProcessing();
    this.progress = 0.0;
    const totalParts = sheets.reduce((n, sheet) => n + sheet.parts.length, 0);
    let partsDone = 0;
    const generated = [];
    for (const sheet of sheets) {
      const partsGcode = await this._generatePartsGcode(sheet.parts, () => {
        partsDone++;
        if (isCurrent()) this.progress = partsDone / totalParts;
      });
      if (!isCurrent()) return null;
      if (partsGcode.length > 0) {
        generated.push({ sheet, partsGcode });
      }
    }

    if (generated.length === 0) {
      throw new Error("G-code generation failed for all parts.");
    }
    const sheetCount = sheets.length;
    this.gcodeFiles = generated.map(({ sheet, partsGcode }) => ({
      sheet: sheet.index + 1,
      sheetCount,
      center: sheet.center,
      gcode: this._concatenateGcode(
        partsGcode,
        sheetCount > 1 ? sheet.index + 1 : undefined,
      ),
      partsGcode,
    }));
    this.gcodeGenerated = true;
    computedWithoutMissingShapes(this);
    this.parseGcodeString(this.gcodeFiles).then(() => {
      // Deferred meanwhile (see js/demand.js): it computes again when needed
      if (!this.isEnabled() || !isCurrent()) return;
      const geometryValue = this.findIOValue("geometry");
      this.setReady(geometryValue);
    });
    // The first sheet's file, for callers that expect a single file.
    this.gcodeString = this.gcodeFiles[0].gcode;
    this.progress = 1.0;
    this.setInputChanged?.();

    return this.gcodeString ?? null;
  }

  /**
   * Generate G-code for each part in turn. A part that fails is skipped.
   * @param {Array} sortedPartIDs - Parts in cutting order
   * @param {Function} onPartDone - Called after each part
   * @returns {Promise<string[]>} One G-code string per part that worked
   */
  async _generatePartsGcode(sortedPartIDs, onPartDone = () => {}) {
    const allGcode = [];
    for (let i = 0; i < sortedPartIDs.length; i++) {
      const partID = sortedPartIDs[i];

      try {
        /*Because kirimoto defaults to MM units and we want to support both MM and IN, we will scale the geometry before exporting to STL for kirimoto. This is a temporary solution until we can pass units directly to kirimoto.*/
        const scaledMesh = await GlobalVariables.cad.scale(
          partID,
          GlobalVariables.topLevelMolecule?.unitsKey === "MM" ? 1 : 25.4, // Scale to MM if in IN, otherwise keep the same
          this.getContext(),
        );

        /* Find flat faces for area operation */
        const flatFaces = await GlobalVariables.cad.findFlatFaces(
          scaledMesh,
          this.getContext(),
        );
        // Generate STL for this part
        const visExported = await GlobalVariables.cad.visExport(
          scaledMesh,
          "STL",
          this.getContext(),
        );
        // scaledMesh is already in MM, so export without further unit conversion.
        // The STL is binary because Kiri:Moto reads that form straight into
        // an array. It builds a text STL into a string one character at a
        // time on the main thread, which for a large part (a 145 MB file)
        // took 3 GB and ran the tab out of memory.
        const stlBlob = await GlobalVariables.cad.downExport(
          visExported,
          "STL",
          null,
          "MM",
          this.getContext(),
          GCODE_MESH_TOLERANCE_MM,
          true,
          GCODE_MESH_ANGLE_RAD,
        );

        const stlURL = URL.createObjectURL(stlBlob);

        // Get part bounds for centering
        const bounds = await GlobalVariables.cad.getBoundingBox(
          visExported,
          this.getContext(),
        );
        const center = [
          (bounds.max[0] + bounds.min[0]) / 2,
          (bounds.max[1] + bounds.min[1]) / 2,
          (bounds.max[2] + bounds.min[2]) / 2,
        ];

        // Generate G-code for this part
        const partGcode = await this._generateGcodeForPart(
          stlURL,
          center,
          i + 1,
          flatFaces,
        );
        allGcode.push(partGcode);

        // Clean up STL URL
        URL.revokeObjectURL(stlURL);
      } catch (err) {
        console.error(`Error generating G-code for part ${i + 1}:`, err);
        // Continue with next part
      } finally {
        onPartDone();
      }
    }
    return allGcode;
  }

  /**
   * Dispose of G-code geometries and materials to prevent GPU memory leaks
   */
  disposeGcodeGeometry() {
    const groups = new Set([
      ...(this.gcodePreviewGroups?.values() || []),
      ...(Array.isArray(this.nonReplicadGeom?.geometry)
        ? this.nonReplicadGeom.geometry
        : []),
    ]);
    groups.forEach((group) => {
      if (group && typeof group === "object" && group.children) {
        // Recursively dispose all children (LineSegments with geometries/materials)
        group.traverse((child) => {
          if (child.geometry) {
            child.geometry.dispose();
          }
          if (child.material) {
            if (Array.isArray(child.material)) {
              child.material.forEach((mat) => {
                if (mat && typeof mat.dispose === "function") {
                  mat.dispose();
                }
              });
            } else if (typeof child.material.dispose === "function") {
              child.material.dispose();
            }
          }
        });
      }
    });
    this.gcodePreviewGroups = null;
    if (this.nonReplicadGeom?.geometry) {
      this.nonReplicadGeom.geometry = null;
    }
  }

  /**
   * Build the toolpath preview: one group of toolpaths per file, of which the
   * one for previewSheet is shown. Each file is drawn about its own origin,
   * as the machine will cut it.
   * @param {Array<{sheet: number, partsGcode: string[]}>} files
   */
  parseGcodeString = async (files) => {
    if (!files) {
      console.warn("No G-code string available for parsing.");
      return;
    }

    try {
      // Dispose old geometries before creating new ones
      this.disposeGcodeGeometry();

      const loader = new GCodeLoader();
      const groups = new Map();
      for (const file of files) {
        const toolpaths = new Group();
        // Each file starts with the machine at its own origin. The G-code is
        // in the project's units (KirimotoUpdate sets G20 or G21), like the
        // model.
        let lastPosition = { x: 0, y: 0, z: 0 };
        for (const part of file.partsGcode) {
          const { object: parsedObject, lastPosition: partLastPosition } =
            loader.parse(part, lastPosition.x, lastPosition.y);
          lastPosition = partLastPosition;
          toolpaths.add(parsedObject);
        }
        // The loader turns G-code's Z-up into Y-up; turn it back.
        toolpaths.rotation.x = Math.PI / 2;
        groups.set(file.sheet, toolpaths);
      }
      this.gcodePreviewGroups = groups;
      if (!groups.has(this.previewSheet)) {
        this.previewSheet = files[0]?.sheet;
      }
      this._showPreviewSheet();
    } catch (err) {
      console.error("Error parsing G-code:", err);
    }
  };

  /** Point the preview at previewSheet's toolpaths. */
  _showPreviewSheet() {
    const group = this.gcodePreviewGroups?.get(this.previewSheet);
    this.nonReplicadGeom = {
      geometry: group ? [group] : [],
      material: null,
      hideMainMesh: true, // Hide the main mesh when rendering G-code visualization
    };
  }

  /**
   * Preview another Cut Layout sheet's G-code, redrawing the view if it shows
   * this atom and the panel so the chosen file is highlighted.
   * @param {number} sheet - Counting from 1
   */
  selectPreviewSheet(sheet) {
    if (!this.gcodePreviewGroups?.has(sheet)) {
      return;
    }
    this.previewSheet = sheet;
    this._showPreviewSheet();
    if (GlobalVariables.displayedAtom === this) {
      this.sendToRender();
    }
    if (typeof this.setInputChanged === "function") {
      this.setInputChanged(`preview sheet ${sheet} ${Date.now()}`);
    }
  }

  /**
   * Generate G-code for a single part
   * Uses a global lock to serialize Kirimoto calls, preventing cancellations
   * @param {string} stlURL - URL to the STL blob
   * @param {Array} center - Center coordinates [x, y, z]
   * @param {number} partNumber - Part number for naming
   * @returns {Promise<string>} Generated G-code
   */
  _generateGcodeForPart(stlURL, center, partNumber, flats = []) {
    return new Promise((resolve, reject) => {
      // Queue this Kirimoto operation behind any existing ones
      // This prevents concurrent calls from cancelling each other
      Gcode.kirimotoLock = Gcode.kirimotoLock
        .then(() =>
          this._executeKirimotoGeneration(stlURL, center, partNumber, flats),
        )
        .then(resolve)
        .catch(reject);
    });
  }

  /**
   * Execute the actual Kirimoto G-code generation
   * This is the critical section that must be serialized
   * @private
   */
  _executeKirimotoGeneration(stlURL, center, partNumber, flats) {
    return new Promise((resolve, reject) => {
      const partGcodeCallback = (gcode) => {
        resolve(gcode);
        //this.setReady(gcode);
      };

      const partProgressCallback = (progress) => {
        // Update overall progress within this part's range
        // Each part gets equal weight in the overall progress
      };

      // Use the same tool selection logic as single-part
      const selectedToolName = this.findIOValue("Tool");
      const selectedToolObj =
        this.tools.find((tool) => tool.name === selectedToolName) ||
        this.tools[0];

      // window.generateGcode times out stuck jobs itself (60s per part)
      window
        .generateGcode(
          stlURL,
          center,
          this.findIOValue("Tool Size"),
          this.findIOValue("Passes"),
          this.findIOValue("Speed"),
          this.findIOValue("Cut Through"),
          this.findIOValue("Spindle RPM"),
          partProgressCallback,
          selectedToolObj, // Pass the selected tool object/ disabled currently
          flats, // Pass the flat faces for area operation
        )
        .then((gcode) => {
          partGcodeCallback(gcode);
        })
        .catch((err) => {
          console.error(`Error generating G-code for part ${partNumber}:`, err);
          reject(err);
        });
    });
  }

  /**
   * Concatenate multiple G-code strings
   * @param {Array<string>} gcodeArray - Array of G-code strings
   * @param {number} [sheetNumber] - Which Cut Layout sheet this file cuts,
   *   counting from 1, when the layout has more than one
   * @returns {string} Concatenated G-code
   */
  _concatenateGcode(gcodeArray, sheetNumber) {
    if (gcodeArray.length === 0) return "";
    // Only when a Cut Layout used several sheets, so other files are unchanged.
    const sheetLines =
      sheetNumber !== undefined
        ? `; Sheet ${sheetNumber}\n; Origin: the centre of this sheet\n`
        : "";
    if (gcodeArray.length === 1) return sheetLines + gcodeArray[0];

    const partName =
      this.findIOValue("Part Name") || this.partName || "assembly";

    // Create header comment
    let result = `; Generated by Abundance CAD - Assembly G-code\n`;
    result += `; Project: ${partName}\n`;
    result += sheetLines;
    result += `; Total parts: ${gcodeArray.length}\n`;
    result += `; Generated: ${new Date().toISOString()}\n\n`;

    // Process each G-code
    const processedGcode = gcodeArray.map((gcode, index) => {
      if (index === gcodeArray.length - 1) {
        // Keep the last G-code as-is
        return gcode;
      } else {
        // Remove common end commands (M30, M2, etc.) but preserve other content
        return gcode
          .replace(/M30.*$/gm, "")
          .replace(/M2.*$/gm, "")
          .replace(/^\s*$/gm, "") // Remove empty lines
          .trim();
      }
    });

    // Join all G-code with part separators
    result += processedGcode
      .map((gcode, index) => {
        if (index === 0) {
          return `; === Part 1 (leftmost) ===\n${gcode}`;
        } else {
          return `\n; === Part ${index + 1} ===\n${gcode}`;
        }
      })
      .join("\n");

    return result;
  }

  onUpstreamChange() {
    // No-op if this atom isn't enabled
    if (!this.isEnabled()) {
      return;
    }
    this._upstreamChecks = (this._upstreamChecks || 0) + 1;
    if (this.pullDeferredSources()) {
      return;
    }
    this.gcodeRun = (this.gcodeRun ?? 0) + 1;

    // Check for errors in inputs first
    if (this.inputsHaveErrors()) {
      this.setUpstreamError();
      return;
    }

    // Only generate gcode if all inputs are ready
    if (this.inputsAreReady()) {
      const geometryValue = this.findIOValue("geometry");
      if (geometryValue !== null) {
        this.setWaiting();
        // Always call _generateGcode so concurrency guard and pending logic are respected
        this._generateGcode();
      }
    } else {
      // If not all inputs are ready, set to waiting
      this.progress = 1.0;
      this.setWaiting();
    }
  }

  createInputParams(setInputChanged) {
    let inputParams = super.createInputParams(setInputChanged);
    const waiting = this.parent?.isFabrication
      ? this.parent.waitingParams(this, setInputChanged)
      : null;
    if (waiting) {
      // What it still needs comes first, as the settings can fill the panel
      inputParams = {
        [`${this.uniqueID}file_ops`]: this.parent.fileTypeParam(
          this,
          setInputChanged,
        ),
        ...waiting,
        ...inputParams,
      };
    }

    //Temporarily disable the "Cut Through" input parameter
    //inputParams[this.uniqueID + "Cut Through"].disabled = true;

    /*inputParams[this.uniqueID + "Tool"] = {
      type: "select",
      value: this.findIOValue("Tool") || "end 1/4",
      options: this.tools.map((tool) => tool.name),
      label: "Tool",
      onChange: (value) => {
        this.setIOValue("Tool", value);
      },
    };*/

    // Add sort direction dropdown for assembly processing
    inputParams["Assembly Sort Direction"] = {
      type: "select",
      value: this.sortDirection,
      options: ["Left", "Right", "Top", "Bottom"],
      label: "Sort Direction",
      onChange: (value) => {
        this.sortDirection = value;
      },
    };

    if (waiting && Object.keys(waiting).length) return inputParams;

    const partName = this.findIOValue("Part Name") || this.partName || "output";
    // A line between the settings and the files
    inputParams[`${this.uniqueID}-files-separator`] = {
      type: "spacer",
      height: 0,
      color: "var(--abundance-color-mediumGrey, #545252)",
    };
    Object.assign(inputParams, this.createFileParams(partName));

    return inputParams;
  }

  /**
   * The file name a G-code file is downloaded and sent to the machine under:
   * the part name, plus the sheet number when the Cut Layout used more than
   * one sheet.
   * @param {{sheet: number, sheetCount: number}} [file] - From gcodeFiles
   * @param {string} [partName] - Defaults to the Part Name input
   */
  gcodeFileName(file, partName) {
    const name =
      partName || this.findIOValue("Part Name") || this.partName || "output";
    return file && file.sheetCount > 1
      ? `${name}-sheet-${file.sheet}.gcode`
      : `${name}.gcode`;
  }

  /**
   * Outside the editor there is no Cut Layout to select, so when these files
   * wait for one, offer its button here.
   */
  createLayoutParams(setInputChanged, start = "") {
    const layout = this.layoutAtom();
    if (!layout) return {};
    return computeParams(layout, setInputChanged, start);
  }

  /**
   * The cut files in run mode, as rows of "Make it": the sheets to cut, then
   * each one's picture and file.
   * @param {function} setInputChanged - Rebuilds the panel
   * @param {function} onPreview - Shows a sheet's file in the 3D view
   * @param {boolean} [named] - Whether to say which files these are, where no
   *   material's heading does
   */
  createDownloadRows(setInputChanged, onPreview, named = false) {
    const partName = this.findIOValue("Part Name") || this.partName;
    const start = named && partName ? `${partName}: ` : "";
    const layoutRows = this.createLayoutParams(setInputChanged, start);
    if (Object.keys(layoutRows).length) return layoutRows;

    const note = (value) => ({
      [`${this.uniqueID}-about`]: { type: "note", value: start + value },
    });
    if ([Status.ERROR, Status.UPSTREAM_ERROR].includes(this.status)) {
      return note("The cut files couldn't be made.");
    }
    if (this.status !== Status.READY || !this.gcodeGenerated) {
      return note("Getting the cut files ready…");
    }

    const unit =
      GlobalVariables.topLevelMolecule?.unitsKey === "MM" ? "mm" : "in";
    const sheet = this.sheetSize();
    const count = this.gcodeFiles[0]?.sheetCount ?? 1;
    const tool = `${this.findIOValue("Tool Size")} ${unit} tool`;
    const rows = note(
      sheet
        ? `${count} ${count === 1 ? "sheet" : "sheets"} of ${sheet.join(" × ")} ${unit}, ${tool}`
        : tool,
    );
    const files = this.createFileParams(partName);
    Object.entries(files).forEach(([key, row]) => {
      // The picture or the eye shows a sheet, so its name needn't
      const { onSelect, selected, selectTitle, sheet: number, ...rest } = row;
      rows[key] = number
        ? {
            ...rest,
            eyeIcon: () => onPreview(number),
          }
        : rest;
    });
    return rows;
  }

  /** The Cut Layout these files come from, if any. */
  layoutAtom() {
    const source = this.inputs.find((input) => input.name === "geometry")
      ?.connectors[0]?.attachmentPoint1?.parentMolecule;
    return source?.needsLayout ? source : null;
  }

  /** The width and height of the sheets, if the parts were laid out on any. */
  sheetSize() {
    const layout = this.layoutAtom();
    if (!layout) return null;
    const size = [
      layout.findIOValue("Sheet Width"),
      layout.findIOValue("Sheet Height"),
    ];
    return size.every((side) => side > 0) ? size : null;
  }

  /** A small picture of what is cut from a sheet, see toolpathPicture. */
  sheetPicture(sheet) {
    const toolpaths = this.gcodePreviewGroups?.get(sheet);
    if (!toolpaths) return null;
    toolpaths.userData.picture ??= toolpathPicture(toolpaths, this.sheetSize());
    return toolpaths.userData.picture;
  }

  /** The name of one sheet's file, and how to download it and send it. */
  fileRow(file, partName) {
    const fileName = this.gcodeFileName(file, partName);
    return {
      type: "fileRow",
      label: fileName,
      sheet: file?.sheet,
      disabled: !(this.status === Status.READY && this.gcodeGenerated),
      onDownload: () =>
        this.downloadGcode(file?.gcode || this.gcodeString, fileName),
      send: {
        title: `Send ${fileName} to a Maslow. Nothing starts cutting until you press Play there.`,
        getAddress: () => getMachineAddress(),
        saveAddress: (address) => saveMachineAddress(address),
        onSend: () => this.sendToMaslow(file || undefined),
      },
    };
  }

  /** As fileRow, for every sheet's file at once. */
  wholeFileRow(partName) {
    const files = (this.gcodeGenerated && this.gcodeFiles) || [];
    const row = this.fileRow(files[0] ?? null, partName);
    if (files.length < 2) return row;
    return {
      type: "fileRow",
      label: `All ${files.length} sheets`,
      summary: true,
      disabled: row.disabled,
      downloadTitle: `Download all ${files.length} files`,
      onDownload: () => this.downloadAllGcode(),
      send: {
        ...row.send,
        title: `Send all ${files.length} files to a Maslow. Nothing starts cutting until you press Play there.`,
        what: `all ${files.length} files`,
        count: files.length,
        onSend: () => this.sendAllToMaslow(),
      },
    };
  }

  /**
   * One row per generated file (one per Cut Layout sheet), each with a picture
   * of what it cuts, its file name and buttons to download it and send it to a Maslow on the local
   * network, plus a line of send status. Shared by this atom's own panel and
   * run mode's "Make it".
   * @param {string} partName - Names the files
   */
  createFileParams(partName) {
    const params = {};
    const files =
      this.gcodeGenerated && this.gcodeFiles?.length ? this.gcodeFiles : [null];
    for (const file of files) {
      params[`${this.uniqueID}-gcode-file-${file?.sheet ?? 1}`] = {
        ...this.fileRow(file, partName),
        picture: file && this.sheetPicture(file.sheet),
        // With several sheets, the preview shows one; clicking a file shows it.
        ...(files.length > 1
          ? {
              selected: file.sheet === (this.previewSheet ?? files[0].sheet),
              onSelect: () => this.selectPreviewSheet(file.sheet),
              selectTitle: `Preview sheet ${file.sheet}`,
            }
          : {}),
      };
    }
    if (files.length > 1) {
      params[`${this.uniqueID}-gcode-file-all`] = this.wholeFileRow(partName);
    }
    if (this.maslowStatus) {
      params[`${this.uniqueID}-maslow-status`] = {
        type: "note",
        value: this.maslowStatus,
      };
    }
    return params;
  }

  /**
   * Show how sending to the machine is going in the parameters panel, and as a notification when
   * type is given.
   */
  setMaslowStatus(message, type) {
    this.maslowStatus = message;
    if (typeof this.setInputChanged === "function") {
      this.setInputChanged(`maslow ${Date.now()} ${message}`);
    }
    if (message && type) {
      window.dispatchEvent(
        new CustomEvent("user-notification", { detail: { message, type } }),
      );
    }
  }

  /**
   * Send the G-code to the Maslow by opening its page in a tab (the one already open, if Send
   * opened it before) and handing it the file
   * (see maslowSender.js). Must run directly in a click handler or the tab is blocked as a popup.
   * @param {object} [file] - Which of gcodeFiles to send; defaults to the first
   */
  sendToMaslow(file = this.gcodeFiles?.[0]) {
    const gcode = file?.gcode || this.gcodeString;
    if (!this.gcodeGenerated || !gcode) {
      this.setMaslowStatus("No G-code available to send.", "error");
      return;
    }
    // A second click replaces a send that is still waiting
    this.cancelMaslowSend?.();

    const address = getMachineAddress();
    const fileName = this.gcodeFileName(file);
    const stageText = {
      opening: "Opening the Maslow page...",
      waiting: `Waiting for the Maslow at ${address}...`,
      sending: `Sending ${fileName} to the Maslow...`,
    };
    const { result, cancel } = sendToMaslow({
      address,
      name: fileName,
      gcode,
      onStatus: ({ stage }) => this.setMaslowStatus(stageText[stage]),
    });
    this.cancelMaslowSend = cancel;
    result.then((outcome) => {
      if (outcome.reason === "cancelled") {
        return;
      }
      this.cancelMaslowSend = null;
      if (outcome.ok) {
        this.setMaslowStatus(
          `Sent ${outcome.name} to the Maslow. Press Play there to start cutting.`,
          "notice",
        );
      } else {
        this.setMaslowStatus(outcome.detail, "error");
      }
    });
  }

  /**
   * Send every sheet's file to the Maslow, one after another through one tab (see
   * sendFilesToMaslow). Must run directly in a click handler, like sendToMaslow.
   */
  sendAllToMaslow() {
    const files = this.gcodeGenerated ? this.gcodeFiles || [] : [];
    if (files.length === 0) {
      this.setMaslowStatus("No G-code available to send.", "error");
      return;
    }
    // A second click replaces a send that is still waiting
    this.cancelMaslowSend?.();

    const address = getMachineAddress();
    const { result, cancel } = sendFilesToMaslow({
      address,
      files: files.map((file) => ({
        name: this.gcodeFileName(file),
        gcode: file.gcode,
      })),
      onStatus: ({ stage, name, index, count }) =>
        this.setMaslowStatus(
          {
            opening: "Opening the Maslow page...",
            waiting: `Waiting for the Maslow at ${address}...`,
            sending: `Sending ${name} (${index + 1} of ${count}) to the Maslow...`,
          }[stage],
        ),
    });
    this.cancelMaslowSend = cancel;
    result.then((outcome) => {
      if (outcome.reason === "cancelled") {
        return;
      }
      this.cancelMaslowSend = null;
      if (outcome.ok) {
        this.setMaslowStatus(
          `Sent ${outcome.sent.length} files to the Maslow. Choose one there and press Play to start cutting.`,
          "notice",
        );
      } else {
        const sentText = outcome.sent.length
          ? `Sent ${outcome.sent.map((f) => f.name).join(", ")}. `
          : "";
        const failedText = outcome.name ? `${outcome.name}: ` : "";
        this.setMaslowStatus(
          `${sentText}${failedText}${outcome.detail}`,
          "error",
        );
      }
    });
  }

  /**
   * Download every sheet's file. The browser may ask once whether to allow
   * this site to download several files.
   */
  downloadAllGcode() {
    const files = this.gcodeGenerated ? this.gcodeFiles || [] : [];
    // A short gap between downloads, as some browsers drop downloads that
    // start together
    files.forEach((file, index) => {
      setTimeout(
        () => this.downloadGcode(file.gcode, this.gcodeFileName(file)),
        index * 300,
      );
    });
  }

  //Function to download G-code from a G-code string
  downloadGcode(gcode, filename = "output.gcode") {
    if (this.gcodeGenerated && !gcode) {
      gcode = this.gcodeString;
    }
    if (!gcode) {
      console.error("No G-code available to download.");
      // Dispatch a custom event
      const event = new CustomEvent("user-notification", {
        detail: { message: "No G-code available to download." },
      });
      window.dispatchEvent(event);
      return;
    }

    const blob = new Blob([gcode], { type: "text/plain" });
    saveAs(blob, filename);
  }

  /**
   * Add the part name and sort direction to the object which is saved for this molecule
   */
  /**
   * Override deleteNode to dispose of gcode geometries
   */
  deleteNode(backgroundClickAfter = true, deletePath = true, silent = false) {
    this.disposeGcodeGeometry();
    return super.deleteNode(backgroundClickAfter, deletePath, silent);
  }

  serialize(offset = { x: 0, y: 0 }) {
    var superSerialObject = super.serialize(offset);
    superSerialObject.partName = this.partName;
    superSerialObject.sortDirection = this.sortDirection;

    return superSerialObject;
  }
}
