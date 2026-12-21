import { describe, it, expect, beforeEach, vi } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";

// Import the atoms after GlobalVariables is loaded
let Input, Molecule, AttachmentPoint;

describe("Range valuetype for Input atoms", () => {
  let parentMolecule;

  beforeEach(async () => {
    // Dynamically import after GlobalVariables is available
    if (!Input) {
      Input = (await import("../src/molecules/input.js")).default;
      Molecule = (await import("../src/molecules/molecule.js")).default;
      AttachmentPoint = (await import("../src/prototypes/attachmentpoint.js"))
        .default;
    }

    // Create a mock parent molecule
    parentMolecule = new Molecule({
      x: 0.5,
      y: 0.5,
      parent: null,
      topLevel: true,
      uniqueID: GlobalVariables.generateUniqueID(),
    });
  });

  it("should add 'range' to available input type options", () => {
    const input = new Input({
      x: 0.3,
      y: 0.3,
      parent: parentMolecule,
      uniqueID: GlobalVariables.generateUniqueID(),
    });

    // Mock setInputChanged callback
    const setInputChanged = vi.fn();
    const params = input.createInputParams(setInputChanged);

    // Check that the type selector includes 'range'
    const typeParam = params[input.uniqueID + "type"];
    expect(typeParam).toBeDefined();
    expect(typeParam.options).toContain("range");
  });

  it("should create min/max controls when type is set to range", () => {
    const input = new Input({
      x: 0.3,
      y: 0.3,
      parent: parentMolecule,
      uniqueID: GlobalVariables.generateUniqueID(),
    });

    // Set type to range
    input.type = "range";
    input.min = 10;
    input.max = 50;

    const setInputChanged = vi.fn();
    const params = input.createInputParams(setInputChanged);

    // Check that min and max controls exist
    const minParam = params[input.uniqueID + "rangeMin"];
    const maxParam = params[input.uniqueID + "rangeMax"];

    expect(minParam).toBeDefined();
    expect(minParam.type).toBe("number");
    expect(minParam.value).toBe(10);
    expect(minParam.label).toBe("Min Value");

    expect(maxParam).toBeDefined();
    expect(maxParam.type).toBe("number");
    expect(maxParam.value).toBe(50);
    expect(maxParam.label).toBe("Max Value");
  });

  it("should initialize default min/max values when type is range", () => {
    const input = new Input({
      x: 0.3,
      y: 0.3,
      parent: parentMolecule,
      uniqueID: GlobalVariables.generateUniqueID(),
    });

    // Set type to range without setting min/max
    input.type = "range";

    const setInputChanged = vi.fn();
    const params = input.createInputParams(setInputChanged);

    const minParam = params[input.uniqueID + "rangeMin"];
    const maxParam = params[input.uniqueID + "rangeMax"];

    // Check that default values are set
    expect(input.min).toBe(0);
    expect(input.max).toBe(100);
    expect(minParam.value).toBe(0);
    expect(maxParam.value).toBe(100);
  });

  it("should serialize min and max values for range type", () => {
    const input = new Input({
      x: 0.3,
      y: 0.3,
      parent: parentMolecule,
      uniqueID: GlobalVariables.generateUniqueID(),
    });

    input.type = "range";
    input.min = 5;
    input.max = 95;

    const serialized = input.serialize();

    expect(serialized.type).toBe("range");
    expect(serialized.min).toBe(5);
    expect(serialized.max).toBe(95);
  });

  it("should preserve persisted import file type selection when rebuilding controls", () => {
    const input = new Input({
      x: 0.3,
      y: 0.3,
      parent: parentMolecule,
      uniqueID: GlobalVariables.generateUniqueID(),
      type: "import",
      fileType: "STL",
    });

    const setInputChanged = vi.fn();
    const params = input.createInputParams(setInputChanged);
    const fileTypeParam = params[input.uniqueID + "file_ops"];

    expect(input.importIndex).toBe(1);
    expect(fileTypeParam).toBeDefined();
    expect(fileTypeParam.value).toBe("STL");
  });

  it("should propagate min/max to parent attachment point options", () => {
    const input = new Input({
      x: 0.3,
      y: 0.3,
      parent: parentMolecule,
      uniqueID: GlobalVariables.generateUniqueID(),
    });

    // Create a simple mock parent AP (avoid AttachmentPoint constructor issues)
    input.parentAP = {
      options: {},
    };

    input.type = "range";
    input.min = 20;
    input.max = 80;

    const setInputChanged = vi.fn();
    const params = input.createInputParams(setInputChanged);

    // Trigger onChange for min
    const minParam = params[input.uniqueID + "rangeMin"];
    minParam.onChange(25);

    // Check that parentAP options were updated
    expect(input.parentAP.options.min).toBe(25);
    expect(input.parentAP.options.max).toBe(80);

    // Trigger onChange for max
    const maxParam = params[input.uniqueID + "rangeMax"];
    maxParam.onChange(85);

    expect(input.parentAP.options.min).toBe(25);
    expect(input.parentAP.options.max).toBe(85);
  });

  it("should create rangeSlider control for range type inputs in molecule", () => {
    // Set up minimal GlobalVariables.currentAWSnode to avoid errors
    GlobalVariables.currentAWSnode = {
      repoName: "test-repo",
      description: "Test description",
    };

    const molecule = new Molecule({
      x: 0.5,
      y: 0.5,
      parent: null,
      uniqueID: GlobalVariables.generateUniqueID(),
      topLevel: true,
    });

    // Create a simple mock attachment point (avoid constructor issues)
    const mockAP = {
      name: "testRange",
      valueType: "range",
      value: 50,
      options: { min: 0, max: 100, step: 1 },
      connectors: [],
      getValue: () => 50,
      setValue: (val) => {
        mockAP.value = val;
      },
    };

    molecule.inputs = [mockAP];

    // Create input params for the molecule
    const params = molecule.createInputParams();

    // Check that the rangeSlider control was created
    const rangeControl = params[molecule.uniqueID + "testRange"];
    expect(rangeControl).toBeDefined();
    expect(rangeControl.type).toBe("rangeSlider");
    expect(rangeControl.min).toBe(0);
    expect(rangeControl.max).toBe(100);
    expect(rangeControl.step).toBe(1);
    expect(rangeControl.value).toBe(50);
  });

  it("should give a molecule's slider the step from the decimals of min and max when it has none", () => {
    GlobalVariables.currentAWSnode = { repoName: "test-repo", description: "" };
    const mockAP = {
      name: "testRange",
      valueType: "range",
      value: 50,
      options: { min: 0, max: 113.9 },
      connectors: [],
      getValue: () => 50,
      setValue: () => {},
    };
    parentMolecule.inputs = [mockAP];
    const rangeControl =
      parentMolecule.createInputParams()[parentMolecule.uniqueID + "testRange"];
    expect(rangeControl.step).toBe(0.1);
  });

  describe("step", () => {
    /** A range Input from 0 to 113.9, as Folding_Couch's Back_Angle is saved. */
    const rangeInput = (values = {}, parent = parentMolecule) =>
      new Input({
        x: 0.3,
        y: 0.3,
        parent,
        uniqueID: GlobalVariables.generateUniqueID(),
        name: "Back_Angle",
        type: "range",
        min: 0,
        max: 113.9,
        ...values,
      });
    const sliderOf = (molecule) =>
      molecule.createInputParams()[molecule.uniqueID + "Back_Angle"];
    const stepParam = (input) =>
      input.createInputParams(vi.fn())[input.uniqueID + "rangeStep"];

    beforeEach(() => {
      GlobalVariables.currentAWSnode = {
        repoName: "test-repo",
        description: "",
      };
      GlobalVariables.undoCommandStack = [];
    });

    it("follows the decimals of min and max until one is set", () => {
      const input = rangeInput();
      expect(input.step).toBeUndefined();
      expect(input.parentAP.options).toEqual({ min: 0, max: 113.9, step: 0.1 });
      expect(sliderOf(parentMolecule)).toMatchObject({
        type: "rangeSlider",
        min: 0,
        max: 113.9,
        step: 0.1,
      });
      expect(stepParam(input)).toMatchObject({
        type: "number",
        label: "Step",
        value: 0.1,
      });

      // Whole-number ends step by 1
      const params = input.createInputParams(vi.fn());
      params[input.uniqueID + "rangeMax"].onChange(120);
      expect(sliderOf(parentMolecule).step).toBe(1);
      expect(stepParam(input).value).toBe(1);
    });

    it("gives the molecule's slider a step that's set", () => {
      const input = rangeInput();
      stepParam(input).onChange(5);
      expect(input.step).toBe(5);
      expect(sliderOf(parentMolecule)).toMatchObject({ max: 113.9, step: 5 });
      expect(stepParam(input).value).toBe(5);
      // Changing the ends keeps it
      input
        .createInputParams(vi.fn())
        [input.uniqueID + "rangeMax"].onChange(90);
      expect(sliderOf(parentMolecule).step).toBe(5);
    });

    it("saves a step once one is set, and restores it on load", () => {
      const input = rangeInput();
      expect(JSON.parse(JSON.stringify(input.serialize()))).not.toHaveProperty(
        "step",
      );
      stepParam(input).onChange(0.5);
      const saved = JSON.parse(JSON.stringify(input.serialize()));
      expect(saved).toMatchObject({
        type: "range",
        min: 0,
        max: 113.9,
        step: 0.5,
      });

      const reopened = new Molecule({
        x: 0.5,
        y: 0.5,
        parent: null,
        topLevel: true,
        uniqueID: GlobalVariables.generateUniqueID(),
      });
      const loaded = new Input({ ...saved, parent: reopened });
      expect(loaded.step).toBe(0.5);
      expect(sliderOf(reopened)).toMatchObject({
        min: 0,
        max: 113.9,
        step: 0.5,
      });
    });

    it("goes back to the step from the decimals when Step is 0 or empty, and undoes", async () => {
      const input = rangeInput({ step: 5 });
      parentMolecule.nodesOnTheScreen.push(input);
      expect(sliderOf(parentMolecule).step).toBe(5);

      stepParam(input).onChange(0);
      expect(input.step).toBeUndefined();
      expect(sliderOf(parentMolecule).step).toBe(0.1);
      expect(stepParam(input).value).toBe(0.1);
      expect(GlobalVariables.undoCommandStack).toHaveLength(1);

      await GlobalVariables.undoCommandStack.pop().undo();
      expect(input.step).toBe(5);
      expect(sliderOf(parentMolecule).step).toBe(5);

      stepParam(input).onChange("");
      expect(input.step).toBeUndefined();
      stepParam(input).onChange(-2);
      expect(input.step).toBeUndefined();
    });

    it("gives the molecule's slider the range's step when an Input becomes a range", () => {
      const input = new Input({
        x: 0.3,
        y: 0.3,
        parent: parentMolecule,
        uniqueID: GlobalVariables.generateUniqueID(),
        name: "Back_Angle",
      });
      input.min = 0;
      input.max = 2.5;
      input
        .createInputParams(vi.fn())
        [input.uniqueID + "type"].onChange("range");
      expect(input.parentAP.options).toEqual({ min: 0, max: 2.5, step: 0.1 });
    });
  });
});
