/**
 * The top bar's Save button changes color while there's something to save.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/save-button.test.jsx
 */
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { serializeProjectForChangeDetection } from "../src/js/projectSaveBaseline.js";
import { SaveButton } from "../src/components/secondary/TopMenu.jsx";

afterEach(() => {
  cleanup();
  GlobalVariables.topLevelMolecule = null;
  GlobalVariables.lastSavedProject = null;
  GlobalVariables.projectIsLoading = false;
});

it("shows unsaved changes until they're saved or undone", async () => {
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  const top = new Molecule({ owner: "tester", repoName: "Box" });
  top.loadedProjectKey = "tester/Box";
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Box" };
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  const save = () => {
    GlobalVariables.lastSavedProject = {
      projectKey: "tester/Box",
      json: serializeProjectForChangeDetection(top),
    };
  };
  save();

  render(<SaveButton onClick={() => {}} />);
  // Hidden at the width of a phone, which the test browser has
  const button = screen.getByRole("button", { hidden: true });
  const becomes = (unsaved) =>
    waitFor(
      () => {
        expect(button.classList.contains("is-unsaved")).toBe(unsaved);
        expect(/unsaved/.test(button.getAttribute("aria-label"))).toBe(unsaved);
      },
      { timeout: 5000 },
    );

  await becomes(false);
  const name = top.name;
  top.name = "Crate";
  await becomes(true);
  top.name = name; // undone
  await becomes(false);
  top.name = "Crate";
  await becomes(true);
  save();
  await becomes(false);

  // Half a project isn't a change to save
  GlobalVariables.projectIsLoading = true;
  top.name = "Chest";
  await new Promise((resolve) => setTimeout(resolve, 2000));
  await becomes(false);
}, 20000);
