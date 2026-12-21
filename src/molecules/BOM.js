import Atom from "../prototypes/atom.js";
import GlobalVariables from "../js/globalvariables.js";
import { Status } from "../prototypes/observableEntity.js";
import { BOMEntry, MADE_BY, madeByOf } from "../js/BOM.js";

/** The field of the parts list entry that each input fills in. */
const ITEM_FIELDS = {
  "Made By": "madeBy",
  "Item Name": "BOMitemName",
  Material: "material",
  "Number Needed": "numberNeeded",
  "Cost (USD)": "costUSD",
  "Source Link": "source",
};

/** The inputs that only matter to a part that is bought, or only to one made. */
const BUY_INPUTS = ["Number Needed", "Cost (USD)", "Source Link"];
const MAKE_INPUTS = ["Material"];

const LIST_ANYWAY = "List Even If Unused";

/**
 * The Part atom puts the input geometry on the parts list, as something to
 * buy, cut or print. The geometry itself is not modified. A cut or printed
 * part is also tagged with its material, so Extract Tag can pick it out.
 *
 * It replaced the Add BOM Tag atom. Projects saved with one load as a part to
 * buy, and keep their old type.
 */
export default class Part extends Atom {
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
    this.atomType = "Part";
    /**
     * This atom's type
     * @type {string}
     */
    this.type = "part";
    /**
     * This atom's name
     * @type {string}
     */
    this.name = "Part";
    /**
     * A description of this atom
     * @type {string}
     */
    this.description =
      "Adds this part to the parts list as something to buy, cut or print.";

    /**
     * The BOM item object created by this atom
     * @type {string}
     */
    this.BOMitem = new BOMEntry();
    /**
     * This atom's radius as displayed on the screen is 1/65 width
     * @type {number}
     */
    this.radius = 1 / 65;
    /**
     * This atom's height as drawn on the screen
     */
    this.height;

    this.uniqueID = values?.uniqueID || GlobalVariables.generateUniqueID();

    this.addAllIOs([
      { name: "geometry", valueType: "geometry" },
      { name: "geometry", valueType: "geometry", type: "output" },
      { name: "Made By", valueType: "string", defaultValue: "Buy" },
      { name: "Item Name", valueType: "string", defaultValue: "New Item" },
      { name: "Material", valueType: "string", defaultValue: "" },
      { name: "Number Needed", valueType: "number", defaultValue: 1 },
      { name: "Cost (USD)", valueType: "number", defaultValue: 0 },
      { name: "Source Link", valueType: "string", defaultValue: "" },
      { name: LIST_ANYWAY, valueType: "boolean", defaultValue: false },
    ]);
    this.inputs.find(({ name }) => name === LIST_ANYWAY).noConnections = true;

    this.setValues(values);
    this.fillInputsFromItem();
  }

  /**
   * Projects last saved before December 2025 can hold these values only in
   * BOMitem. Their inputs then load at the defaults, which compute() would copy
   * over it, so start them from BOMitem instead. A connected input still gets
   * its value from its source.
   */
  fillInputsFromItem() {
    // What a new item starts with, such as its placeholder link, isn't a value
    // to keep
    const blank = new BOMEntry();
    this.inputs.forEach((input) => {
      const field = ITEM_FIELDS[input.name];
      const saved = this.BOMitem[field];
      if (
        saved &&
        saved !== blank[field] &&
        input.value === input.defaultValue
      ) {
        input.value = saved;
      }
    });
  }

  compute(inputs) {
    const value = (name) => inputs[name] ?? this.BOMitem[ITEM_FIELDS[name]];
    const madeBy = madeByOf({ madeBy: value("Made By") });
    const item = new BOMEntry();
    // Tells which Part atoms made it to the finished design
    item.id = this.uniqueID;
    item.BOMitemName = value("Item Name");
    if (madeBy === "Buy") {
      item.numberNeeded = value("Number Needed");
      item.costUSD = value("Cost (USD)");
      item.source = value("Source Link");
    } else {
      // Each placed copy is one part to make. What it takes to buy one is kept
      // in the inputs, in case it is switched back.
      item.source = "";
      item.madeBy = madeBy;
      item.material = String(value("Material") ?? "").trim();
    }
    this.BOMitem = item;

    const { geometry } = inputs;
    const tags = geometry.tags || [];
    return Promise.resolve({
      ...geometry,
      tags:
        item.material && !tags.includes(item.material)
          ? [...tags, item.material]
          : tags,
      bom: [...(geometry.bom || []), item],
    });
  }

  /** The part's name on the parts list. */
  partName() {
    return this.findIOValue("Item Name") ?? this.BOMitem.BOMitemName;
  }

  /** Whether a shape is connected, so there is a part to list. */
  tagsSomething() {
    const geometry = this.inputs.find((ap) => ap.name === "geometry");
    return geometry.connectors.length > 0;
  }

  /** Whether the part is listed even when it isn't in the finished design. */
  isListedAnyway() {
    return this.findIOValue(LIST_ANYWAY) === true && this.tagsSomething();
  }

  /** Resolves once the part is computed, has failed, or takes too long. */
  async untilComputed(timeoutMs = 60000) {
    const started = Date.now();
    while (
      [Status.WAITING, Status.PROCESSING].includes(this.status) &&
      Date.now() - started < timeoutMs
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /**
   * The parts list entry of a part that isn't in the finished design. There
   * are no copies of it to count, so Number Needed says how many to make.
   */
  extraEntry() {
    const value = (name) =>
      this.findIOValue(name) ?? this.BOMitem[ITEM_FIELDS[name]];
    const madeBy = madeByOf({ madeBy: value("Made By") });
    const bought = madeBy === "Buy";
    return Object.assign(new BOMEntry(), {
      BOMitemName: this.partName(),
      numberNeeded: value("Number Needed"),
      costUSD: bought ? value("Cost (USD)") : 0,
      source: bought ? value("Source Link") : "",
      ...(!bought && {
        madeBy,
        material: String(value("Material") ?? "").trim(),
      }),
      extra: true,
    });
  }

  /**
   * Draw the atom as a rectangle that says how the part is made.
   */
  draw() {
    super.draw("rect");

    let pixelsX = GlobalVariables.widthToPixels(this.x);
    let pixelsY = GlobalVariables.heightToPixels(this.y);
    let pixelsRadius = GlobalVariables.widthToPixels(this.radius);

    /**
     * Relates height to radius
     * @type {number}
     */
    this.height = pixelsRadius / 1.3;

    GlobalVariables.c.beginPath();
    GlobalVariables.c.fillStyle = "#484848";
    GlobalVariables.c.font = `${pixelsRadius / 1.5}px Work Sans Bold`;
    const madeBy = madeByOf({ madeBy: this.findIOValue("Made By") });
    const text = madeBy === "Buy" ? "$$$" : madeBy.toUpperCase();
    const textWidth = GlobalVariables.c.measureText(text).width;
    const textX = pixelsX - textWidth / 2;
    const textY = pixelsY + this.height / 3;
    GlobalVariables.c.fillText(text, textX, textY);
    GlobalVariables.c.fill();
    GlobalVariables.c.closePath();
  }

  createInputParams(setInputChanged) {
    // Forward to super so it can register `setInputChanged`. We discard
    // its returned controls because BOM builds a fully custom panel.
    super.createInputParams(setInputChanged);
    let inputParams = {};

    const madeBy = madeByOf({ madeBy: this.findIOValue("Made By") });
    const listedAnyway = this.findIOValue(LIST_ANYWAY) === true;
    const hidden = madeBy === "Buy" ? MAKE_INPUTS : BUY_INPUTS;
    const settings = {
      "Made By": { type: "select", options: MADE_BY },
      "Item Name": { type: "string" },
      Material: { type: "string" },
      // Not at least 1, as it can be part of something, such as half a tube
      "Number Needed": { type: "number", step: 1, min: 0 },
      "Cost (USD)": { type: "number", step: 0.01, min: 0 },
      "Source Link": { type: "string" },
      [LIST_ANYWAY]: { type: "boolean" },
    };
    Object.entries(settings).forEach(([name, config], i) => {
      const input = this.inputs.find((ap) => ap.name === name);
      if (!input) return;
      if (
        hidden.includes(name) &&
        !(name === "Number Needed" && listedAnyway)
      ) {
        return;
      }
      const field = ITEM_FIELDS[name] ?? "listAnyway";
      inputParams[this.uniqueID + field] = {
        ...config,
        value:
          name === "Made By"
            ? madeBy
            : (this.findIOValue(name) ?? this.BOMitem[field] ?? ""),
        label: name,
        order: i + 1,
        disabled: input.connectors.length > 0,
        onChange: (value) => {
          if (input.value === value) return;
          input.setValue(value);
          this.onUpstreamChange(); // Recompute to update the parts list
          GlobalVariables.topLevelMolecule?.fabrication?.partsChanged();
          // These decide which of the other settings are shown
          if (name === "Made By" || name === LIST_ANYWAY) {
            setInputChanged(value);
          }
        },
      };
    });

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
   * Add the bom item to the saved object
   */
  serialize(values) {
    //Save the readme text to the serial stream
    var valuesObj = super.serialize(values);

    // Use safe serialization to prevent large BOM items from bloating the save file
    const bomCopy = Object.assign({}, this.BOMitem); //Makes a shallow copy to prevent issues when copy pasting
    delete bomCopy.id; // A pasted copy has an ID of its own
    Atom.safeSerializeValue(valuesObj, "BOMitem", bomCopy, this.name || "BOM");

    return valuesObj;
  }
}
