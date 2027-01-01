/**
 * Design and Fabricate pressed before the project has loaded.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/canvas-switch-loading.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { page } from "@vitest/browser/context";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import CanvasSwitch from "../src/components/secondary/CanvasSwitch.jsx";

const setActiveAtom = vi.hoisted(() => vi.fn());
vi.mock("../src/contexts/index.js", () => ({
  useAppState: () => ({ setActiveAtom }),
}));

const setExpandedMenu = vi.fn();
let realCad;
let top;

beforeEach(async () => {
  await page.viewport(1200, 760); // narrow bars hide the pressed tab
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = vi.fn();
  GlobalVariables.cad = { _pendingCalls: [], cancelAll: vi.fn() };
  // As while the project's file is on its way
  top = new Molecule({ owner: "tester", repoName: "Box" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
});

afterEach(() => {
  cleanup();
  GlobalVariables.cad = realCad;
  GlobalVariables.topLevelMolecule = null;
  GlobalVariables.currentMolecule = null;
  vi.clearAllMocks();
});

const show = (state) =>
  render(
    <MemoryRouter initialEntries={[{ pathname: "/tester/Box", state }]}>
      <CanvasSwitch setExpandedMenu={setExpandedMenu} />
    </MemoryRouter>,
  );
const button = (name) => screen.getByRole("button", { name });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const load = () =>
  top.deserialize({ uniqueID: "id-1", topLevel: true, allAtoms: [] });

async function opensOnceLoaded() {
  await wait(250);
  expect(GlobalVariables.currentMolecule).toBe(top);
  expect(top.fabrication).toBeFalsy();
  expect(button("Fabricate").disabled).toBe(true);
  await load();
  await vi.waitFor(() => expect(setExpandedMenu).toHaveBeenCalledWith("params"));
  expect(GlobalVariables.currentMolecule).toBe(top.fabrication);
  await vi.waitFor(() =>
    expect(button("Fabricate").getAttribute("aria-pressed")).toBe("true"),
  );
}

it("opens Fabricate once the project has loaded", async () => {
  show();
  fireEvent.click(button("Fabricate"));
  await opensOnceLoaded();
});

it("does so when coming from Collaborate too, with no project yet", async () => {
  GlobalVariables.topLevelMolecule = null;
  GlobalVariables.currentMolecule = null;
  show({ canvas: "fabricate" });
  await wait(150);
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await opensOnceLoaded();
});

it("does nothing if the page was left before that", async () => {
  const { unmount } = show();
  fireEvent.click(button("Fabricate"));
  unmount();
  await load();
  await wait(250);
  expect(top.fabrication).toBeFalsy();
});
