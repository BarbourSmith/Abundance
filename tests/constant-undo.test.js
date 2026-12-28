/**
 * Undoing a change to a Constant puts its old value back.
 *
 * A project saves only a Constant's value, not the text typed into its field
 * (its currentEquation), so a Constant opened from a project has no equation.
 * Undo used to restore that missing equation, which evaluates to 0: undoing an
 * agent's set_param on a Constant set it to 0, and the next autosave
 * committed the 0 to the user's repository.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/constant-undo.test.js
 */
import { beforeEach, describe, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { ObservableEntity } from "../src/prototypes/observableEntity.js";
import { runTool } from "../src/agent/runtime.js";

const EDIT = { mode: "edit" };

/** A Constant as a project saves it (only its value), feeding an Equation. */
const saved = {
  atomType: "Molecule",
  name: "Project",
  uniqueID: "project",
  topLevel: true,
  unitsKey: "MM",
  x: 0.5,
  y: 0.5,
  allAtoms: [
    {
      atomType: "Constant",
      name: "Bench_Length",
      uniqueID: "length",
      x: 0.2,
      y: 0.5,
      value: 2133.6,
    },
    {
      atomType: "Equation",
      uniqueID: "half",
      x: 0.5,
      y: 0.5,
      currentEquation: "x / 2",
    },
  ],
  allConnectors: [{ ap1ID: "length", ap2ID: "half", ap2Name: "x" }],
};

let top;

/** Wait until no atom changes status for a few ticks. */
async function settle() {
  let epoch = -1;
  let quiet = 0;
  while (quiet < 3) {
    await new Promise((r) => setTimeout(r, 10));
    quiet = ObservableEntity.statusEpoch === epoch ? quiet + 1 : 0;
    epoch = ObservableEntity.statusEpoch;
  }
}

/** Open a project as the app does, and wait until nothing is computing. */
async function open(json) {
  top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize(structuredClone(json));
  await settle();
}

const find = (id) => top.nodesOnTheScreen.find((a) => a.uniqueID === id);

/** The Constant's value field, as the properties panel shows it. */
const valueField = (constant) =>
  constant.createInputParams(() => {})[constant.uniqueID + "val"];

/** Change the Constant's value as typing into its field does. */
async function type(constant, text) {
  valueField(constant).onChange(text);
  await settle();
}

/** Undo as Ctrl+Z does. */
async function undo() {
  await GlobalVariables.currentMolecule.undo();
  await settle();
}

/** The Constant as the project would save it now. */
const savedConstant = () =>
  JSON.parse(JSON.stringify(top.serialize())).allAtoms.find(
    (a) => a.uniqueID === "length",
  );

beforeEach(() => {
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  GlobalVariables.undoCommandStack = [];
  GlobalVariables.undoCaptureStack = null;
});

describe("undoing a change to a Constant", () => {
  it("puts back the value of a Constant opened from a project", async () => {
    await open(saved);
    const length = find("length");
    expect(length.currentEquation).toBeUndefined();
    expect(length.value).toBe(2133.6);
    expect(find("half").value).toBe(1066.8);

    // Two changes in a row are one undo step
    await type(length, "2420.4");
    await type(length, "2500");
    expect(length.value).toBe(2500);
    expect(find("half").value).toBe(1250);
    expect(GlobalVariables.undoCommandStack).toHaveLength(1);

    await undo();
    expect(length.status).toBe("ready");
    expect(length.value).toBe(2133.6);
    expect(find("half").value).toBe(1066.8);
    expect(valueField(length).value).toBe(2133.6);
    // Saved as it was opened: its value, and no equation
    expect(savedConstant()).toMatchObject({ value: 2133.6 });
    expect(savedConstant()).not.toHaveProperty("currentEquation");

    // Making the change again, and undoing it again, works the same
    await type(length, "2420.4");
    expect(length.value).toBe(2420.4);
    expect(find("half").value).toBe(1210.2);
    await undo();
    expect(length.value).toBe(2133.6);
    expect(find("half").value).toBe(1066.8);
    expect(GlobalVariables.undoCommandStack).toHaveLength(0);
  });

  it("puts back an equation typed into the field", async () => {
    await open(saved);
    const length = find("length");
    await type(length, "2 * 3");
    expect(length.value).toBe(6);
    GlobalVariables.undoCommandStack = [];

    await type(length, "7");
    expect(length.value).toBe(7);
    await undo();
    expect(length.value).toBe(6);
    expect(length.currentEquation).toBe("2 * 3");
    expect(valueField(length).value).toBe("2 * 3");
    expect(find("half").value).toBe(3);
  });

  it("puts back the value when the agent's set_param is undone through the bridge", async () => {
    await open(saved);
    await runTool(
      "set_param",
      { atom: "Bench_Length", param: "Bench_Length", value: 2420.4 },
      EDIT,
    );
    await settle();
    expect(find("length").value).toBe(2420.4);
    expect(savedConstant()).toMatchObject({ value: 2420.4 });

    await runTool("undo", {}, EDIT);
    await settle();
    expect(find("length").value).toBe(2133.6);
    expect(find("half").value).toBe(1066.8);
    // What an autosave would commit
    expect(savedConstant()).toMatchObject({ value: 2133.6 });
  });
});
