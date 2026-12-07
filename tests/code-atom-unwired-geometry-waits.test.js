/**
 * A save stores "__GEOMETRY_INPUT__" for every geometry input. Loaded back
 * into a Code atom, that placeholder isn't a value: an input with nothing wired
 * in waits, as it did before the save, instead of the code running on nothing
 * and failing. Library molecules such as alzatin/Linear-Pattern carry an unused
 * example Code atom like this, and every copy of one failed once its project
 * had been saved and opened again.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/code-atom-unwired-geometry-waits.test.js
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { Status } from "../src/prototypes/observableEntity.js";
import { runTool } from "../src/agent/runtime.js";

const PLACEHOLDER = "__GEOMETRY_INPUT__";

const solid = {
  geometry: "stub-leaf",
  geometryType: "replicad.Shape3D",
  plane: null,
  color: "#5A5A5A",
  tags: [],
  bom: [],
};

/** The example in alzatin/Linear-Pattern: copies of Shape in a row. */
const PATTERN = `// Example Code
const Inputs = [
  { inputName: "Shape", type: "geometry", defaultValue: null },
  { inputName: "Number", type: "number", defaultValue: 5 },
];

let shapes = [];
for (let i = 0; i < Number; i++) {
  shapes.push(await Move(Shape, 10 * i, 0, 0));
}
return await Assembly(shapes);
`;

const output = (uniqueID) => ({ atomType: "Output", uniqueID, x: 0.9, y: 0.5 });
const circle = (uniqueID) => ({ atomType: "Circle", uniqueID, x: 0.2, y: 0.5 });
const wire = (ap1ID, ap2ID, ap2Name = "number or geometry") => ({
  ap1ID,
  ap2ID,
  ap2Name,
});
const saved = (values) =>
  Object.entries(values).map(([name, ioValue]) => ({ name, ioValue }));

/** A Code atom as a save stores it, with `values` for its inputs. */
function code(uniqueID, source, values, extra = {}) {
  return {
    atomType: "Code",
    uniqueID,
    x: 0.5,
    y: 0.5,
    interpreterVersion: 0,
    code: source,
    ...(values ? { ioValues: saved(values) } : {}),
    ...extra,
  };
}

/** A TypeScript Code atom, as a save stores it. */
const typescript = (uniqueID, signature, values) =>
  code(uniqueID, `function run(${signature}) { return 1; }`, values, {
    interpreterVersion: 1,
    compiledCode: `RUN_${uniqueID}`,
  });

let realCad;
/** Each run of a Code atom: its id and what it was given. */
let runs;
let top;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  runs = [];
  GlobalVariables.cad = {
    code: async (source, args, ...rest) => {
      runs.push({ id: rest.at(-1)?.__cadTaskMeta?.atomId, args });
      // The runners hand user code null for a missing shape, which Move rejects
      if (source.includes("Move(Shape") && !args.Shape?.geometry) {
        throw new Error(
          "Code execution failed: move-geometry value is undefined or null",
        );
      }
      return solid;
    },
    circle: async () => solid,
  };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
});

/** Open a project as the app does: `json`, or a project of these atoms. */
async function open(json, connectors = []) {
  if (Array.isArray(json)) {
    json = {
      atomType: "Molecule",
      uniqueID: "project",
      name: "Project",
      topLevel: true,
      unitsKey: "MM",
      allAtoms: json,
      allConnectors: connectors,
    };
  }
  top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize(json);
}

const settle = () =>
  runTool("wait_for_settle", { timeout_ms: 5000 }, { mode: "read" });

function find(id, molecule = top) {
  for (const atom of molecule.nodesOnTheScreen) {
    if (atom.uniqueID === id) return atom;
    const inner = atom.nodesOnTheScreen && find(id, atom);
    if (inner) return inner;
  }
  return null;
}

const runsOf = (id) => runs.filter((run) => run.id === id);

describe("A Code atom whose geometry input has nothing wired in", () => {
  it("waits in a library molecule instead of failing", async () => {
    await open(
      [
        output("project-output"),
        circle("circle"),
        {
          atomType: "GitHubMolecule",
          uniqueID: "pattern",
          name: "Linear-Pattern",
          x: 0.5,
          y: 0.5,
          unitsKey: "MM",
          parentRepo: { owner: "tester", repoName: "Linear-Pattern" },
          ioValues: saved({ Geometry: PLACEHOLDER }),
          allAtoms: [
            output("pattern-output"),
            {
              atomType: "Input",
              uniqueID: "geometry",
              name: "Geometry",
              type: "geometry",
            },
            code("used", PATTERN, { Shape: PLACEHOLDER, Number: 3 }),
            // Left over from the molecule's author, wired to nothing
            code("example", PATTERN, { Shape: PLACEHOLDER, Number: 5 }),
          ],
          allConnectors: [
            wire("geometry", "used", "Shape"),
            wire("used", "pattern-output"),
          ],
        },
      ],
      [
        wire("circle", "pattern", "Geometry"),
        wire("pattern", "project-output"),
      ],
    );

    const settled = await settle();

    expect(settled.errors).toEqual([]);
    expect(find("example").status).toBe(Status.WAITING);
    expect(runsOf("example")).toEqual([]);
    expect(runsOf("used").at(-1).args).toEqual({ Shape: solid, Number: 3 });
    expect(find("pattern").status).toBe(Status.READY);
    expect(top.status).toBe(Status.READY);
  });

  it("waits after a save and reopen, as it did when placed", async () => {
    await open([code("example", PATTERN)]);
    await settle();
    expect(find("example").status).toBe(Status.WAITING);

    const json = top.serialize();
    const example = json.allAtoms.find((atom) => atom.uniqueID === "example");
    expect(example.ioValues).toContainEqual({
      name: "Shape",
      ioValue: PLACEHOLDER,
    });
    await open(json);
    await settle();

    expect(find("example").status).toBe(Status.WAITING);
    expect(runs).toEqual([]);
  });

  it("waits for a shape a TypeScript atom requires", async () => {
    await open([
      typescript("shaped", "shape: Assembly, count: number = 2", {
        shape: PLACEHOLDER,
        count: 2,
      }),
    ]);
    await settle();

    expect(find("shaped").status).toBe(Status.WAITING);
    expect(runs).toEqual([]);
  });

  it("still runs without an optional TypeScript shape", async () => {
    await open([
      typescript("optional", "count: number = 2, extra?: Assembly", {
        count: 2,
        extra: PLACEHOLDER,
      }),
    ]);
    await settle();

    expect(find("optional").status).toBe(Status.READY);
    // As before, so its cached result is found again
    expect(runsOf("optional")[0].args).toEqual({
      count: 2,
      extra: PLACEHOLDER,
    });
  });

  it("still runs the oldest untyped inputs, which may stand for a lost number", async () => {
    // Every //Inputs:[...] input counts as geometry. Saves before October
    // replaced numbers typed into them with the placeholder, and this code
    // doesn't use height.
    await open([
      code("gear", "//Inputs:[teeth, step, height]\nreturn teeth * step;", {
        teeth: 11,
        step: 9.2,
        height: PLACEHOLDER,
      }),
    ]);
    await settle();

    expect(find("gear").status).toBe(Status.READY);
    expect(runsOf("gear")[0].args).toEqual({
      teeth: 11,
      step: 9.2,
      height: PLACEHOLDER,
    });
  });

  it("still runs code that checks for the placeholder by name", async () => {
    // As alzatin/fillet_in_BBox does: without a region, fillet every edge
    const filletInBox = `const Inputs = [
  { inputName: "shape", type: "geometry", defaultValue: null },
  { inputName: "region", type: "geometry", defaultValue: null },
];
if (region !== '__GEOMETRY_INPUT__') {
  return library[region];
}
return library[shape];
`;
    await open(
      [
        circle("circle"),
        code("fillet", filletInBox, {
          shape: PLACEHOLDER,
          region: PLACEHOLDER,
        }),
      ],
      [wire("circle", "fillet", "shape")],
    );
    await settle();

    expect(find("fillet").status).toBe(Status.READY);
    expect(runsOf("fillet").at(-1).args).toEqual({
      shape: solid,
      region: PLACEHOLDER,
    });
  });
});
