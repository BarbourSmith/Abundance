import Atom from "../prototypes/atom";

import GlobalVariables from "../js/globalvariables.js";
import { actOnLeafsSync } from "../worker/util";
import {
  GLASS_COLOR,
  KEEP_OUT_COLOR,
  KEEP_OUT_TAG,
  MATERIALS,
} from "../js/materials.js";

/** The choice in the Color list that uses the picker's colour. */
export const CUSTOM_COLOR = "Custom";

/**
 * Colours older projects used to mean glass or a keep out. They're now the
 * Material choice and the Keep Out atom, so the list offers them only to
 * an atom already set to one; such an atom works as it always did.
 */
export const LEGACY_COLORS = ["Glass", "Keep Out"];

/** Colours the viewport and cut tools treat as materials, not colours. */
const SPECIAL_COLORS = [GLASS_COLOR, KEEP_OUT_COLOR];

/**
 * A "#rrggbb" colour from the picker, kept off the colours that mean Glass or
 * Keep Out so a picked colour never turns a part into one of those.
 * @param {string} hex
 * @returns {string|null} null if `hex` isn't a "#rrggbb" colour.
 */
export function customHex(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
  const upper = hex.toUpperCase();
  if (!SPECIAL_COLORS.includes(upper)) return hex.toLowerCase();
  // One step off in blue looks the same
  const blue = parseInt(upper.slice(5), 16);
  return (
    upper.slice(0, 5) + (blue ^ 1).toString(16).padStart(2, "0")
  ).toLowerCase();
}
/**
 * This class creates the color atom which can be used to give a part a color.
 */
export default class Color extends Atom {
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
    this.name = "Color";
    /**
     * This atom's type
     * @type {string}
     */
    this.atomType = "Color";
    /**
     * A description of this atom
     * @type {string}
     */
    this.description =
      "Sets the color and material (Default, Metal or Glass) of the shape.";

    /**
     * The index of the currently selected color option.
     * @type {number}
     */
    this.selectedColorIndex = 0;

    /**
     * The colour picked when the choice is Custom; null for a named colour.
     * @type {string|null}
     */
    this.customColor = null;

    /**
     * How the shape is drawn: a key of MATERIALS ("default", "metal",
     * "glass").
     * @type {string}
     */
    this.material = "default";

    /**
     * The color options to choose from. Saved projects refer to these by
     * name, and the oldest by position, so keep the order and add new ones
     * at the end.
     * @type {array}
     */
    this.colorOptions = {
      Default: "#aad7f2",
      Red: "#fc1010",
      Orange: "#FFB458",
      Yellow: "#FFD600",
      Olive: "#C7DF66",
      Teal: "#71D1C2",
      "Light Blue": "#75DBF2",
      Green: "#a1f908",
      "Lavender ": "#CCABED",
      Brown: "#CFAB7C",
      Pink: "#FFB09D",
      Sand: "#E2C66C",
      Clay: "#C4D3AC",
      Blue: "#91C8D5",
      "Light Green": "#96E1BB",
      Purple: "#ACAFDD",
      "Light Purple": "#DFB1E8",
      Tan: "#F5D3B6",
      "Mauve ": "#DBADA9",
      Grey: "#BABABA",
      Black: "#5A5A5A",
      White: "#FFFCF7",
      Glass: "#E6F3FF",
      "Keep Out": "#D9544D",
    };
    this.addAllIOs([
      { name: "geometry", valueType: "geometry", type: "output" },
      { name: "geometry", valueType: "geometry", type: "input" },
    ]);

    this.setValues(values);
  }

  /**
   * Draw the circle atom & icon.
   */
  draw() {
    super.draw(); //Super call to draw the rest

    GlobalVariables.c.beginPath();
    GlobalVariables.c.fillStyle = this.currentColor();

    GlobalVariables.c.arc(
      GlobalVariables.widthToPixels(this.x),
      GlobalVariables.heightToPixels(this.y),
      GlobalVariables.widthToPixels(this.radius / 1.5),
      0,
      Math.PI * 2,
      false,
    );
    GlobalVariables.c.fill();
    GlobalVariables.c.closePath();
  }

  /** The hex colour this atom gives its geometry. */
  currentColor() {
    return (
      this.customColor ??
      Object.values(this.colorOptions)[this.selectedColorIndex]
    );
  }

  /**
   * Compute & return a promise of the colored geometry
   */
  compute(inputs) {
    const color =
      this.customColor ??
      Object.values(this.colorOptions)[this.selectedColorIndex];
    const material =
      this.material && this.material !== "default" ? this.material : null;

    return Promise.resolve(
      actOnLeafsSync(inputs.geometry, (leaf) => {
        // The keep out color adds a tag. The leaf is the upstream atom's own
        // value, so build a new list rather than adding to it: a change there
        // would reach every other atom that reads it, and change the ids
        // their results are cached under depending on which ran first.
        const tags = [...(leaf.tags || [])];
        if (color == KEEP_OUT_COLOR) {
          // The old "Keep Out" colour, from before the Keep Out atom
          tags.push(KEEP_OUT_TAG);
        }
        // The material replaces any given earlier, as the colour does
        const { material: _earlier, ...metadata } = leaf.metadata || {};
        if (material) metadata.material = material;
        return {
          ...leaf,
          color: color,
          tags: [...new Set(tags)],
          ...(leaf.metadata || material ? { metadata } : {}),
        };
      }),
    );
  }

  createInputParams(setInputChanged) {
    // Forward to super so it can register `setInputChanged`. We discard
    // its returned controls because Color builds a fully custom panel.
    super.createInputParams(setInputChanged);
    let inputParams = {};
    /** Runs through active atom inputs and adds IO parameters to default param*/

    const colorName = this.customColor
      ? CUSTOM_COLOR
      : Object.keys(this.colorOptions)[this.selectedColorIndex];
    inputParams[this.uniqueID + "color"] = {
      type: "select",
      value: colorName,
      label: "Color",
      options: [
        ...Object.keys(this.colorOptions).filter(
          (name) => !LEGACY_COLORS.includes(name) || name === colorName,
        ),
        CUSTOM_COLOR,
      ],
      onChange: (value) => {
        if (value === CUSTOM_COLOR) {
          // Start the picker from the colour already shown
          if (!this.customColor) {
            this.customColor = customHex(this.currentColor()) ?? "#aad7f2";
          }
        } else {
          this.customColor = null;
          this.selectedColorIndex = Math.max(
            0,
            Object.keys(this.colorOptions).indexOf(value),
          );
        }
        this.onUpstreamChange();
      },
    };
    // Any colour: picking one makes the choice Custom
    inputParams[this.uniqueID + "picker"] = {
      type: "color",
      value: this.currentColor().toLowerCase(),
      label: "Pick",
      onChange: (value) => {
        const hex = customHex(value);
        if (!hex || hex === this.customColor) return;
        this.customColor = hex;
        this.onUpstreamChange();
      },
    };
    inputParams[this.uniqueID + "material"] = {
      type: "select",
      value: MATERIALS[this.material]?.label ?? MATERIALS.default.label,
      label: "Material",
      options: Object.values(MATERIALS).map((m) => m.label),
      onChange: (value) => {
        const key =
          Object.keys(MATERIALS).find(
            (k) => MATERIALS[k].label === value || k === value,
          ) ?? "default";
        if (key === this.material) return;
        this.material = key;
        this.onUpstreamChange();
      },
    };
    /** Runs through active atom inputs and adds IO parameters to default param*/
    if (this.inputs.every((x) => x.ready)) {
      this.inputs.map((input) => {
        const checkConnector = () => {
          return input.connectors.length > 0;
        };
        /* Makes inputs for Io's other than geometry */
        if (input.valueType !== "geometry") {
          inputParams[this.uniqueID + input.name] = {
            type: "number",
            value: input.value,
            label: input.name,
            disabled: checkConnector(),
            step: 0.01,
            onChange: (value) => {
              if (input.value !== value) {
                input.setValue(value);
              }
            },
          };
        }
      });
    }

    // Add mobile delete button for touchscreen devices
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
   * Override setValues to handle backwards compatibility with old selectedColorIndex format
   */
  setValues(values) {
    // Call parent setValues first to set all properties
    super.setValues(values);

    // A material saved by name; projects from before materials have none
    if (values && "material" in values) {
      this.material = MATERIALS[values.material] ? values.material : "default";
    }

    // Handle backwards compatibility for color selection
    // Prefer the new selectedColor format over the old selectedColorIndex
    if (values.selectedColor === CUSTOM_COLOR) {
      // A picked colour, saved as its hex value
      this.customColor = customHex(values.customColor);
      if (!this.customColor) {
        console.warn(
          `Custom color "${values.customColor}" isn't a #rrggbb color, defaulting to first color`,
        );
        this.selectedColorIndex = 0;
      }
    } else if (values.selectedColor !== undefined) {
      this.customColor = null;
      // New format: selectedColor contains the color name (e.g., "Orange", "Keep Out", "Glass")
      const colorNames = Object.keys(this.colorOptions);
      const colorIndex = colorNames.indexOf(values.selectedColor);

      if (colorIndex !== -1) {
        // Found the color name in our options - override any selectedColorIndex that was set
        this.selectedColorIndex = colorIndex;
      } else {
        // Color name not found, default to first color
        console.warn(
          `Color "${values.selectedColor}" not found in colorOptions, defaulting to first color`,
        );
        this.selectedColorIndex = 0;
      }
    } else if (this.selectedColorIndex !== undefined) {
      this.customColor = null;
      // Old format: selectedColorIndex was already set by super.setValues()
      // Validate it's within range
      const maxIndex = Object.keys(this.colorOptions).length - 1;
      if (this.selectedColorIndex < 0 || this.selectedColorIndex > maxIndex) {
        console.warn(
          `Invalid selectedColorIndex ${this.selectedColorIndex}, defaulting to 0`,
        );
        this.selectedColorIndex = 0;
      }
    }
  }

  /**
   * Add the color choice to the object which is saved for this molecule
   */
  serialize(offset = { x: 0, y: 0 }) {
    var superSerialObject = super.serialize(offset);

    // Save the color name (e.g., "Orange", "Keep Out", "Glass") instead of the index or hex value
    // This allows for special materials and enables changing hex values later without breaking saved files
    const selectedColorName = Object.keys(this.colorOptions)[
      this.selectedColorIndex
    ];
    superSerialObject.selectedColor = selectedColorName;
    if (this.customColor) {
      // A picked colour: older versions of the app, which don't know Custom,
      // fall back to the first colour
      superSerialObject.selectedColor = CUSTOM_COLOR;
      superSerialObject.customColor = this.customColor;
    }
    if (this.material && this.material !== "default") {
      superSerialObject.material = this.material;
    }

    return superSerialObject;
  }
}
