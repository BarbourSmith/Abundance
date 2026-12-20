/**
 * The README has a menu of its own, instead of a row among a molecule's
 * parameters, and the project's name isn't repeated under the panel's title.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/readme-menu.test.jsx
 */
import React from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import GlobalVariables from "../src/js/globalvariables.js";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import ReadmePanel from "../src/components/secondary/ReadmePanel.jsx";

let before;
beforeEach(() => {
  const { currentAWSnode, currentMolecule } = GlobalVariables;
  before = { currentAWSnode, currentMolecule };
  GlobalVariables.currentAWSnode = { parentRepo: null };
});
afterEach(() => {
  cleanup();
  Object.assign(GlobalVariables, before);
});

function molecule(name, topLevel, text) {
  const made = new Molecule({ atomType: "Molecule", name, topLevel });
  made.compiledReadme = text ? [{ readMeText: text }] : [];
  return made;
}
const labels = (atom) =>
  Object.values(atom.createInputParams(() => {})).map(({ label }) => label);

it("leaves the README and the project's name out of the parameters", () => {
  expect(labels(molecule("Sofa", true, "Sit on it"))).toEqual([]);
  expect(labels(molecule("Leg", false, "Four of these"))).toEqual([
    "Molecule Name",
  ]);
});

it("shows the selected molecule's README", () => {
  render(<ReadmePanel activeAtom={molecule("Leg", false, "Four of these")} />);
  expect(screen.getByText("Leg Readme")).toBeTruthy();
  expect(screen.getByText("Four of these")).toBeTruthy();
});

it("shows the open molecule's README while another atom is selected", () => {
  GlobalVariables.currentMolecule = molecule("Sofa", true, "Sit on it");
  render(<ReadmePanel activeAtom={{ atomType: "Move" }} />);
  expect(screen.getByText("Project Readme")).toBeTruthy();
  expect(screen.getByText("Sit on it")).toBeTruthy();
});

it("says when there's no README", () => {
  render(<ReadmePanel activeAtom={molecule("Sofa", true)} />);
  expect(screen.getByText("No README available.")).toBeTruthy();
});
