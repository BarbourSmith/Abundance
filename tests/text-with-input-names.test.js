/**
 * A text input can hold a formula, such as the name of an Input. Ordinary text
 * can contain such a name too: a part called "Battery Divider", in a molecule
 * with an Input called Battery. That was read as a formula with no result, so
 * the input waited forever and the project never finished loading.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/text-with-input-names.test.js
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import AttachmentPoint from "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import Input from "../src/molecules/input.js";
import Constant from "../src/molecules/constant.js";
import Export from "../src/molecules/export.js";
import Part from "../src/molecules/BOM.js";
import Text from "../src/molecules/text.js";
import Atom from "../src/prototypes/atom.js";
import Connector from "../src/prototypes/connector.js";
import GlobalVariables from "../src/js/globalvariables.js";

let realCad;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
});

describe("text typed into an input", () => {
  const shape = { geometry: "battery", tags: [], bom: [] };
  let molecule;
  let sources;
  let text;

  beforeEach(() => {
    molecule = new Molecule({ uniqueID: "molecule", topLevel: true });
    const add = (Type, name, value, type) => {
      const atom = new Type({ parent: molecule, uniqueID: name, name, type });
      molecule.nodesOnTheScreen.push(atom);
      atom.setReady(value);
      return atom;
    };
    sources = {
      Battery: add(Input, "Battery", shape, "geometry"),
      Width: add(Input, "Width", 10, "number"),
      Depth: add(Input, "Depth", 3, "number"),
      Wood: add(Input, "Wood", "Oak", "string"),
      Gap: add(Constant, "Gap", 2),
    };
    const atom = new Atom({ uniqueID: "part" });
    atom.setValues({ parent: molecule });
    text = new AttachmentPoint({
      parentMolecule: atom,
      uniqueID: "text",
      type: "input",
      name: "Item Name",
      valueType: "string",
      defaultValue: "New Item",
    });
    atom.inputs.push(text);
  });

  const usedNames = () =>
    Object.keys(sources).filter((name) => sources[name].subscribers.text);

  it.each([
    "Battery Divider",
    "Battery", // a shape, which has no text
    "Battery * 2",
    "Width Divider",
    "Width Depth",
    "Width 2",
    "2 Width",
    "Width #2",
    "Width-Divider",
    "Lid (Width)",
    "Width (Depth)",
    "Width & Depth",
    "Width!",
    "Width's lid",
    "Width: Depth",
    "Width; Depth",
    "Width and Depth",
    "Width = 5",
    '12" Width',
    "example.com/Width",
  ])("keeps %j as it is", (typed) => {
    text.setValue(typed);
    expect(text.getState()).toEqual({ status: "ready", value: typed });
    expect(usedNames()).toEqual([]);
  });

  it.each([
    ["Width", 10],
    ["Wood", "Oak"],
    ["Gap", 2],
    ["Width * 2", 20],
    ["(Width - Gap) / 2", 4],
    ["2 * pi * Width", 20 * Math.PI],
    ["round(Width / Depth, 1)", 3.3],
    ['"W: " + Width', "W: 10"],
    ['"Width: " + (Width + Gap) + " mm"', "Width: 12 mm"],
    ["Wood + ' panel'", "Oak panel"],
  ])("works out %j", (typed, value) => {
    text.setValue(typed);
    expect(text.getState()).toEqual({ status: "ready", value });
  });

  it("follows the inputs its formula uses", () => {
    text.setValue('Wood + " " + Width');
    expect(usedNames()).toEqual(["Width", "Wood"]);

    sources.Width.setProcessing();
    expect(text.getState()).toEqual({ status: "waiting", value: null });
    sources.Width.setReady(12);
    sources.Wood.setReady("Red + White Oak");
    expect(text.getValue()).toBe("Red + White Oak 12");
  });

  it.each(["Width / 0", "Wood * 2", '"W: " - Width'])(
    "shows %j as typed, as it has no result",
    (typed) => {
      text.setValue(typed);
      expect(text.getState()).toEqual({ status: "ready", value: typed });
    },
  );

  it("isn't affected by an input that fails, unless it uses it", () => {
    sources.Width.setError();
    text.setValue("Width Divider");
    expect(text.getState()).toEqual({
      status: "ready",
      value: "Width Divider",
    });
    text.setValue("Width * 2");
    expect(text.status).toBe("upstream_error");
  });

  it("lets an input hold its own name", () => {
    const { parentAP } = sources.Wood;
    parentAP.setValue("Wood");
    expect(parentAP.getState()).toEqual({ status: "ready", value: "Wood" });
  });

  it("leaves a wired input to what it's wired to", () => {
    text.setValue("Battery Divider");
    const source = new Constant({ parent: molecule, uniqueID: "source" });
    source.setProcessing();
    new Connector({
      atomType: "Connector",
      attachmentPoint1: source.output,
      attachmentPoint2: text,
    });
    // Loading does this to every input once all atoms are placed
    text.subscribeToVariablesInEquation(text.currentEquation);
    expect(text.status).toBe("processing");
  });

  it.each([
    ["Made By", Part, "Cut"],
    ["File Type", Export, "STL"],
    ["Page Size", Export, "Letter"],
    ["Font Family", Text, "ROBOTO"],
  ])("doesn't read names in the choice of %s", (name, Type, choice) => {
    const constant = new Constant({ parent: molecule, name: choice });
    molecule.nodesOnTheScreen.push(constant);
    constant.setReady(5);
    const atom = new Type({ parent: molecule, uniqueID: "atom" });
    const input = atom.inputs.find((ap) => ap.name === name);
    input.setValue(choice);
    expect(input.getState()).toEqual({ status: "ready", value: choice });
  });

  it("goes back to plain text when a formula is replaced", () => {
    text.setValue("Width * 2");
    text.setValue("Width Divider");
    expect(text.getValue()).toBe("Width Divider");
    sources.Width.setReady(12);
    expect(text.getValue()).toBe("Width Divider");
  });
});

describe("opening a project", () => {
  const atom = (atomType, uniqueID, values) => ({
    atomType,
    uniqueID,
    x: 0.5,
    y: 0.5,
    ...values,
  });
  const wire = (ap1ID, ap2ID, ap2Name = "number or geometry") => ({
    ap1ID,
    ap2ID,
    ap2Name,
  });
  const named = (currentEquation, ioValue = currentEquation) => [
    { name: "Item Name", ioValue, currentEquation },
  ];
  const constant = (name) =>
    atom("Constant", `constant-${name}`, { name, value: 5 });

  let top;

  /** Open a project as the app does, and wait for it to finish loading. */
  async function open(allAtoms, allConnectors, values) {
    GlobalVariables.cad = {
      rectangle: async () => ({ geometry: "rectangle", tags: [], bom: [] }),
      text: async (text) => ({ geometry: `text ${text}`, tags: [], bom: [] }),
    };
    top = new Molecule({ owner: "tester", repoName: "Project" });
    GlobalVariables.topLevelMolecule = top;
    GlobalVariables.currentMolecule = top;
    const project = atom("Molecule", "project", {
      topLevel: true,
      unitsKey: "MM",
      allAtoms: [atom("Output", "output"), ...allAtoms],
      allConnectors,
      ...values,
    });
    await top.deserialize(structuredClone(project));
    await vi.waitFor(() => expect(top.status).toBe("ready"));
  }

  /**
   * Open a project with a case that has a shape input called Battery, and a
   * part with these saved values inside it.
   */
  const openCase = (ioValues, ...outside) =>
    open(
      [
        ...outside,
        atom("Molecule", "case", {
          name: "Case",
          allAtoms: [
            atom("Output", "case-output"),
            atom("Rectangle", "divider"),
            atom("Part", "part", { ioValues }),
            atom("Input", "battery", { name: "Battery", type: "geometry" }),
          ],
          allConnectors: [
            wire("divider", "part", "geometry"),
            wire("part", "case-output"),
          ],
        }),
        atom("Rectangle", "cell"),
      ],
      [wire("cell", "case", "Battery"), wire("case", "output")],
    );
  const partNames = () => top.value.bom.map((item) => item.BOMitemName);

  it("finishes when a part's name contains an input's name", async () => {
    await openCase(named("Battery Divider"));
    expect(partNames()).toEqual(["Battery Divider"]);
  });

  it("finishes when a part has the same name as a shape input", async () => {
    // While loading, this constant is found before the closer shape input
    await openCase(named("Battery"), constant("Battery"));
    expect(partNames()).toEqual(["Battery"]);
  });

  it.each([
    ["the default, saved while the text waited", "Battery Divider", "New Item"],
    ["a number that the text was read as", "Width #2", 5],
  ])("restores text that has %s", async (_, text, ioValue) => {
    await openCase(named(text, ioValue), constant("Width"));
    expect(partNames()).toEqual([text]);
  });

  it.each([
    ["the default is left as its equation", "New Item", "Wood Screw"],
    ["another default is left as its equation", "Old Item", "New Item"],
  ])("keeps the text when %s", async (_, currentEquation, text) => {
    await openCase(named(currentEquation, text), constant("Wood"));
    expect(partNames()).toEqual([text]);
  });

  it("keeps the text when the default has an input's name in it", async () => {
    await openCase(named("New Item", "Wood Screw"), constant("Item"));
    expect(partNames()).toEqual(["Wood Screw"]);
  });

  it("keeps the text of a part when saved and opened again", async () => {
    await openCase(named("Battery Divider"));
    const saved = top.serialize();
    await open(
      saved.allAtoms.filter(({ atomType }) => atomType !== "Output"),
      saved.allConnectors,
    );
    expect(partNames()).toEqual(["Battery Divider"]);
  });

  it("still works out a formula", async () => {
    await openCase(named('"Divider " + Width', "Divider 4"), constant("Width"));
    expect(partNames()).toEqual(["Divider 5"]);
  });

  it.each(["Name Plate", "Name"])(
    "lets a text input called Name hold %j",
    async (name) => {
      await open(
        [
          atom("Input", "name", { name: "Name", type: "string" }),
          atom("Text", "text"),
        ],
        [wire("name", "text", "Text"), wire("text", "output")],
        { ioValues: [{ name: "Name", ioValue: name, currentEquation: name }] },
      );
      expect(top.value.geometry).toBe(`text ${name}`);
    },
  );

  it("doesn't read names in the choice made in a dropdown", async () => {
    const round = { name: "Style", ioValue: "Round", currentEquation: "Round" };
    await open(
      [
        constant("Round"),
        atom("Input", "style", {
          name: "Style",
          type: "dropdown",
          options: ["Square", "Round"],
        }),
        atom("Text", "text"),
      ],
      [wire("style", "text", "Text"), wire("text", "output")],
      { ioValues: [round] },
    );
    expect(top.value.geometry).toBe("text Round");
  });
});
