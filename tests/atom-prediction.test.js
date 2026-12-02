// Test file for atomPrediction.js
import { describe, it, expect } from "vitest";
import { getPredictedAtoms } from "../src/js/atomPrediction.js";
// Load the atom classes in the app's order; atom.js alone hits an import cycle.
import "../src/prototypes/attachmentpoint.js";
import "../src/molecules/molecule.js";
import Atom from "../src/prototypes/atom.js";

describe("Atom Predictions", () => {
  it("should return empty array for Readme atom", () => {
    const predictions = getPredictedAtoms("Readme");
    expect(predictions).toEqual([]);
    expect(predictions.length).toBe(0);
  });

  it("should return predictions for atoms with outputs", () => {
    // Circle has geometry output, should have predictions
    const circlePredictions = getPredictedAtoms("Circle");
    expect(circlePredictions.length).toBeGreaterThan(0);
    expect(circlePredictions).toContain("Extrude");

    // Extrude has geometry output, should have predictions
    const extrudePredictions = getPredictedAtoms("Extrude");
    expect(extrudePredictions.length).toBeGreaterThan(0);
    expect(extrudePredictions).toContain("Move");
  });

  it("should return empty array for atoms without predictions defined", () => {
    const predictions = getPredictedAtoms("NonExistentAtom");
    expect(predictions).toEqual([]);
  });

  it("should return Extrude, Move, and Rotate for GitHubMolecule", () => {
    const predictions = getPredictedAtoms("GitHubMolecule");
    expect(predictions).toEqual(["Extrude", "Move", "Rotate"]);
  });

  it("should handle Add-BOM-Tag predictions", () => {
    // Add-BOM-Tag should still have predictions
    const bomPredictions = getPredictedAtoms("Add-BOM-Tag");
    expect(bomPredictions.length).toBeGreaterThan(0);
  });

  it("should validate all prediction arrays are arrays", () => {
    const atomTypes = [
      "Circle",
      "Rectangle",
      "Extrude",
      "Move",
      "Readme",
      "Tag",
      "Assembly",
    ];

    atomTypes.forEach((atomType) => {
      const predictions = getPredictedAtoms(atomType);
      expect(Array.isArray(predictions)).toBe(true);
    });
  });

  it("suggests nothing after a Gcode atom, which has no output", () => {
    expect(getPredictedAtoms("Gcode")).toEqual([]);
    const atom = Object.create(Atom.prototype);
    atom.atomType = "Gcode";
    atom.uniqueID = "g";
    // No empty suggestions section either
    expect(atom.createPredictedParams()).toEqual({});
  });
});
