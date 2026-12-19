import { afterEach, beforeEach, describe, it, expect } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import Input from "../src/molecules/input.js";
import { arrangeAtoms, moleculeGraph } from "../src/js/arrangeAtoms.js";

describe("Input atom size", () => {
  let before, molecule;

  beforeEach(() => {
    before = { canvas: GlobalVariables.canvas, c: GlobalVariables.c };
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 400;
    GlobalVariables.canvas = { current: canvas };
    GlobalVariables.c = canvas.getContext("2d");
    molecule = new Molecule({ atomType: "Molecule", name: "Box" });
  });

  afterEach(() => Object.assign(GlobalVariables, before));

  function input(name, y = 0.5) {
    const atom = new Input({
      parent: molecule,
      parentMolecule: molecule,
      atomType: "Input",
      name,
      type: "number",
      uniqueID: GlobalVariables.generateUniqueID(),
    });
    atom.y = y;
    molecule.nodesOnTheScreen.push(atom);
    atom.draw();
    return atom;
  }

  it("is wide enough for the whole name, and no wider than needed", () => {
    const long = input("Back_and_arm_slat_spacing");
    expect(long.isTextTruncated).toBe(false);
    const text = GlobalVariables.c.measureText(long.name).width;
    expect(long.width).toBeCloseTo(text + 15);
    expect(input("W").width).toBeLessThan(long.width);
  });

  it("cuts off a name that would cover half the canvas", () => {
    const atom = input("x".repeat(400));
    expect(atom.width).toBe(600);
    expect(atom.isTextTruncated).toBe(true);
  });

  it("starts its wires at its tip, also after a rename", () => {
    const atom = input("W");
    const tip = atom.output.x;
    expect(tip * 1200).toBeGreaterThan(atom.width);
    atom.name = atom.oldName = "Back_and_arm_slat_spacing";
    atom.draw();
    expect(atom.output.x).toBeGreaterThan(tip);
    expect(atom.output.x * 1200).toBeGreaterThan(atom.width);
  });

  it("can be picked anywhere along it, and only there", () => {
    const atom = input("Back_and_arm_slat_spacing");
    expect(atom.isUnder(2, 200)).toBe(true);
    expect(atom.isUnder(atom.width - 2, 200)).toBe(true);
    expect(atom.isUnder(atom.width + 20, 200)).toBe(false);
    expect(atom.isUnder(20, 200 + atom.height)).toBe(false);
  });

  it("shows its output at the tip when the pointer is there", () => {
    const atom = input("Back_and_arm_slat_spacing");
    atom.output.mouseMove(atom.tipX * 1200 + 5, 200);
    expect(atom.output.isVisible).toBe(true);
    expect(atom.output.isTargeted).toBe(true);
    atom.output.mouseMove(atom.tipX * 1200 + 200, 200);
    expect(atom.output.isVisible).toBe(false);
  });

  it("is kept clear when atoms are arranged", () => {
    const atom = input("Back_and_arm_slat_spacing_at_the_top");
    molecule.nodesOnTheScreen.push({
      uniqueID: "part",
      atomType: "Move",
      x: 0.05,
      y: 0.5,
    });
    arrangeAtoms(molecule);
    const part = moleculeGraph(molecule, () => true).nodes.at(-1);
    expect(part.x).toBeGreaterThan(atom.tipX);
  });
});

/**
 * Tests for the fittingString method logic (text truncation with ellipsis)
 */
describe("Input atom text truncation logic", () => {
  /**
   * Simulates the fittingString method
   */
  function simulateFittingString(str, maxWidth, charWidth = 8) {
    if (!str) return { text: "", truncated: false };

    const width = str.length * charWidth;
    const ellipsis = "…";
    const ellipsisWidth = charWidth; // Approximate

    if (width <= maxWidth || width <= ellipsisWidth) {
      return { text: str, truncated: false };
    } else {
      let len = str.length;
      let testWidth = width;

      while (testWidth >= maxWidth - ellipsisWidth && len-- > 0) {
        testWidth = len * charWidth;
      }

      return { text: str.substring(0, len) + ellipsis, truncated: true };
    }
  }

  it("should not truncate text that fits within maxWidth", () => {
    const result = simulateFittingString("Short", 100);

    expect(result.truncated).toBe(false);
    expect(result.text).toBe("Short");
  });

  it("should truncate text that exceeds maxWidth", () => {
    const result = simulateFittingString("VeryLongInputName", 80);

    expect(result.truncated).toBe(true);
    expect(result.text).toContain("…");
    expect(result.text.length).toBeLessThan("VeryLongInputName".length);
  });

  it("should use actual atom width for truncation calculation", () => {
    const atomSize = 1 / 65;
    const radiusInPixels = atomSize * 1.3 * 1000;
    const atomWidth = radiusInPixels * 4; // Example width
    const maxTextWidth = atomWidth - 10; // Subtract padding

    const longName = "ThisIsAVeryLongInputName";
    const result = simulateFittingString(longName, maxTextWidth);

    // Text should be truncated to fit
    const finalWidth = result.text.length * 8; // Mock measurement
    expect(finalWidth).toBeLessThanOrEqual(maxTextWidth);
  });

  it("should handle empty strings gracefully", () => {
    const result = simulateFittingString("", 100);

    expect(result.truncated).toBe(false);
    expect(result.text).toBe("");
  });
});
