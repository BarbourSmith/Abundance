import Atom from "../prototypes/atom.js";
import GlobalVariables from "../js/globalvariables.js";
import { saveAs } from "file-saver";
import { Status } from "../prototypes/observableEntity.js";
import { exportGeometryAsGLB } from "../js/exportGLB.js";
import { exportGeometryAsPDF, PAGE_SIZES } from "../js/patternPdf.js";
import { groupPartsBySheet } from "../worker/cutLayoutSheets";
import { assemblyOf, flattenAssembly } from "../worker/util";

/** Between downloads, as some browsers drop those that start together. */
const DOWNLOAD_GAP_MS = 300;

const notifyPreparing = () =>
  window.dispatchEvent(
    new CustomEvent("user-notification", {
      detail: { message: "Preparing your export.", type: "notice" },
    }),
  );

/** The choices of File Type. */
export const EXPORT_TYPES = ["STEP", "STL", "GLB", "SVG", "PDF", "TXT"];

/**
 * This class creates an atom which supports uploading a .svg file
 */
export default class Export extends Atom {
  /**
   * The stnstructor function.
   * @param {object} values An array of values passed in which will be assigned to the class as this.x
   */
  constructor(values) {
    super(values);

    /**
     * This atom's name
     * @type {string}
     */
    this.name = "Export";
    /**
     * This atom's type
     * @type {string}
     */
    this.atomType = "Export";
    /**
     * A description of this atom
     * @type {string}
     */
    this.description =
      "Export Atom, let's you choose a type of file to Export.";
    /**
     * This atom's value. A struct of the input geometry and the produced
     */
    this.value = null;
    /**
     * The type of file to export
     * @type {string}
     */
    this.type = null;

    this.resolution = 96;

    const isMM = GlobalVariables.topLevelMolecule?.unitsKey === "MM";
    /**
     * Max chordal deviation (in project units) used when meshing for STL and GLB export. Smaller is finer.
     * @type {number}
     */
    this.stlTolerance = isMM ? 0.05 : 0.002;

    this.parent = values?.parent;
    this.partName = this.parent?.name ?? "output";

    this.addAllIOs([
      { name: "geometry", valueType: "geometry" },
      {
        name: "File Type",
        valueType: "string",
        defaultValue: "STEP",
        options: { isChoice: true },
      },
      {
        name: "Resolution (dpi)",
        valueType: "number",
        defaultValue: this.resolution,
      },
      {
        name: "STL Tolerance",
        valueType: "number",
        defaultValue: this.stlTolerance,
      },
      {
        name: "Part Name",
        valueType: "string",
        defaultValue: this.partName,
      },
      {
        name: "Page Size",
        valueType: "string",
        defaultValue: PAGE_SIZES[0],
        options: { isChoice: true },
      },
    ]);

    this.setValues(values);

    this.importIndex = 0;
  }

  /**
   * Draw the circle atom & icon.
   */
  draw() {
    super.draw(); //Super call to draw the rest

    GlobalVariables.c.beginPath();
    GlobalVariables.c.fillStyle = "#484848";
    GlobalVariables.c.font = `${GlobalVariables.widthToPixels(
      this.radius,
    )}px Work Sans Bold`;
    GlobalVariables.c.fillText(
      "G",
      GlobalVariables.widthToPixels(this.x - this.radius / 3),
      GlobalVariables.heightToPixels(this.y) + this.height / 3,
    );
    GlobalVariables.c.fill();
    GlobalVariables.c.closePath();
  }

  /**
   * Override the logic for determining if inputs are ready.
   * Only check the essential inputs needed for compute() - "geometry" and "File Type".
   * The others are only used during download and can be set
   * via the parameter menu without connections.
   */
  inputsAreReady() {
    const essentialInputs = this.inputs.filter(
      (input) => input.name === "geometry" || input.name === "File Type",
    );
    return essentialInputs.every((input) => {
      return input.getState().status === Status.READY;
    });
  }

  /**
   * Update the displayed svg file
   */
  compute(inputs) {
    return GlobalVariables.cad.visExport(
      inputs.geometry,
      inputs["File Type"],
      this.getContext(),
    );
  }

  createInputParams(setInputChanged) {
    // Forward to super so it can register `setInputChanged` on this atom.
    // We discard its returned controls because Export builds a fully
    // custom param panel below.
    super.createInputParams(setInputChanged);
    let inputParams = {};

    /** Runs through active atom inputs and adds IO parameters to default param*/

    if (this.inputs) {
      this.inputs.map((input) => {
        const checkConnector = () => {
          return input.connectors.length > 0;
        };
        if (input.name == "File Type") {
          inputParams[this.uniqueID + "file_ops"] = this.parent?.isFabrication
            ? this.parent.fileTypeParam(this, setInputChanged)
            : {
                type: "select",
                value: input.value,
                options: EXPORT_TYPES,
                disabled: checkConnector(),
                label: "File Type",
                onChange: (value) => {
                  if (input.value !== value) {
                    this.type = value;
                    input.setValue(value);
                    setInputChanged(value);
                  }
                },
              };
        }
        /* Makes inputs for Io's other than geometry */

        if (
          input.name == "Resolution (dpi)" &&
          this.findIOValue("File Type") === "SVG"
        ) {
          inputParams[this.uniqueID + input.name] = {
            type: "number",
            value: input.value,
            label: input.name,
            disabled: false,
            step: 0.01,
            onChange: (value) => {
              if (input.value !== value) {
                input.setValue(value);
              }
            },
          };
        }
        if (
          input.name == "STL Tolerance" &&
          ["STL", "GLB"].includes(this.findIOValue("File Type"))
        ) {
          const isMM = GlobalVariables.topLevelMolecule?.unitsKey === "MM";
          inputParams[this.uniqueID + input.name] = {
            type: "number",
            value: input.value,
            label: input.name + (isMM ? " (mm)" : " (in)"),
            disabled: false,
            step: isMM ? 0.01 : 0.001,
            onChange: (value) => {
              if (input.value !== value) {
                input.setValue(value);
              }
            },
          };
        }
        if (
          input.name == "Page Size" &&
          this.findIOValue("File Type") === "PDF"
        ) {
          inputParams[this.uniqueID + input.name] = {
            type: "select",
            value: input.value ?? PAGE_SIZES[0],
            options: PAGE_SIZES,
            label: input.name,
            disabled: checkConnector(),
            onChange: (value) => {
              if (input.value !== value) {
                input.setValue(value);
              }
            },
          };
        }
        if (input.name == "Part Name") {
          inputParams[this.uniqueID + input.name] = {
            type: "string",
            value: this.partName,
            label: input.name,
            disabled: checkConnector(),
            onChange: (value) => {
              if (input.value !== value) {
                input.setValue(value);
                this.partName = value;
              }
            },
          };
        }
      });
    }
    const waiting =
      this.parent?.isFabrication &&
      this.parent.waitingParams(this, setInputChanged);
    if (waiting) Object.assign(inputParams, waiting);
    if (this.beds().length > 1) {
      Object.assign(inputParams, this.fileRows());
    } else {
      inputParams["Download File"] = {
        type: "button",
        label: "Download File",
        disabled: this.status !== Status.READY,
        onClick: () => {
          this.exportFile();
          notifyPreparing();
        },
      };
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
   * The parts on each of the printer's beds, if they were laid out to print. A
   * slicer takes a file as one bed, so each gets a file of its own. Empty for
   * any other file.
   * @returns {{index: number, center: number[], parts: object[]}[]}
   */
  beds() {
    const geometry = this.findIOValue("geometry");
    if (!geometry?.geometry || !this.parent?.printsFrom?.(this)) return [];
    return groupPartsBySheet(flattenAssembly(geometry));
  }

  /**
   * The file to download in run mode, as a row of "Make it".
   * @param {function} _setInputChanged
   * @param {function} onPreview - Shows the file in the 3D view
   */
  createDownloadRows(_setInputChanged, onPreview) {
    return {
      ...(this.beds().length > 1 && this.fileRows({ withAll: false })),
      [`${this.uniqueID}-export`]: {
        ...this.wholeFileRow(),
        eyeIcon: () => onPreview(),
      },
    };
  }

  /** A row for each bed's file, and one for all of them. */
  fileRows({ withAll = true } = {}) {
    const rows = {};
    this.beds().forEach((bed, i) => {
      rows[`${this.uniqueID}-export-${bed.index + 1}`] = {
        ...this.wholeFileRow(),
        label: this.fileName(bed.index + 1),
        summary: undefined,
        downloadTitle: undefined,
        onDownload: () => {
          this.exportFile([i]);
          notifyPreparing();
        },
      };
    });
    if (withAll) rows[`${this.uniqueID}-export-all`] = this.wholeFileRow();
    return rows;
  }

  /** @param {number} [bed] - Counting from 1, if there are several */
  fileName(bed) {
    // The Part Name input has no value if it's empty, or if it's a formula and
    // an Input in it isn't computed. Fall back to the name typed in the panel,
    // as the Gcode atom does.
    const name = this.findIOValue("Part Name") || this.partName || "output";
    const type = String(this.findIOValue("File Type") ?? "").toLowerCase();
    return `${name}${bed ? `-sheet-${bed}` : ""}.${type}`;
  }

  /** The file's name, and how to download it. All of them, if several. */
  wholeFileRow() {
    const count = this.beds().length;
    return {
      type: "fileRow",
      label: count > 1 ? `All ${count} sheets` : this.fileName(),
      ...(count > 1 && {
        summary: true,
        downloadTitle: `Download all ${count} files`,
      }),
      disabled: this.status !== Status.READY,
      onDownload: () => {
        this.exportFile();
        notifyPreparing();
      },
    };
  }

  /**
   * The function which is called when you press the download button.
   * @param {number[]} [only] - Which of beds() to make files of. All if not
   *   given.
   */
  async exportFile(only) {
    let fileType = this.findIOValue("File Type");
    let resolution = this.findIOValue("Resolution (dpi)");
    let stlTolerance = this.findIOValue("STL Tolerance");
    let geometry = this.findIOValue("geometry");
    try {
      if (geometry == null) {
        throw new Error(
          "No geometry to export. Please make sure the geometry is ready.",
        );
      }
      const units = GlobalVariables.topLevelMolecule.unitsKey;
      const save = async (shape, fileName) => {
        const name = fileName.slice(0, fileName.lastIndexOf("."));
        const result =
          fileType === "GLB"
            ? await exportGeometryAsGLB(
                shape,
                units,
                this.getContext(),
                stlTolerance,
              )
            : fileType === "PDF"
              ? await exportGeometryAsPDF(shape, units, this.getContext(), {
                  name,
                  pageSize: this.findIOValue("Page Size") ?? undefined,
                })
              : await GlobalVariables.cad.downExport(
                  shape,
                  fileType,
                  resolution,
                  units,
                  this.getContext(),
                  stlTolerance,
                  undefined,
                  undefined,
                  // A STEP file names its part, and slicers show that name
                  name,
                );
        saveAs(result, fileName);
      };
      const beds = this.beds();
      if (beds.length < 2) {
        await save(geometry, this.fileName());
        return;
      }
      const chosen = only ?? beds.map((_, i) => i);
      for (const i of chosen) {
        const { parts, center, index } = beds[i];
        // The view has the beds side by side. Each file has its own in the
        // middle.
        const moved = await GlobalVariables.cad.move(
          assemblyOf(parts),
          ...[-center[0], -center[1], 0],
          this.getContext(),
        );
        await save(moved, this.fileName(index + 1));
        if (i !== chosen.at(-1))
          await new Promise((done) => setTimeout(done, DOWNLOAD_GAP_MS));
      }
    } catch (err) {
      console.error("Export error:", err);
      if (typeof this.alertingErrorHandler === "function") {
        this.alertingErrorHandler(err);
      }
      // Dispatch a custom event for error notification
      const event = new CustomEvent("user-notification", {
        detail: { message: err.message || String(err) },
      });
      window.dispatchEvent(event);
    }
  }
  /**
   * Add the file name to the object which is saved for this molecule
   */
  serialize(offset = { x: 0, y: 0 }) {
    var superSerialObject = super.serialize(offset);
    superSerialObject.type = this.type;
    superSerialObject.resolution = this.resolution;
    superSerialObject.importIndex = this.importIndex;
    superSerialObject.partName = this.partName;
    // Saved only once it's changed, so that the Export atoms of older projects
    // still match how Fabricate made them (see Fabrication.signature)
    superSerialObject.ioValues = superSerialObject.ioValues?.filter(
      ({ name, ioValue, currentEquation = ioValue }) =>
        name !== "Page Size" ||
        ioValue !== PAGE_SIZES[0] ||
        currentEquation !== ioValue,
    );

    return superSerialObject;
  }
}
