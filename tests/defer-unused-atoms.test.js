/**
 * An atom is computed only when something needs its result: its molecule's
 * output, a download the project offers (Export, Gcode), the README, or the
 * user opening its molecule (see src/js/demand.js). Everything else is
 * deferred: it keeps the DISABLED status until something needs it, and
 * changes upstream don't recompute it.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/defer-unused-atoms.test.js
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import Gcode from "../src/molecules/gcode.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { ObservableEntity } from "../src/prototypes/observableEntity.js";
import { isStale, offeredSinks } from "../src/js/demand.js";
import { runTool } from "../src/agent/runtime.js";

const READ = { mode: "read" };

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
const output = (id) => atom("Output", id, { x: 0.9 });
const circle = (id, values) => atom("Circle", id, values);
const molecule = (id, name, allAtoms, allConnectors = [], values = {}) =>
  atom("Molecule", id, {
    name,
    allAtoms: [output(`${id}-output`), ...allAtoms],
    allConnectors,
    ...values,
  });
const project = (allAtoms, allConnectors = []) =>
  molecule("project", "Project", allAtoms, allConnectors, {
    topLevel: true,
    unitsKey: "MM",
  });

let realCad;
let top;
/** The atoms the CAD worker was asked to compute, in order. */
let computed;

const shape = (geometry) => ({
  geometry,
  geometryType: "replicad.Shape3D",
  plane: null,
  color: "#5A5A5A",
  tags: [],
  bom: [],
});

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.resetView = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  computed = [];
  const record = (args) => computed.push(args.at(-1)?.__cadTaskMeta?.atomId);
  GlobalVariables.cad = {
    circle: async (...args) => {
      record(args);
      return shape(`circle-${args[0]}`);
    },
    code: async (compiled, inputs, ...rest) => {
      record(rest);
      if (compiled === "FAIL") throw new Error("this code fails");
      return inputs.a ?? inputs.shape ?? shape("code");
    },
    visExport: async (...args) => {
      record(args);
      return args[0];
    },
  };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
  vi.restoreAllMocks();
});

/** Open a project as the app does, and wait until nothing is computing. */
async function open(json) {
  top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  await top.deserialize(structuredClone(json));
  await settle();
}

/** Wait until no atom changes status for a few ticks (the CAD stub answers at once). */
async function settle() {
  let epoch = -1;
  let quiet = 0;
  while (quiet < 3) {
    await new Promise((r) => setTimeout(r, 10));
    quiet = ObservableEntity.statusEpoch === epoch ? quiet + 1 : 0;
    epoch = ObservableEntity.statusEpoch;
  }
}

function search(id, mol) {
  for (const a of mol.nodesOnTheScreen) {
    if (a.uniqueID === id) return a;
    const inner = a.nodesOnTheScreen && search(id, a);
    if (inner) return inner;
  }
  return null;
}

function find(id) {
  const found = search(id, top);
  if (!found) throw new Error(`no atom ${id}`);
  return found;
}

const status = (id) => find(id).status;

function enter(id) {
  const mol = find(id);
  mol.doubleClick(
    GlobalVariables.widthToPixels(mol.x),
    GlobalVariables.heightToPixels(mol.y),
  );
  expect(GlobalVariables.currentMolecule).toBe(mol);
}

function leave() {
  GlobalVariables.currentMolecule.goToParentMolecule();
}

/**
 * Project > Part (feeds the output) > Spare (a molecule whose output nothing
 * uses). Each has an atom wired to its output and one wired to nothing.
 */
const nested = project(
  [
    molecule(
      "part",
      "Part",
      [
        circle("part-shape"),
        circle("part-dead", { ioValues: [{ name: "diameter", ioValue: 3 }] }),
        molecule(
          "spare",
          "Spare",
          [
            circle("spare-shape", {
              ioValues: [{ name: "diameter", ioValue: 4 }],
            }),
            circle("spare-dead", {
              ioValues: [{ name: "diameter", ioValue: 5 }],
            }),
          ],
          [wire("spare-shape", "spare-output")],
        ),
      ],
      [wire("part-shape", "part-output")],
    ),
  ],
  [wire("part", "project-output")],
);

describe("deferring what nothing uses", () => {
  it("computes only what reaches an output, and a child molecule nothing uses not at all", async () => {
    await open(nested);
    expect(top.status).toBe("ready");
    expect(status("part-shape")).toBe("ready");
    expect(status("part-dead")).toBe("disabled");
    expect(status("spare")).toBe("disabled");
    expect(status("spare-shape")).toBe("disabled");
    expect(status("spare-dead")).toBe("disabled");
    expect(computed).toEqual(["part-shape"]);
  });

  it("computes everything at the top level, which counts as open", async () => {
    await open(
      project(
        [circle("used"), circle("unused", { ioValues: [] })],
        [wire("used", "project-output")],
      ),
    );
    expect(status("used")).toBe("ready");
    expect(status("unused")).toBe("ready");
  });

  it("finishes the progress count without the deferred atoms", async () => {
    await open(nested);
    const [ready, total] = top.getCompletionTuple();
    expect(ready).toBe(total);
    const [partReady, partTotal] = find("part").getCompletionTuple();
    expect(partReady).toBe(partTotal);
  });

  it("computes a child molecule's output when its parent is opened, and the rest when it is opened itself", async () => {
    await open(nested);
    enter("part");
    await settle();
    expect(status("part-dead")).toBe("ready");
    expect(status("spare")).toBe("ready");
    expect(status("spare-shape")).toBe("ready");
    expect(status("spare-dead")).toBe("disabled");

    enter("spare");
    await settle();
    expect(status("spare-dead")).toBe("ready");
  });

  it("defers again what nothing uses once the user leaves, keeping its result", async () => {
    await open(nested);
    enter("part");
    enter("spare");
    await settle();
    const deadValue = find("spare-dead").value;

    leave(); // back in Part: Spare's output is still needed, its dead end isn't
    expect(status("spare-shape")).toBe("ready");
    expect(status("spare-dead")).toBe("disabled");
    expect(find("spare-dead").value).toBe(deadValue);

    leave(); // back at the top: only Part's output is needed
    expect(status("part-shape")).toBe("ready");
    expect(status("part-dead")).toBe("disabled");
    expect(status("spare")).toBe("disabled");
    expect(status("spare-shape")).toBe("disabled");
    expect(top.status).toBe("ready");
  });
});

describe("names", () => {
  it("computes a constant used by name, with no wires, in any molecule around the atom", async () => {
    await open(
      project(
        [
          atom("Constant", "outer-size", { name: "OuterSize", value: 7 }),
          molecule(
            "part",
            "Part",
            [
              atom("Constant", "size", { name: "Size", value: 6 }),
              atom("Constant", "unused", { name: "Unused", value: 1 }),
              circle("by-inner", {
                ioValues: [
                  { name: "diameter", ioValue: 1, currentEquation: "Size" },
                ],
              }),
              circle("by-outer", {
                ioValues: [
                  {
                    name: "diameter",
                    ioValue: 1,
                    currentEquation: "OuterSize * 2",
                  },
                ],
              }),
              atom("Code", "both", {
                interpreterVersion: 1,
                code: "function run(a: Assembly, b: Assembly) { return a }",
                compiledCode: "PASS",
              }),
            ],
            [
              wire("by-inner", "both", "a"),
              wire("by-outer", "both", "b"),
              wire("both", "part-output"),
            ],
          ),
        ],
        [wire("part", "project-output")],
      ),
    );
    expect(top.status).toBe("ready");
    expect(status("size")).toBe("ready");
    expect(find("by-inner").value.geometry).toBe("circle-6");
    expect(find("by-outer").value.geometry).toBe("circle-14");
    expect(status("unused")).toBe("disabled");
  });

  it("computes a molecule's input whose equation names a deferred constant and inputs already computed", async () => {
    // Block's input H = K + A + B, where K is a constant in Part nothing has
    // needed yet, and A and B are inputs of Holder already computed for
    // another atom. Switching on K completes H's value before A and B are
    // looked at.
    await open(
      project(
        [
          molecule(
            "part",
            "Part",
            [
              atom("Constant", "k", { name: "K", value: 5 }),
              molecule(
                "holder",
                "Holder",
                [
                  atom("Input", "a", { name: "A", type: "number" }),
                  atom("Input", "b", { name: "B", type: "number" }),
                  circle("first", {
                    ioValues: [
                      {
                        name: "diameter",
                        ioValue: 1,
                        currentEquation: "A + B",
                      },
                    ],
                  }),
                  molecule(
                    "block",
                    "Block",
                    [
                      atom("Input", "h", { name: "H", type: "number" }),
                      circle("tall", {
                        ioValues: [
                          {
                            name: "diameter",
                            ioValue: 1,
                            currentEquation: "H",
                          },
                        ],
                      }),
                    ],
                    [wire("tall", "block-output")],
                    {
                      ioValues: [
                        { name: "H", ioValue: 1, currentEquation: "K + A + B" },
                      ],
                    },
                  ),
                ],
                [wire("first", "holder-output")],
                {
                  ioValues: [
                    { name: "A", ioValue: 2 },
                    { name: "B", ioValue: 3 },
                  ],
                },
              ),
            ],
            [wire("holder", "part-output")],
          ),
        ],
        [wire("part", "project-output")],
      ),
    );
    expect(status("a")).toBe("ready");
    expect(status("k")).toBe("disabled");
    expect(status("block")).toBe("disabled");

    // Wired in later, as an agent might
    find("holder").placeConnector(wire("block", "holder-output"), true);
    await settle();
    expect(status("h")).toBe("ready");
    expect(find("tall").value.geometry).toBe("circle-10");
    expect(top.status).toBe("ready");
  });

  it("computes what feeds an outer molecule's input an Equation atom uses by name", async () => {
    await open(
      project(
        [
          circle("unused-source"),
          atom("Equation", "width-source", { currentEquation: "4 + 5" }),
          molecule(
            "part",
            "Part",
            [
              atom("Input", "width", { name: "Width", type: "number" }),
              atom("Input", "spare", { name: "Spare", type: "geometry" }),
              molecule(
                "inner",
                "Inner",
                [
                  atom("Equation", "double", { currentEquation: "Width * 2" }),
                  circle("sized"),
                ],
                [
                  wire("double", "sized", "diameter"),
                  wire("sized", "inner-output"),
                ],
              ),
            ],
            [wire("inner", "part-output")],
          ),
        ],
        [
          wire("width-source", "part", "Width"),
          wire("unused-source", "part", "Spare"),
          wire("part", "project-output"),
        ],
      ),
    );
    expect(top.status).toBe("ready");
    expect(find("sized").value.geometry).toBe("circle-18");
    expect(status("width")).toBe("ready");
    // Part's unused input (fed from the top level, which computes it anyway)
    expect(status("spare")).toBe("disabled");
  });
});

describe("downloads and the README", () => {
  const exportIn = (id, extra = {}) =>
    molecule(
      id,
      id,
      [
        circle(`${id}-shape`, { ioValues: [{ name: "diameter", ioValue: 2 }] }),
        atom("Export", `${id}-export`),
      ],
      [wire(`${id}-shape`, `${id}-export`, "geometry")],
      extra,
    );

  it("computes an Export atom and what it exports, in a molecule nothing uses", async () => {
    await open(
      project(
        [molecule("part", "Part", [exportIn("deep")]), circle("main")],
        [wire("main", "project-output")],
      ),
    );
    expect(status("deep")).toBe("disabled"); // its output isn't needed
    expect(status("deep-shape")).toBe("ready");
    expect(status("deep-export")).toBe("ready");
    expect(offeredSinks(top).map((a) => a.uniqueID)).toContain("deep-export");
  });

  it("leaves an Export atom inside a GitHub molecule deferred: the project doesn't offer it", async () => {
    await open(
      project(
        [
          molecule("part", "Part", [
            exportIn("library", {
              atomType: "GitHubMolecule",
              parentRepo: { owner: "tester", repoName: "Library" },
            }),
          ]),
          circle("main"),
        ],
        [wire("main", "project-output")],
      ),
    );
    expect(status("library-export")).toBe("disabled");
    expect(status("library-shape")).toBe("disabled");
  });

  it("generates G-code at once, with what it needs, in a molecule nothing uses", async () => {
    const generated = vi
      .spyOn(Gcode.prototype, "_generateGcode")
      .mockImplementation(async function () {
        this.gcodeGenerated = true;
        this.setReady(this.findIOValue("geometry"));
      });
    await open(
      project(
        [
          molecule(
            "part",
            "Part",
            [
              circle("sheet", { ioValues: [{ name: "diameter", ioValue: 9 }] }),
              molecule(
                "cut",
                "Cut",
                [circle("cut-shape"), atom("Gcode", "gcode")],
                [wire("cut-shape", "gcode", "geometry")],
              ),
            ],
            [wire("sheet", "part-output")],
          ),
        ],
        [wire("part", "project-output")],
      ),
    );
    expect(status("cut")).toBe("disabled");
    expect(status("gcode")).toBe("ready");
    expect(status("cut-shape")).toBe("ready");
    expect(generated).toHaveBeenCalledTimes(1);
  });

  it("computes what a Readme atom shows, in a molecule nothing uses", async () => {
    await open(
      project(
        [
          molecule("part", "Part", [
            molecule(
              "notes",
              "Notes",
              [
                circle("pictured"),
                atom("Readme", "readme", { readMeText: "About this part" }),
              ],
              [wire("pictured", "readme", "value")],
            ),
          ]),
          circle("main"),
        ],
        [wire("main", "project-output")],
      ),
    );
    expect(status("readme")).toBe("ready");
    expect(status("pictured")).toBe("ready");
    expect(status("notes")).toBe("disabled");
  });
});

describe("sweeping the geometry cache", () => {
  it("keeps the shapes of a download computed inside a molecule nothing uses", async () => {
    await open(
      project(
        [
          molecule("part", "Part", [
            molecule(
              "deep",
              "Deep",
              [
                circle("deep-shape", {
                  ioValues: [{ name: "diameter", ioValue: 2 }],
                }),
                atom("Export", "deep-export"),
              ],
              [wire("deep-shape", "deep-export", "geometry")],
            ),
          ]),
          circle("main"),
        ],
        [wire("main", "project-output")],
      ),
    );
    expect(status("deep")).toBe("disabled");
    const kept = top.deepGeomList().map((value) => value.geometry);
    expect(kept).toContain("circle-2");
  });

  it("keeps the shapes deferred atoms last computed", async () => {
    await open(nested);
    enter("part");
    enter("spare");
    await settle();
    leave();
    leave();
    expect(status("spare-dead")).toBe("disabled");
    const kept = top.deepGeomList().map((value) => value.geometry);
    expect(kept).toContain("circle-5");
  });
});

describe("changes upstream", () => {
  const withSource = project(
    [
      atom("Constant", "size", { name: "Size", value: 10 }),
      molecule(
        "part",
        "Part",
        [
          circle("part-shape"),
          circle("part-dead", {
            ioValues: [
              { name: "diameter", ioValue: 10, currentEquation: "Size" },
            ],
          }),
        ],
        [wire("part-shape", "part-output")],
      ),
    ],
    [wire("part", "project-output")],
  );

  it("marks a deferred atom stale instead of computing it, and computes it when its molecule is opened", async () => {
    await open(withSource);
    enter("part");
    await settle();
    leave();
    const dead = find("part-dead");
    expect(dead.status).toBe("disabled");
    expect(isStale(dead)).toBe(false);
    expect(dead.value.geometry).toBe("circle-10");

    computed = [];
    const size = find("size");
    size.setReady(12);
    await settle();
    expect(computed).not.toContain("part-dead");
    expect(dead.status).toBe("disabled");
    expect(isStale(dead)).toBe(true);

    enter("part");
    await settle();
    expect(dead.value.geometry).toBe("circle-12");
    expect(isStale(dead)).toBe(false);
  });

  it("computes a deferred atom when something being computed is wired to it", async () => {
    await open(nested);
    const part = find("part");
    part.placeConnector(wire("part-dead", "part-output"), true);
    await settle();
    expect(status("part-dead")).toBe("ready");
    expect(top.value.geometry).toBe("circle-3");
  });
});

describe("saving", () => {
  /** A molecule nothing uses, holding saved picks and values. */
  const withSavedData = project(
    [
      molecule(
        "outer",
        "Outer",
        [
          circle("main"),
          molecule(
            "part",
            "Part",
            [
              atom("Constant", "size", { name: "Size", value: 8 }),
              molecule(
                "fillet",
                "Fillet",
                [
                  atom("Input", "edges", {
                    name: "Edges",
                    type: "edgeselect",
                    selectedEdgeData: { 0: [3, 7] },
                  }),
                  atom("Code", "rounded", {
                    interpreterVersion: 1,
                    code: "function run(shape: Assembly, radius: number) { return shape }",
                    compiledCode: "PASS",
                    ioValues: [
                      { name: "shape", ioValue: "__GEOMETRY_INPUT__" },
                      { name: "radius", ioValue: 8, currentEquation: "Size" },
                    ],
                  }),
                ],
                [
                  wire("edges", "rounded", "shape"),
                  wire("rounded", "fillet-output"),
                ],
              ),
              circle("held", {
                ioValues: [
                  { name: "diameter", ioValue: 8, currentEquation: "Size" },
                ],
              }),
              atom("Move", "moved", {
                ioValues: [{ name: "xDist", ioValue: 16 }],
              }),
            ],
            [wire("held", "fillet", "Edges"), wire("fillet", "part-output")],
          ),
        ],
        [wire("main", "outer-output")],
      ),
    ],
    [wire("outer", "project-output")],
  );

  it("saves the same picks and values for deferred atoms, before and after reopening", async () => {
    await open(withSavedData);
    expect(status("part")).toBe("disabled");
    expect(status("size")).toBe("disabled");
    expect(status("fillet")).toBe("disabled");
    expect(status("edges")).toBe("disabled");
    const saved = top.serialize();
    await open(saved);
    expect(top.serialize()).toEqual(saved);
    expect(find("edges").selectedEdgeData).toEqual({ 0: [3, 7] });
    const radius = find("rounded").inputs.find((i) => i.name === "radius");
    expect(radius.currentEquation).toBe("Size");
  });

  it("saves what it loaded, picks included, for deferred atoms", async () => {
    await open(withSavedData);
    const original = structuredClone(withSavedData);
    const byId = (json, id) => {
      for (const a of json.allAtoms ?? []) {
        if (a.uniqueID === id) return a;
        const inner = byId(a, id);
        if (inner) return inner;
      }
      return null;
    };
    const saved = top.serialize();
    expect(byId(saved, "edges").selectedEdgeData).toEqual({ 0: [3, 7] });
    expect(byId(saved, "held").ioValues).toEqual(
      byId(original, "held").ioValues,
    );
    expect(byId(saved, "rounded").ioValues).toEqual(
      expect.arrayContaining(byId(original, "rounded").ioValues),
    );
    expect(byId(saved, "moved").ioValues).toEqual(
      expect.arrayContaining(byId(original, "moved").ioValues),
    );
  });
});

describe("agent tools", () => {
  it("compute a deferred atom on demand and say what wasn't checked", async () => {
    await open(nested);
    const errors = await runTool("get_errors", {}, READ);
    expect(errors.errors).toEqual([]);
    // part-dead, and Spare with its output and two atoms
    expect(errors.deferred).toBe(5);
    expect(errors.deferred_note).toMatch(/deferred/);

    const listed = await runTool("list_atoms", { molecule: "Part" }, READ);
    expect(listed.atoms.find((a) => a.id === "part-dead").status).toBe(
      "deferred",
    );

    const detail = await runTool("get_atom", { atom: "spare-dead" }, READ);
    expect(detail.status).toBe("ready");
    expect(detail.computed_on_demand).toBeTruthy();
    expect(status("spare-dead")).toBe("ready");
  });

  it("finishes wait_for_settle without waiting for deferred atoms", async () => {
    const before = ObservableEntity.statusEpoch;
    await open(nested);
    const settled = await runTool(
      "wait_for_settle",
      { timeout_ms: 5000 },
      READ,
    );
    expect(settled.settled).toBe(true);
    expect(settled.top_level_status).toBe("ready");
    expect(settled.deferred).toBe(5);
    expect(settled.waiting_on_inputs).toBeUndefined();
    expect(ObservableEntity.statusEpoch).toBeGreaterThan(before);
  });
});
