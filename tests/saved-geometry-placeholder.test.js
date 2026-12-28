/**
 * A save stores "__GEOMETRY_INPUT__" in place of each geometry input's value,
 * because shapes aren't saved. Opening the project again leaves an unwired
 * input empty, as it was before the save. A Readme with nothing wired into
 * "value" used to print the placeholder at the end of the project's README,
 * and the next save wrote it into README.md.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/saved-geometry-placeholder.test.js
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { ObservableEntity } from "../src/prototypes/observableEntity.js";
import { runTool } from "../src/agent/runtime.js";

const PLACEHOLDER = "__GEOMETRY_INPUT__";
const READ = { mode: "read" };
const NOTES = "Cut the side panels first.";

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
const molecule = (id, name, allAtoms, allConnectors = [], values = {}) =>
  atom("Molecule", id, {
    name,
    allAtoms: [atom("Output", `${id}-output`, { x: 0.9 }), ...allAtoms],
    allConnectors,
    ...values,
  });
const project = (allAtoms, allConnectors = []) =>
  molecule("project", "Project", allAtoms, allConnectors, {
    topLevel: true,
    unitsKey: "MM",
  });
const readme = (id, readMeText = NOTES) =>
  atom("Readme", id, { readMeText, x: 0.2 });
const circle = (id) => atom("Circle", id);

const shape = (geometry) => ({
  geometry,
  geometryType: "replicad.Shape3D",
  plane: null,
  color: "#5A5A5A",
  tags: [],
  bom: [],
});

let top;
let globals;

beforeEach(() => {
  globals = {};
  for (const key of ["cad", "pool", "meshRef", "displayScheduler"]) {
    globals[key] = GlobalVariables[key];
  }
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.resetView = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  GlobalVariables.cad = {
    circle: async (diameter) => shape(`circle-${diameter}`),
    // A Code atom's result here is its compiled code, so it can return text
    code: async (compiled) => compiled,
  };
});

afterEach(() => {
  Object.assign(GlobalVariables, globals);
});

/** Open a project as the app does, and wait until nothing is computing. */
async function open(json) {
  top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize(structuredClone(json));
  await settle();
}

/** Save the open project and open what was saved. */
async function reopen() {
  const saved = top.serialize();
  await open(saved);
  return saved;
}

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

function find(id, mol = top) {
  for (const a of mol.nodesOnTheScreen) {
    if (a.uniqueID === id) return a;
    const inner = a.nodesOnTheScreen && find(id, a);
    if (inner) return inner;
  }
  return null;
}

const input = (id, name) => find(id).inputs.find((ap) => ap.name === name);

/** The README as the agent's get_readme returns it. */
const agentReadme = async () => (await runTool("get_readme", {}, READ)).readme;

/** The README text a save writes to README.md. */
const savedReadme = async () =>
  (await top.requestReadme()).map((section) => section.readMeText).join("\n");

describe("a Readme in a project opened again", () => {
  it("leaves an unwired value out of the README", async () => {
    await open(
      project(
        [readme("notes"), circle("main")],
        [wire("main", "project-output")],
      ),
    );
    expect(await agentReadme()).toBe(NOTES);

    const saved = await reopen();
    const savedNotes = saved.allAtoms.find((a) => a.uniqueID === "notes");
    expect(savedNotes.ioValues).toEqual([
      { name: "value", ioValue: PLACEHOLDER },
    ]);

    expect(await agentReadme()).toBe(NOTES);
    expect(await savedReadme()).not.toContain(PLACEHOLDER);
    expect(input("notes", "value").getValue()).toBe(null);

    // And it stays out after saving and opening it once more
    await reopen();
    expect(await agentReadme()).toBe(NOTES);
  });

  it("still adds a number or text wired into the value", async () => {
    await open(
      project(
        [
          readme("count-notes", "Panels:"),
          atom("Constant", "count", { name: "Count", value: 7, x: 0.1 }),
          readme("wood-notes", "Wood:"),
          atom("Code", "wood", {
            interpreterVersion: 1,
            code: 'function run() { return "Birch plywood"; }',
            compiledCode: "Birch plywood",
            x: 0.1,
          }),
        ],
        [
          wire("count", "count-notes", "value"),
          wire("wood", "wood-notes", "value"),
        ],
      ),
    );
    const before = await agentReadme();
    expect(before).toContain("Panels:\n\n7");
    expect(before).toContain("Wood:\n\nBirch plywood");

    await reopen();
    expect(input("count-notes", "value").getValue()).toBe(7);
    expect(input("wood-notes", "value").getValue()).toBe("Birch plywood");
    expect(await agentReadme()).toBe(before);
    expect(await savedReadme()).not.toContain(PLACEHOLDER);
  });

  it("still makes a thumbnail of a shape wired into the value", async () => {
    const meshed = [];
    GlobalVariables.pool = {
      // For the check of each new shape: all valid
      proxy: async () => ({
        findInvalidParts: async (ids) => ({ checked: ids, invalid: [] }),
      }),
    };
    GlobalVariables.displayScheduler = {
      run: async (method, [value]) => {
        meshed.push(value);
        return { mesh: [] };
      },
    };
    GlobalVariables.meshRef = {
      current: { buildThumbnail: async () => "<svg>panel</svg>" },
    };

    await open(
      project(
        [readme("pictured"), circle("panel")],
        [wire("panel", "pictured", "value")],
      ),
    );
    await reopen();

    const [section] = await top.requestReadme();
    expect(section.svg).toBe("<svg>panel</svg>");
    expect(section.readMeText).toContain(NOTES);
    expect(section.readMeText).toContain("![readme](/readmepictured.svg");
    expect(section.readMeText).not.toContain(PLACEHOLDER);
    expect(meshed.at(-1)).toBe(find("panel").value);
  });
});

describe("other atoms in a project opened again", () => {
  it("keeps an unwired shape input of a molecule waiting", async () => {
    const part = molecule(
      "part",
      "Part",
      [atom("Input", "shape-in", { name: "Shape", type: "geometry" })],
      [wire("shape-in", "part-output")],
    );
    await open(project([part], [wire("part", "project-output")]));
    expect(find("shape-in").status).toBe("waiting");

    await reopen();
    expect(find("shape-in").status).toBe("waiting");
    expect(find("part").status).toBe("waiting");
    expect(input("part", "Shape").getValue()).toBe(null);
  });

  it("says an unwired Export has nothing to download", async () => {
    const exported = [];
    GlobalVariables.cad.downExport = async (geometry) => {
      exported.push(geometry);
      throw new Error("the exporter was called");
    };
    const messages = [];
    const notice = (event) => messages.push(event.detail.message);
    window.addEventListener("user-notification", notice);
    try {
      await open(project([atom("Export", "export")]));
      await reopen();
      await find("export").exportFile();
    } finally {
      window.removeEventListener("user-notification", notice);
    }
    expect(exported).toEqual([]);
    expect(messages).toEqual([
      expect.stringContaining("No geometry to export"),
    ]);
  });

  it("still gives a Code atom's unwired input the placeholder", async () => {
    // Code atoms run with it: legacy code may check for it by name
    const code = atom("Code", "pattern", {
      interpreterVersion: 0,
      code: "//Inputs:[Shape, Count];\nreturn Count;",
      ioValues: [
        { name: "Shape", ioValue: PLACEHOLDER },
        { name: "Count", ioValue: 3 },
      ],
    });
    await open(project([code]));
    expect(input("pattern", "Shape").getState()).toEqual({
      status: "ready",
      value: PLACEHOLDER,
    });
  });
});
