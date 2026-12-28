/**
 * Tests for the local AI agent runtime (src/agent/runtime.js) against a real
 * atom graph. Constant and Equation atoms compute without the CAD worker, so
 * these run quickly in the headless browser.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/agent-runtime.test.js
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { ValueChangeCommand } from "../src/js/undoCommands.js";
import { agentBridge } from "../src/agent/bridgeClient.js";
import { ERROR_CODES } from "../src/agent/protocol.js";
import { setSignedInOctokit } from "../src/js/githubClient.js";
import { isDeferred } from "../src/js/demand.js";
import {
  AGENT_EDIT_EVENT,
  AGENT_SELECT_EVENT,
  __test__,
  codeAtomAdvice,
  countAtomKinds,
  parseGitHubFileUrl,
  resolveAtom,
  runTool,
  summarizeValue,
} from "../src/agent/runtime.js";

const EDIT = { mode: "edit" };
const READ = { mode: "read" };

let top;

function freshProject() {
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.undoCommandStack = [];
  GlobalVariables.undoCaptureStack = null;
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Proj" };
  top = new Molecule({
    x: 0.5,
    y: 0.5,
    parent: null,
    uniqueID: GlobalVariables.generateUniqueID(),
    topLevel: true,
  });
  top.name = "Proj";
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
}

/** Let synchronous-ish recomputes (Constant/Equation) finish. */
const settle = () => runTool("wait_for_settle", { timeout_ms: 5000 }, READ);

async function valueOf(ref) {
  await settle();
  return (await runTool("get_atom", { atom: ref }, READ)).output?.value;
}

/** ID of the Equation built by buildWidthAndDouble (built-in atoms can't be named). */
let D;
const nameOf = (ref) => resolveAtom(ref).name;

async function buildWidthAndDouble() {
  await runTool("add_atom", { type: "Constant", name: "Width" }, EDIT);
  D = (await runTool("add_atom", { type: "Equation" }, EDIT)).id;
  GlobalVariables.undoCommandStack = [];
}

async function expectToolError(promise, code, messagePattern) {
  let error;
  try {
    await promise;
  } catch (err) {
    error = err;
  }
  expect(error, "expected the tool to fail").toBeDefined();
  expect(error.code).toBe(code);
  if (messagePattern) expect(error.message).toMatch(messagePattern);
  return error;
}

beforeEach(() => {
  freshProject();
  agentBridge.saveHandler = null;
  agentBridge.pullRequestHandler = null;
});

afterEach(() => {
  GlobalVariables.undoCaptureStack = null;
  // Tests that answer the page's question replace askUser on the instance
  delete agentBridge.askUser;
});

describe("resolving atoms", () => {
  it("finds atoms by path with or without the top-level name, and by ID", async () => {
    await buildWidthAndDouble();
    const width = top.nodesOnTheScreen.find((a) => a.name === "Width");
    expect(resolveAtom("Width")).toBe(width);
    expect(resolveAtom("Proj/Width")).toBe(width);
    expect(resolveAtom(width.uniqueID)).toBe(width);
    expect(resolveAtom("")).toBe(top);
  });

  it("explains ambiguous names with the IDs to use instead", async () => {
    await runTool("add_atom", { type: "Molecule", name: "Eq" }, EDIT);
    await runTool("add_atom", { type: "Molecule", name: "Eq" }, EDIT);
    const err = await expectToolError(
      runTool("get_atom", { atom: "Eq" }, READ),
      ERROR_CODES.CONFLICT,
    );
    const ids = top.nodesOnTheScreen
      .filter((a) => a.name === "Eq")
      .map((a) => a.uniqueID);
    ids.forEach((id) => expect(err.message).toContain(id));
  });

  it("lists what a molecule contains when a name is wrong", async () => {
    await buildWidthAndDouble();
    await expectToolError(
      runTool("get_atom", { atom: "Proj/Heigth" }, READ),
      ERROR_CODES.NOT_FOUND,
      /It contains: Width, /,
    );
  });
});

describe("permissions and validation", () => {
  it("rejects unknown, missing, and mistyped arguments", async () => {
    await expectToolError(
      runTool("wait_for_settle", { timout_ms: 10 }, READ),
      ERROR_CODES.INVALID_PARAMS,
      /unknown argument "timout_ms"/,
    );
    await expectToolError(
      runTool("get_atom", {}, READ),
      ERROR_CODES.INVALID_PARAMS,
      /"atom" is required/,
    );
    await expectToolError(
      runTool("render_image", { view: "sideways" }, READ),
      ERROR_CODES.INVALID_PARAMS,
      /must be one of/,
    );
    await expectToolError(
      runTool("no_such_tool", {}, READ),
      ERROR_CODES.METHOD_NOT_FOUND,
    );
  });
});

describe("reading the project", () => {
  it("summarizes the project and lists atoms with their wiring", async () => {
    await buildWidthAndDouble();
    const project = await runTool("get_project", {}, READ);
    expect(project).toMatchObject({
      project: { owner: "tester", repo: "Proj" },
      top_level: { name: "Proj" },
      open_molecule: { path: "Proj" },
      can_save: false,
    });
    const { atoms } = await runTool("list_atoms", {}, READ);
    expect(atoms.map((a) => a.name)).toEqual(["Width", nameOf(D)]);
    expect(atoms[1].inputs.map((i) => i.name)).toEqual(["x", "y"]);
  });

  it("exposes the properties-panel fields as params", async () => {
    await buildWidthAndDouble();
    const atom = await runTool("get_atom", { atom: D }, READ);
    expect(atom.params.map((p) => p.label)).toEqual([
      "x",
      "y",
      "Current Equation",
    ]);
    expect(atom.output).toEqual({ value: 2 });
  });

  it("counts Code atoms against built-in atoms and advises when code dominates", async () => {
    await buildWidthAndDouble();
    expect((await runTool("get_project", {}, READ)).atoms).toEqual({
      code: 0,
      built_in: 2,
      molecules: 0,
      github_molecules: 0,
    });
    expect((await runTool("get_project", {}, READ)).advice).toBeUndefined();

    const mol = (atomType, kids = []) => ({ atomType, nodesOnTheScreen: kids });
    const part = mol("Molecule", [
      { atomType: "Code" },
      { atomType: "Output" },
      { atomType: "Input" },
    ]);
    const imported = mol("GitHubMolecule", [{ atomType: "Code" }]);
    const counts = countAtomKinds(
      mol("Molecule", [part, part, imported, { atomType: "Assembly" }]),
    );
    expect(counts).toEqual({
      code: 2,
      built_in: 1,
      molecules: 2,
      github_molecules: 1,
    });
    expect(codeAtomAdvice(counts)).toMatch(/^2 Code atoms against 1 built-in/);
    expect(codeAtomAdvice({ code: 2, built_in: 8 })).toBeNull();
    expect(codeAtomAdvice({ code: 1, built_in: 0 })).toBeNull();
  });

  it("keeps summarized values small", () => {
    expect(summarizeValue("a".repeat(1000))).toMatch(/… \(1000 chars\)$/);
    expect(
      summarizeValue({ geometry: "abc", geometryType: "replicad.Shape3D" }),
    ).toBe("<replicad.Shape3D geometry>");
    expect(summarizeValue([1, 2, 3])).toEqual([1, 2, 3]);
    expect(summarizeValue(new Array(50).fill({ a: 1 }))).toBe("<array of 50>");
    expect(summarizeValue(Infinity)).toBe("Infinity");
  });
});

describe("editing", () => {
  it("changes a parameter through the panel handler as one agent undo step", async () => {
    await buildWidthAndDouble();
    const edits = [];
    const onEdit = (e) => edits.push(e.detail.tool);
    window.addEventListener(AGENT_EDIT_EVENT, onEdit);

    const id = D;
    const before = nameOf(D);
    const result = await runTool(
      "set_param",
      { atom: D, param: "Current Equation", value: "x * 10" },
      EDIT,
    );
    // Equation atoms take their equation as their name; the result says so.
    expect(result.renamed).toMatchObject({ from: before, to: "x * 10" });
    expect(await valueOf(id)).toBe(10);
    expect(edits).toEqual(["set_param"]);

    const history = await runTool("get_undo_history", {}, READ);
    expect(history.steps).toEqual([
      { description: `AI: set Current Equation on ${before}`, by_agent: true },
    ]);

    await runTool("undo", {}, EDIT);
    expect(await valueOf(id)).toBe(2);
    window.removeEventListener(AGENT_EDIT_EVENT, onEdit);
  });

  it("passes the field key to handlers that need it, like Cut Orient's faces", async () => {
    const { id } = await runTool("add_atom", { type: "CutOrient" }, EDIT);
    const orient = resolveAtom(id);
    orient.orientations = [{ downwardFaceIndex: 1 }, { downwardFaceIndex: 1 }];
    orient.orientationsFor = { geometry: [] };
    const cad = GlobalVariables.cad;
    GlobalVariables.cad = {
      displayOrientation: async () => ({ geometry: [] }),
    };
    try {
      await runTool(
        "set_param",
        { atom: id, param: "Underside Face pt1", value: 4 },
        EDIT,
      );
    } finally {
      GlobalVariables.cad = cad;
    }
    expect(orient.orientations.map((o) => o.downwardFaceIndex)).toEqual([1, 4]);
  });

  it("accepts numbers for equation-backed number inputs", async () => {
    await buildWidthAndDouble();
    await runTool("set_param", { atom: D, param: "x", value: 41 }, EDIT);
    expect(await valueOf(D)).toBe(42);
  });

  it("refuses text too long to save in the project file", async () => {
    await buildWidthAndDouble();
    await expectToolError(
      runTool(
        "set_param",
        {
          atom: D,
          param: "Current Equation",
          value: "1+".repeat(500_001),
        },
        EDIT,
      ),
      ERROR_CODES.INVALID_PARAMS,
      /can't be saved in the project file/,
    );
  });

  it("refuses to edit a parameter that is driven by a connection", async () => {
    await buildWidthAndDouble();
    await runTool("connect", { from: "Width", to: D, input: "x" }, EDIT);
    await expectToolError(
      runTool("set_param", { atom: D, param: "x", value: 5 }, EDIT),
      ERROR_CODES.CONFLICT,
      /driven by a connection/,
    );
  });

  it("groups apply_edits into one undo step", async () => {
    await buildWidthAndDouble();
    await runTool(
      "apply_edits",
      {
        description: "add a tripler",
        edits: [
          { tool: "add_atom", arguments: { type: "Equation", ref: "Triple" } },
          {
            tool: "set_param",
            arguments: {
              atom: "Triple",
              param: "Current Equation",
              value: "x * 3",
            },
          },
          {
            tool: "connect",
            arguments: { from: "Width", to: "Triple", input: "x" },
          },
        ],
      },
      EDIT,
    );
    // The new Equation renamed itself to "x * 3"; the batch used its ref.
    expect(await valueOf("x * 3")).toBe(30);
    expect(GlobalVariables.undoCommandStack).toHaveLength(1);
    expect(GlobalVariables.undoCommandStack[0].description).toBe(
      "AI: add a tripler",
    );

    await runTool("undo", {}, EDIT);
    await settle();
    expect(top.nodesOnTheScreen.map((a) => a.uniqueID)).toEqual([
      resolveAtom("Width").uniqueID,
      D,
    ]);
  });

  it("builds a molecule and wires its inside in one batch", async () => {
    await buildWidthAndDouble();
    const { results } = await runTool(
      "apply_edits",
      {
        description: "add a doubler part",
        edits: [
          {
            tool: "add_atom",
            arguments: { type: "Molecule", name: "Doubler", ref: "dbl" },
          },
          {
            tool: "add_atom",
            arguments: { type: "Input", name: "Size", molecule: "dbl" },
          },
          {
            tool: "add_atom",
            arguments: { type: "Equation", molecule: "dbl", ref: "twice" },
          },
          {
            tool: "set_param",
            arguments: {
              atom: "twice",
              param: "Current Equation",
              value: "x * 2",
            },
          },
          {
            tool: "connect",
            arguments: { from: "dbl/Size", to: "twice", input: "x" },
          },
          {
            tool: "connect",
            arguments: {
              from: "twice",
              to: "dbl/Output",
              input: "number or geometry",
            },
          },
          {
            tool: "connect",
            arguments: { from: "Width", to: "dbl", input: "Size" },
          },
        ],
      },
      EDIT,
    );
    const doubler = results[0].result;
    expect(doubler.output).toEqual({
      id: expect.any(String),
      path: "Proj/Doubler/Output",
    });
    expect(nameOf(doubler.output.id)).toBe("Output");
    expect(resolveAtom("Doubler").inputs.map((i) => i.name)).toContain("Size");
    expect(await valueOf("Doubler")).toBe(20);
    expect(GlobalVariables.undoCommandStack).toHaveLength(1);
  });

  it("wires several shapes into an Assembly in one batch", async () => {
    const { results } = await runTool(
      "apply_edits",
      {
        description: "assemble three parts",
        edits: [
          { tool: "add_atom", arguments: { type: "Molecule", name: "A" } },
          { tool: "add_atom", arguments: { type: "Molecule", name: "B" } },
          { tool: "add_atom", arguments: { type: "Molecule", name: "C" } },
          { tool: "add_atom", arguments: { type: "Assembly", ref: "asm" } },
          {
            tool: "connect",
            arguments: { from: "A", to: "asm", input: "Shape 1" },
          },
          {
            tool: "connect",
            arguments: { from: "B", to: "asm", input: "Shape 2" },
          },
          {
            tool: "connect",
            arguments: { from: "C", to: "asm", input: "Shape3" },
          },
        ],
      },
      EDIT,
    );
    const connects = results.filter((r) => r.tool === "connect");
    expect(connects.map((r) => r.result.input)).toEqual([
      "Shape 1",
      "Shape2",
      "Shape3",
    ]);
    expect(connects.map((r) => r.result.next_free_input)).toEqual([
      "Shape2",
      "Shape3",
      "Shape4",
    ]);
    const asm = resolveAtom(results[3].result.id);
    const free = asm.inputs.filter(
      (i) => i.name.startsWith("Shape") && !i.connectors.length,
    );
    expect(free.map((i) => i.name)).toEqual(["Shape4"]);
  });

  it("sets params and wires inputs in the add_atom call, as one undo step", async () => {
    await runTool("add_atom", { type: "Constant", name: "Width" }, EDIT);
    await runTool(
      "set_param",
      { atom: "Width", param: "Width", value: 3 },
      EDIT,
    );
    GlobalVariables.undoCommandStack = [];
    const result = await runTool(
      "add_atom",
      {
        type: "Equation",
        params: { "Current Equation": "x * 10" },
        inputs: { x: "Width" },
      },
      EDIT,
    );
    expect(result.params).toEqual([
      { param: "Current Equation", value: "x * 10" },
    ]);
    expect(result.connected).toEqual([
      { input: "x", from: expect.objectContaining({ path: "Proj/Width" }) },
    ]);
    expect(await valueOf(result.id)).toBe(30);
    const history = await runTool("get_undo_history", {}, READ);
    expect(history.steps).toHaveLength(1);
  });

  it("keeps the text given to a Readme in the add_atom call", async () => {
    const text = "# Door fill\n\nPrint two, with the flat side down.";
    const { results } = await runTool(
      "apply_edits",
      {
        description: "add project notes",
        edits: [
          {
            tool: "add_atom",
            arguments: { type: "Readme", params: { README: text } },
          },
        ],
      },
      EDIT,
    );
    const { id, params } = results[0].result;
    expect(params).toEqual([{ param: "README", value: text }]);

    // Nothing that was still running when the text was set puts the old one back
    await settle();
    const atom = await runTool("get_atom", { atom: id }, READ);
    expect(atom.params).toEqual([
      expect.objectContaining({ label: "README", value: text }),
    ]);
    const { readme } = await runTool("get_readme", {}, READ);
    expect(readme).toBe(text);
    expect(resolveAtom(id).serialize().readMeText).toBe(text);
  });

  it("removes the new atom when one of its params or inputs fails", async () => {
    const before = top.nodesOnTheScreen.length;
    await expectToolError(
      runTool(
        "add_atom",
        { type: "Equation", params: { "No such param": 1 } },
        EDIT,
      ),
      ERROR_CODES.NOT_FOUND,
      /No such param/,
    );
    await expectToolError(
      runTool("add_atom", { type: "Equation", inputs: { x: "Missing" } }, EDIT),
      ERROR_CODES.NOT_FOUND,
    );
    expect(top.nodesOnTheScreen.length).toBe(before);
  });

  it("rolls back every edit in a batch when one fails", async () => {
    await buildWidthAndDouble();
    const err = await expectToolError(
      runTool(
        "apply_edits",
        {
          description: "broken",
          edits: [
            { tool: "add_atom", arguments: { type: "Equation", ref: "Temp" } },
            {
              tool: "set_param",
              arguments: { atom: D, param: "x", value: 7 },
            },
            {
              tool: "set_param",
              arguments: { atom: "Temp", param: "nope", value: 1 },
            },
          ],
        },
        EDIT,
      ),
      ERROR_CODES.NOT_FOUND,
    );
    expect(err.message).toMatch(
      /Edit 3 \(set_param\) failed, so none of the 3 edits were applied/,
    );
    expect(top.nodesOnTheScreen.map((a) => a.uniqueID)).toEqual([
      resolveAtom("Width").uniqueID,
      D,
    ]);
    expect(await valueOf(D)).toBe(2);
    expect(GlobalVariables.undoCommandStack).toHaveLength(0);
  });

  it("refuses tools that can't be batched", async () => {
    await expectToolError(
      runTool(
        "apply_edits",
        { description: "x", edits: [{ tool: "save_project", arguments: {} }] },
        EDIT,
      ),
      ERROR_CODES.INVALID_PARAMS,
      /can't be used in apply_edits/,
    );
  });

  it("connects atoms, and undoing a fresh connection resets the input", async () => {
    await buildWidthAndDouble();
    await runTool("connect", { from: "Width", to: D, input: "x" }, EDIT);
    expect(await valueOf(D)).toBe(11);

    // Regression: undoing a fresh connection used to delete it silently, so
    // the target kept the removed upstream value and never recomputed.
    await runTool("undo", {}, EDIT);
    expect(await valueOf(D)).toBe(2);
  });

  it("disconnects and deletes atoms, both undoable", async () => {
    await buildWidthAndDouble();
    await runTool("connect", { from: "Width", to: D, input: "x" }, EDIT);
    expect(await valueOf(D)).toBe(11);

    await runTool("disconnect", { atom: D, input: "x" }, EDIT);
    expect(await valueOf(D)).toBe(2);
    await runTool("undo", {}, EDIT);
    expect(await valueOf(D)).toBe(11);

    const { deleted } = await runTool(
      "delete_atoms",
      { atoms: ["Width"] },
      EDIT,
    );
    expect(deleted[0].path).toBe("Proj/Width");
    expect(top.nodesOnTheScreen.map((a) => a.uniqueID)).toEqual([D]);
    await runTool("undo", {}, EDIT);
    expect(top.nodesOnTheScreen.map((a) => a.uniqueID)).toEqual([
      D,
      resolveAtom("Width").uniqueID,
    ]);
    expect(await valueOf(D)).toBe(11);
  });

  it("checks connection targets and types", async () => {
    await buildWidthAndDouble();
    await expectToolError(
      runTool("connect", { from: "Width", to: D, input: "z" }, EDIT),
      ERROR_CODES.NOT_FOUND,
      /Inputs: x, y/,
    );
    await expectToolError(
      runTool("disconnect", { atom: D, input: "x" }, EDIT),
      ERROR_CODES.CONFLICT,
      /not connected/,
    );
  });

  it("keeps the default type of named Inputs and Constants", async () => {
    // Regression: placeAtom copied an undefined `type` onto named atoms.
    await runTool("add_atom", { type: "Input", name: "Height" }, EDIT);
    await runTool("add_atom", { type: "Constant", name: "Gap" }, EDIT);
    expect(resolveAtom("Height").type).toBe("number");
    expect(resolveAtom("Gap").type).toBe("constant");
    const { params } = await runTool("get_atom", { atom: "Height" }, READ);
    expect(params.find((p) => p.label === "Input Type").value).toBe("number");
  });

  it("won't add helper or unknown atom types", async () => {
    for (const type of ["Box", "Output", "GitHubMolecule", "Sphere"]) {
      await expectToolError(
        runTool("add_atom", { type }, EDIT),
        ERROR_CODES.NOT_FOUND,
        /list_atom_types/,
      );
    }
    const { categories } = await runTool("list_atom_types", {}, READ);
    const all = Object.values(categories)
      .flat()
      .map((t) => t.type);
    expect(all).toContain("Equation");
    expect(all).not.toContain("Box");
  });

  it("won't undo a change the user made", async () => {
    await buildWidthAndDouble();
    GlobalVariables.pushUndoCommand(
      new ValueChangeCommand(
        "x",
        top,
        "field",
        1,
        () => {},
        "User typed a value",
      ),
    );
    await expectToolError(
      runTool("undo", {}, EDIT),
      ERROR_CODES.CONFLICT,
      /made by the user/,
    );
    expect(GlobalVariables.undoCommandStack).toHaveLength(1);
  });

  it("refuses to edit inside an imported GitHub molecule", async () => {
    await runTool("add_atom", { type: "Molecule", name: "Imported" }, EDIT);
    const imported = top.nodesOnTheScreen.find((a) => a.name === "Imported");
    imported.atomType = "GitHubMolecule";
    await expectToolError(
      runTool("add_atom", { type: "Constant", molecule: "Imported" }, EDIT),
      ERROR_CODES.PERMISSION_DENIED,
      /read-only/,
    );
  });
});

describe("errors and settling", () => {
  it("lists atoms that failed, with their paths", async () => {
    await buildWidthAndDouble();
    const id = D;
    await runTool(
      "set_param",
      { atom: D, param: "Current Equation", value: "x +" },
      EDIT,
    );
    await settle();
    const { errors } = await runTool("get_errors", {}, READ);
    expect(errors).toEqual([
      expect.objectContaining({
        id,
        path: "Proj/x +",
        message: expect.stringMatching(/Invalid mathematical expression/),
      }),
    ]);
  });

  it("reports a settled project with progress", async () => {
    await buildWidthAndDouble();
    const progress = [];
    const result = await runTool(
      "wait_for_settle",
      { timeout_ms: 5000 },
      { mode: "read", progress: (p) => progress.push(p) },
    );
    expect(result.settled).toBe(true);
    expect(result.errors).toEqual([]);
    expect(progress.length).toBeGreaterThan(0);
  });
});

describe("project description", () => {
  it("shows, replaces, and undoes the project description", async () => {
    GlobalVariables.currentAWSnode.description = "Old words";
    expect((await runTool("get_project", {}, READ)).description).toBe(
      "Old words",
    );
    await expectToolError(
      runTool(
        "set_project_description",
        { description: "x".repeat(351) },
        EDIT,
      ),
      ERROR_CODES.INVALID_PARAMS,
      /351 characters; GitHub allows 350.*Readme atom/,
    );
    const result = await runTool(
      "set_project_description",
      { description: "  A chair cut\nfrom plywood.  " },
      EDIT,
    );
    expect(result).toEqual({
      description: "A chair cut from plywood.",
      previous: "Old words",
    });
    expect(GlobalVariables.currentAWSnode.description).toBe(
      "A chair cut from plywood.",
    );
    const { steps } = await runTool("get_undo_history", {}, READ);
    expect(steps[0].description).toMatch(/project description/);
    await runTool("undo", {}, EDIT);
    expect(GlobalVariables.currentAWSnode.description).toBe("Old words");
  });
});

describe("cut layout", () => {
  it("only runs Cut Layout atoms that have geometry to lay out", async () => {
    await buildWidthAndDouble();
    await expectToolError(
      runTool("compute_cut_layout", { atom: D }, EDIT),
      ERROR_CODES.INVALID_PARAMS,
      /not a Cut Layout atom/,
    );
    const { id } = await runTool("add_atom", { type: "CutLayout" }, EDIT);
    await expectToolError(
      runTool("compute_cut_layout", { atom: id }, EDIT),
      ERROR_CODES.CONFLICT,
      /no geometry to lay out/,
    );
  });

  it("presses Compute Layout and waits for the nesting to finish", async () => {
    const { id } = await runTool("add_atom", { type: "CutLayout" }, EDIT);
    const layout = resolveAtom(id);
    layout.inputsAreReady = () => true;
    let pressed = 0;
    layout.computeValueButton = () => {
      pressed += 1;
      layout.computing = true;
      layout.setProcessing();
      setTimeout(() => {
        layout.placements = [[{ id: 0 }, { id: 1 }], [{ id: 2 }]];
        layout.computing = false;
        layout.setReady({ geometry: [] });
      }, 600);
    };
    const result = await runTool("compute_cut_layout", { atom: id }, EDIT);
    expect(pressed).toBe(1);
    expect(result).toMatchObject({
      status: "ready",
      sheets: 2,
      parts_placed: 3,
    });
  });

  it("returns what is wrong with the layout it computed", async () => {
    // Becoming ready clears an atom's alert, which used to take the nesting
    // warning with it before anyone could read it.
    const { id } = await runTool("add_atom", { type: "CutLayout" }, EDIT);
    const layout = resolveAtom(id);
    const parts = { geometry: [] };
    layout.inputsAreReady = () => true;
    layout.findIOValue = (name) => (name === "geometry" ? parts : 100);
    const placements = [
      [
        { id: 0, rotate: 0, translate: { x: 50, y: 50 } },
        { id: 1, rotate: 0, translate: { x: 50, y: 50 } },
      ],
      [{ id: 2, rotate: 0, translate: { x: 50, y: 50 } }],
    ];
    const shown = [];
    const cad = GlobalVariables.cad;
    GlobalVariables.cad = {
      layout: async (geometry, onProgress, onWarning) => {
        onWarning("1 part could not be placed on a sheet this size.");
        return [{ geometry: [] }, placements];
      },
      displayLayout: async (geometry, positions, onWarning) => {
        shown.push(positions);
        onWarning?.("2 parts overlap on sheet 1.");
        return { geometry: [] };
      },
    };
    try {
      const result = await runTool("compute_cut_layout", { atom: id }, EDIT);
      expect(shown).toEqual([placements]);
      expect(result).toMatchObject({
        status: "ready",
        sheets: 2,
        parts_placed: 3,
        warning:
          "1 part could not be placed on a sheet this size. 2 parts overlap on sheet 1.",
      });
      // The warning stays on the atom for the user too.
      expect(layout.alert).toMatchObject({
        type: "warning",
        message: result.warning,
      });
    } finally {
      GlobalVariables.cad = cad;
    }
  });

  it("returns no warning for a layout with nothing wrong", async () => {
    const { id } = await runTool("add_atom", { type: "CutLayout" }, EDIT);
    const layout = resolveAtom(id);
    const parts = { geometry: [] };
    layout.inputsAreReady = () => true;
    layout.findIOValue = (name) => (name === "geometry" ? parts : 100);
    const cad = GlobalVariables.cad;
    GlobalVariables.cad = {
      layout: async () => [
        { geometry: [] },
        [[{ id: 0, rotate: 0, translate: { x: 50, y: 50 } }]],
      ],
      displayLayout: async () => ({ geometry: [] }),
    };
    try {
      const result = await runTool("compute_cut_layout", { atom: id }, EDIT);
      expect(result).toMatchObject({ status: "ready", sheets: 1 });
      expect(result.warning).toBeUndefined();
    } finally {
      GlobalVariables.cad = cad;
    }
  });
});

describe("G-code", () => {
  it("returns one Cut Layout sheet's file at a time", async () => {
    const { id } = await runTool("add_atom", { type: "Gcode" }, EDIT);
    const gcode = resolveAtom(id);
    await expectToolError(
      runTool("get_gcode", { atom: id }, READ),
      ERROR_CODES.CONFLICT,
      /has not generated G-code/,
    );
    gcode.findIOValue = (name) => (name === "Part Name" ? "shelf" : null);
    gcode.gcodeFiles = [
      { sheet: 1, sheetCount: 2, center: [0, 0], gcode: "; Sheet 1\nG1" },
      { sheet: 2, sheetCount: 2, center: [0, 510], gcode: "; Sheet 2\nG1" },
    ];
    gcode.gcodeString = gcode.gcodeFiles[0].gcode;
    gcode.gcodeGenerated = true;

    expect(await runTool("get_gcode", { atom: id }, READ)).toMatchObject({
      filename: "shelf-sheet-1.gcode",
      text: "; Sheet 1\nG1",
      sheet: 1,
      sheets: [1, 2],
    });
    expect(
      await runTool("get_gcode", { atom: id, sheet: 2 }, READ),
    ).toMatchObject({ filename: "shelf-sheet-2.gcode", text: "; Sheet 2\nG1" });
    await expectToolError(
      runTool("get_gcode", { atom: id, sheet: 3 }, READ),
      ERROR_CODES.INVALID_PARAMS,
      /sheets 1, 2, not sheet 3/,
    );
  });

  it("returns the one file when there's no Cut Layout", async () => {
    const { id } = await runTool("add_atom", { type: "Gcode" }, EDIT);
    const gcode = resolveAtom(id);
    gcode.findIOValue = (name) => (name === "Part Name" ? "shelf" : null);
    gcode.gcodeFiles = [
      { sheet: 1, sheetCount: 1, center: [0, 0], gcode: "G21\nG1" },
    ];
    gcode.gcodeString = "G21\nG1";
    gcode.gcodeGenerated = true;

    expect(await runTool("get_gcode", { atom: id }, READ)).toMatchObject({
      filename: "shelf.gcode",
      text: "G21\nG1",
      lines: 2,
      sheets: [1],
    });
  });
});

describe("navigation", () => {
  it("opens nested molecules and asks the UI to select atoms", async () => {
    await runTool("add_atom", { type: "Molecule", name: "Sub" }, EDIT);
    await runTool(
      "add_atom",
      { type: "Constant", name: "Inner", molecule: "Sub" },
      EDIT,
    );
    const selected = [];
    const onSelect = (e) => selected.push(e.detail.atom.name);
    window.addEventListener(AGENT_SELECT_EVENT, onSelect);

    const result = await runTool("select_atom", { atom: "Sub/Inner" }, READ);
    expect(result.open_molecule.path).toBe("Proj/Sub");
    expect(GlobalVariables.currentMolecule.name).toBe("Sub");
    expect(resolveAtom("Sub/Inner").selected).toBe(true);

    await runTool("open_molecule", { molecule: "" }, READ);
    expect(GlobalVariables.currentMolecule).toBe(top);
    expect(selected).toEqual(["Inner", "Proj"]);
    window.removeEventListener(AGENT_SELECT_EVENT, onSelect);
  });

  it("makes the Fabrication canvas the first time it's opened", async () => {
    const open = () =>
      runTool("open_molecule", { molecule: "Fabrication" }, READ);
    const { open_molecule: opened } = await open();
    expect(opened.path).toBe("Proj/Fabrication");
    expect(GlobalVariables.currentMolecule).toBe(top.fabrication);
    const finished = top.fabrication.getOutputAtom();

    // New atoms go there, and can be wired to what it starts with
    const { id } = await runTool(
      "add_atom",
      { type: "PickParts", inputs: { geometry: finished.uniqueID } },
      EDIT,
    );
    expect(resolveAtom(id).parent).toBe(top.fabrication);

    await runTool("open_molecule", { molecule: "" }, READ);
    expect((await open()).open_molecule.id).toBe(opened.id);
    expect(top.nodesOnTheScreen.filter((a) => a.isFabrication)).toHaveLength(1);
  });

  it("opens the user's own molecule of that name instead", async () => {
    const own = { type: "Molecule", name: "Fabrication" };
    const { id } = await runTool("add_atom", own, EDIT);
    const args = { molecule: "Fabrication" };
    const { open_molecule } = await runTool("open_molecule", args, READ);
    expect(open_molecule.id).toBe(id);
    expect(top.fabrication).toBeUndefined();
  });
});

describe("several chats in one tab", () => {
  const chatA = { ...EDIT, chat: { id: "aaaa1111", label: "Chat A" } };
  const chatB = { ...EDIT, chat: { id: "bbbb2222", label: "Chat B" } };

  it("undoes only the calling chat's own newest step", async () => {
    await buildWidthAndDouble();
    await runTool(
      "set_param",
      { atom: D, param: "Current Equation", value: "x * 10" },
      chatA,
    );
    await runTool("add_atom", { type: "Constant", name: "Depth" }, chatB);

    await expectToolError(
      runTool("undo", {}, chatA),
      ERROR_CODES.CONFLICT,
      /made by another chat \(Chat B\)/,
    );
    expect(resolveAtom("Depth")).toBeTruthy();
    const history = await runTool("get_undo_history", {}, chatA);
    expect(history.steps).toEqual([
      {
        description: 'AI: add Constant "Depth"',
        by_agent: true,
        by_this_chat: false,
        chat: "Chat B",
      },
      {
        description: expect.stringMatching(/^AI: set Current Equation on /),
        by_agent: true,
        by_this_chat: true,
      },
    ]);

    await runTool("undo", {}, chatB);
    await runTool("undo", {}, chatA);
    expect(await valueOf(D)).toBe(2);
    expect(GlobalVariables.undoCommandStack).toHaveLength(0);
  });

  it("keeps each chat's open molecule for omitted molecule arguments", async () => {
    await runTool("add_atom", { type: "Molecule", name: "Left" }, EDIT);
    await runTool("add_atom", { type: "Molecule", name: "Right" }, EDIT);
    await runTool("open_molecule", { molecule: "Left" }, chatA);
    await runTool("open_molecule", { molecule: "Right" }, chatB);
    // The editor shows Right now, but chat A still works in Left
    expect(GlobalVariables.currentMolecule.name).toBe("Right");
    await runTool("add_atom", { type: "Constant", name: "FromA" }, chatA);
    await runTool("add_atom", { type: "Constant", name: "FromB" }, chatB);
    expect(resolveAtom("Left/FromA")).toBeTruthy();
    expect(resolveAtom("Right/FromB")).toBeTruthy();
    expect((await runTool("list_atoms", {}, chatA)).molecule.path).toBe(
      "Proj/Left",
    );
    const project = await runTool("get_project", {}, chatA);
    expect(project.open_molecule.path).toBe("Proj/Left");
    expect(project.editor_shows.path).toBe("Proj/Right");
    expect(
      (await runTool("get_project", {}, chatB)).editor_shows,
    ).toBeUndefined();

    // When the user opens a molecule themselves, every chat follows them
    GlobalVariables.currentMolecule = top;
    const { id } = await runTool(
      "add_atom",
      { type: "Constant", name: "Later" },
      chatA,
    );
    expect(resolveAtom(id).parent).toBe(top);
    expect((await runTool("list_atoms", {}, chatB)).molecule.path).toBe("Proj");
  });

  it("uses the user's molecule once a chat's own molecule is deleted", async () => {
    await runTool("add_atom", { type: "Molecule", name: "Gone" }, EDIT);
    await runTool("add_atom", { type: "Molecule", name: "Keep" }, EDIT);
    await runTool("open_molecule", { molecule: "Gone" }, chatA);
    await runTool("open_molecule", { molecule: "Keep" }, chatB);
    await runTool("delete_atoms", { atoms: ["Gone"] }, chatB);
    const { id } = await runTool(
      "add_atom",
      { type: "Constant", name: "Orphan" },
      chatA,
    );
    expect(resolveAtom(id).parent).toBe(top);
  });

  it("names the asking chat in questions to the user", async () => {
    const questions = [];
    agentBridge.askUser = async (question) => {
      questions.push(question);
      return false;
    };
    agentBridge.pullRequestHandler = async () => ({ opened: true });
    await expectToolError(
      runTool("open_pull_request", { title: "x" }, chatB),
      ERROR_CODES.PERMISSION_DENIED,
    );
    expect(questions[0].chat).toEqual(chatB.chat);
  });

  it("says which chat made an edit", async () => {
    const edits = [];
    const onEdit = (e) => edits.push(e.detail);
    window.addEventListener(AGENT_EDIT_EVENT, onEdit);
    await runTool("add_atom", { type: "Constant", name: "Tagged" }, chatA);
    window.removeEventListener(AGENT_EDIT_EVENT, onEdit);
    expect(edits).toEqual([{ tool: "add_atom", chat: "Chat A" }]);
  });
});

describe("saving", () => {
  it("refuses when the page can't save", async () => {
    await expectToolError(
      runTool("save_project", {}, EDIT),
      ERROR_CODES.CONFLICT,
      /can't save/,
    );
  });

  it("saves through the editor's save handler", async () => {
    const reasons = [];
    agentBridge.saveHandler = async (reason) => {
      reasons.push(reason);
      return { saved: false, message: "The user declined to save." };
    };
    const result = await runTool(
      "save_project",
      { reason: "Finished the bracket" },
      EDIT,
    );
    expect(result).toEqual({
      saved: false,
      message: "The user declined to save.",
    });
    expect(reasons).toEqual(["Finished the bracket"]);
    expect((await runTool("get_project", {}, READ)).can_save).toBe(true);
  });

  it("refuses a pull request when the page can't save", async () => {
    await expectToolError(
      runTool("open_pull_request", {}, EDIT),
      ERROR_CODES.CONFLICT,
      /can't open a pull request/,
    );
  });

  it("opens a pull request through the editor's handler", async () => {
    const calls = [];
    const questions = [];
    agentBridge.askUser = async (question) => {
      questions.push(question);
      return true;
    };
    agentBridge.pullRequestHandler = async (args) => {
      calls.push(args);
      return { opened: true, url: "https://github.com/a/b/pull/1" };
    };
    const result = await runTool(
      "open_pull_request",
      { title: "Taller legs", description: "Legs are 50 mm taller." },
      EDIT,
    );
    expect(result).toEqual({
      opened: true,
      url: "https://github.com/a/b/pull/1",
    });
    expect(calls).toEqual([
      { title: "Taller legs", description: "Legs are 50 mm taller." },
    ]);
    expect(questions).toHaveLength(1);
    expect(questions[0].message).toMatch(/pull request titled "Taller legs"/);
  });

  it("opens no pull request when the user says no", async () => {
    let called = false;
    agentBridge.askUser = async () => false;
    agentBridge.pullRequestHandler = async () => {
      called = true;
      return { opened: true };
    };
    await expectToolError(
      runTool("open_pull_request", { title: "x" }, EDIT),
      ERROR_CODES.PERMISSION_DENIED,
      /didn't allow opening a pull request/,
    );
    expect(called).toBe(false);
  });

  it("asks before uploading a file from disk, and adds nothing when declined", async () => {
    const realUpload = GlobalVariables.uploadFile;
    const uploads = [];
    GlobalVariables.uploadFile = async (file) => {
      uploads.push(file);
      return { fileName: file.name };
    };
    agentBridge.saveHandler = async () => ({ saved: true });
    const questions = [];
    agentBridge.askUser = async (question) => {
      questions.push(question);
      return false;
    };
    try {
      const before = top.nodesOnTheScreen.length;
      await expectToolError(
        runTool(
          "import_file",
          { file_base64: btoa("%PDF-1.4"), file_name: "passport.pdf" },
          EDIT,
        ),
        ERROR_CODES.PERMISSION_DENIED,
        /didn't allow uploading passport\.pdf to tester\/Proj/,
      );
      expect(questions).toHaveLength(1);
      expect(questions[0].message).toMatch(
        /upload passport\.pdf \(8 bytes\) from your computer to tester\/Proj/,
      );
      expect(uploads).toHaveLength(0);
      expect(top.nodesOnTheScreen.length).toBe(before);
      expect(GlobalVariables.undoCommandStack).toHaveLength(0);
    } finally {
      GlobalVariables.uploadFile = realUpload;
    }
  });
});

describe("waiting for a project", () => {
  it("waits for a project to load instead of failing", async () => {
    GlobalVariables.topLevelMolecule = null;
    setTimeout(() => {
      GlobalVariables.topLevelMolecule = top;
    }, 400);
    const progress = [];
    const result = await runTool(
      "wait_for_settle",
      { timeout_ms: 5000 },
      { mode: "read", progress: (p) => progress.push(p.message) },
    );
    expect(result.settled).toBe(true);
    expect(progress[0]).toBe("Waiting for a project to load");
  });

  it("gives up with NO_PROJECT when nothing loads in time", async () => {
    GlobalVariables.topLevelMolecule = null;
    await expectToolError(
      runTool("wait_for_settle", { timeout_ms: 1000 }, READ),
      ERROR_CODES.NO_PROJECT,
    );
  });
});

describe("built-in catalog and molecule library", () => {
  const realFetchers = { ...__test__.fetchers };
  afterEach(() => Object.assign(__test__.fetchers, realFetchers));

  /** A tiny public "molecule": Width input wired straight to the Output. */
  const fakeProject = () => ({
    atomType: "Molecule",
    name: "Doubler",
    uniqueID: "fake-top",
    topLevel: true,
    allAtoms: [
      { atomType: "Output", uniqueID: "fake-out", x: 0.9, y: 0.5 },
      {
        atomType: "Input",
        name: "Width",
        type: "number",
        uniqueID: "fake-in",
        x: 0.1,
        y: 0.5,
      },
    ],
    allConnectors: [
      { ap1ID: "fake-in", ap2ID: "fake-out", ap2Name: "number or geometry" },
    ],
    ioValues: [{ name: "Width", ioValue: 7 }],
  });

  it("describes built-in atoms with their inputs and defaults", async () => {
    const { categories } = await runTool("list_atom_types", {}, READ);
    const all = Object.values(categories).flat();
    const rect = all.find((t) => t.type === "Rectangle");
    expect(rect.description).toMatch(/rectangle/i);
    expect(rect.inputs).toEqual([
      { name: "x length", type: "number", default: 10 },
      { name: "y length", type: "number", default: 10 },
    ]);
    const move = all.find((t) => t.type === "Move");
    expect(move.inputs.map((i) => i.name)).toEqual([
      "geometry",
      "xDist",
      "yDist",
      "zDist",
    ]);
    expect(all.find((t) => t.type === "Box")).toBeUndefined();
  });

  it("lists the curated library and filters it", async () => {
    const all = await runTool("list_library_molecules", {}, READ);
    expect(all.molecules.length).toBeGreaterThanOrEqual(20);
    const patterns = await runTool(
      "list_library_molecules",
      { query: "pattern" },
      READ,
    );
    const rotate = patterns.molecules.find(
      (m) => m.repo === "BarbourSmith/RotatePattern",
    );
    expect(rotate.use_for).toMatch(/Angle = 360 \/ N/);
    expect(rotate.inputs.map((i) => i.name)).toEqual([
      "Shape",
      "Number",
      "Angle",
    ]);
  });

  it("searches shared molecules, most used first, without private ones", async () => {
    __test__.fetchers.search = async () => [
      { owner: "a", repoName: "Rarely", ranking: 1, description: "x" },
      { owner: "b", repoName: "Secret", ranking: 5, privateRepo: true },
      { owner: "BarbourSmith", repoName: "RotatePattern", ranking: 3 },
    ];
    const { molecules } = await runTool(
      "search_molecules",
      { query: "pattern" },
      READ,
    );
    expect(molecules.map((m) => m.repo)).toEqual([
      "BarbourSmith/RotatePattern",
      "a/Rarely",
    ]);
    expect(molecules[0].in_library).toBe(true);
  });

  it("searches each word's stem and ranks by how many words match", async () => {
    const searched = [];
    const unroll = {
      owner: "tristan-huber",
      repoName: "crv.Unroll",
      ranking: 2,
      searchField:
        "crv.unroll tristan-huber unroll a face to flat abundance-tool",
    };
    const vacuum = {
      owner: "someone",
      repoName: "FlatVacuum",
      ranking: 4,
      searchField: "flatvacuum someone a flat hose",
    };
    const copy = { ...unroll, repoName: "crv.Unroll-copy", ranking: 5 };
    const fork = {
      ...unroll,
      owner: "other",
      parentRepo: "tristan-huber/crv.Unroll",
    };
    __test__.fetchers.search = async (term) => {
      searched.push(term);
      return term === "flat" ? [vacuum, unroll, copy, fork] : [unroll];
    };
    const result = await runTool(
      "search_molecules",
      { query: "Flattening an unrollable face" },
      READ,
    );
    expect(searched.sort()).toEqual(["fac", "flat", "unrol"]);
    expect(result.molecules.map((m) => m.repo)).toEqual([
      "tristan-huber/crv.Unroll",
      "someone/FlatVacuum",
    ]);
    expect(result.copies_hidden).toBe(2);
  });

  it("searches short hardware sizes such as M3", async () => {
    const searched = [];
    const bolt = {
      owner: "BarbourSmith",
      repoName: "M3-Bolt",
      ranking: 3,
      searchField:
        "m3-bolt barboursmith m3 bolt for abundance designs hardware",
    };
    const woodScrew = {
      owner: "someone",
      repoName: "Wood-Screw",
      ranking: 4,
      searchField: "wood-screw someone a #6 wood screw",
    };
    __test__.fetchers.search = async (term) => {
      searched.push(term);
      return term === "m3" ? [bolt] : [woodScrew];
    };
    const result = await runTool(
      "search_molecules",
      { query: "M3 screw" },
      READ,
    );
    expect(searched.sort()).toEqual(["m3", "screw"]);
    expect(result.molecules.map((m) => m.repo)).toContain(
      "BarbourSmith/M3-Bolt",
    );
  });

  it("imports a GitHub molecule as one undoable, read-only step", async () => {
    const requested = [];
    __test__.fetchers.search = async () => [];
    __test__.fetchers.projectFile = async (owner, repo) => {
      requested.push(`${owner}/${repo}`);
      return fakeProject();
    };
    const result = await runTool(
      "add_github_molecule",
      { repo: "someone/Doubler" },
      EDIT,
    );
    expect(requested).toEqual(["someone/Doubler"]);
    expect(result).toMatchObject({
      repo: "someone/Doubler",
      path: "Proj/Doubler",
    });
    expect(result.inputs).toEqual([{ name: "Width", type: "number" }]);

    const atom = resolveAtom(result.id);
    expect(atom.atomType).toBe("GitHubMolecule");
    expect(atom.parentRepo).toMatchObject({
      owner: "someone",
      repoName: "Doubler",
      privateRepo: false,
    });
    expect(await valueOf(result.id)).toBe(7);

    await runTool(
      "set_param",
      { atom: result.id, param: "Width", value: 9 },
      EDIT,
    );
    expect(await valueOf(result.id)).toBe(9);

    await expectToolError(
      runTool("add_atom", { type: "Constant", molecule: result.id }, EDIT),
      ERROR_CODES.PERMISSION_DENIED,
      /read-only/,
    );

    const history = await runTool("get_undo_history", {}, READ);
    expect(history.steps.map((s) => s.description)).toEqual([
      "AI: set Width on Doubler",
      "AI: import someone/Doubler",
    ]);
    await runTool("undo", {}, EDIT);
    await runTool("undo", {}, EDIT);
    expect(
      top.nodesOnTheScreen.find((a) => a.name === "Doubler"),
    ).toBeUndefined();
  });

  it("downloads molecules with the user's login, but never private ones", async () => {
    __test__.fetchers.search = async () => [];
    const requests = [];
    let isPrivate = false;
    setSignedInOctokit({
      request: async (route) => {
        requests.push(route);
        if (route === "GET /repos/{owner}/{repo}") {
          return { data: { private: isPrivate } };
        }
        return {
          data: {
            path: "project.abundance",
            encoding: "base64",
            content: btoa(JSON.stringify(fakeProject())),
          },
        };
      },
    });
    try {
      const result = await runTool(
        "add_github_molecule",
        { repo: "someone/Doubler" },
        EDIT,
      );
      expect(result.repo).toBe("someone/Doubler");
      expect(requests).toEqual([
        "GET /repos/{owner}/{repo}",
        "GET /repos/{owner}/{repo}/contents/project.abundance",
      ]);

      requests.length = 0;
      isPrivate = true;
      await expectToolError(
        runTool("add_github_molecule", { repo: "someone/Secret" }, EDIT),
        ERROR_CODES.PERMISSION_DENIED,
        /is private/,
      );
      expect(requests).toEqual(["GET /repos/{owner}/{repo}"]);
    } finally {
      setSignedInOctokit(null);
    }
  });

  it("explains bad repository names and missing projects", async () => {
    await expectToolError(
      runTool("add_github_molecule", { repo: "not a repo" }, EDIT),
      ERROR_CODES.INVALID_PARAMS,
      /owner\/name/,
    );
    __test__.fetchers.search = async () => [];
    __test__.fetchers.projectFile = async () => {
      throw new Error("Not Found");
    };
    await expectToolError(
      runTool("add_github_molecule", { repo: "nobody/Nothing" }, EDIT),
      ERROR_CODES.NOT_FOUND,
      /Couldn't load nobody\/Nothing/,
    );
    expect(GlobalVariables.undoCommandStack).toHaveLength(0);
  });

  it("refuses private molecules found by search", async () => {
    __test__.fetchers.search = async () => [
      { owner: "b", repoName: "Secret", privateRepo: true },
    ];
    await expectToolError(
      runTool("add_github_molecule", { repo: "b/Secret" }, EDIT),
      ERROR_CODES.PERMISSION_DENIED,
      /private/,
    );
  });

  it("requires a reason to add a Code atom and shows it in the undo history", async () => {
    await expectToolError(
      runTool("add_atom", { type: "Code" }, EDIT),
      ERROR_CODES.INVALID_PARAMS,
      /needs a "reason"/,
    );
    // Tests have no CAD worker; a stub lets the new Code atom compute.
    const realCad = GlobalVariables.cad;
    GlobalVariables.cad = { code: async () => 0 };
    try {
      await runTool(
        "add_atom",
        { type: "Code", reason: "spiral layout math" },
        EDIT,
      );
    } finally {
      GlobalVariables.cad = realCad;
    }
    const history = await runTool("get_undo_history", {}, READ);
    expect(history.steps[0].description).toBe(
      "AI: add Code (spiral layout math)",
    );
  });

  it("can import inside apply_edits and wire the result by name", async () => {
    __test__.fetchers.search = async () => [];
    __test__.fetchers.projectFile = async () => fakeProject();
    await runTool(
      "apply_edits",
      {
        description: "import and wire",
        edits: [
          {
            tool: "add_github_molecule",
            arguments: { repo: "someone/Doubler", ref: "Doubler" },
          },
          { tool: "add_atom", arguments: { type: "Constant", name: "Size" } },
          {
            tool: "connect",
            arguments: { from: "Size", to: "Doubler", input: "Width" },
          },
        ],
      },
      EDIT,
    );
    expect(await valueOf("Doubler")).toBe(10);
    expect(GlobalVariables.undoCommandStack).toHaveLength(1);
  });

  it("keeps an imported GitHub molecule's name from its project", async () => {
    __test__.fetchers.search = async () => [];
    __test__.fetchers.projectFile = async () => fakeProject();
    await expectToolError(
      runTool(
        "add_github_molecule",
        { repo: "someone/Doubler", name: "Blade" },
        EDIT,
      ),
      ERROR_CODES.INVALID_PARAMS,
      /unknown argument "name"/,
    );
    const { id } = await runTool(
      "add_github_molecule",
      { repo: "someone/Doubler" },
      EDIT,
    );
    await expectToolError(
      runTool(
        "set_param",
        { atom: id, param: "Molecule Name", value: "Blade" },
        EDIT,
      ),
      ERROR_CODES.CONFLICT,
      /locked/,
    );
    expect(resolveAtom(id).name).toBe("Doubler");
  });
});

describe("importing files from GitHub", () => {
  const realFetchers = { ...__test__.fetchers };
  const realCad = GlobalVariables.cad;
  const realFetchFileContent = GlobalVariables.fetchFileContent;
  let fetched;
  let deleted;
  let realDeleteFile;

  beforeEach(() => {
    fetched = [];
    deleted = [];
    __test__.fetchers.publicFile = async () => {};
    // Tests have no CAD worker or GitHub login; stub the Import atom's loaders.
    GlobalVariables.cad = { importingSTEP: async () => 0 };
    GlobalVariables.fetchFileContent = async (owner, repo, path, ref) => {
      fetched.push([owner, repo, path, ref]);
      return { data: { sha: "abc123", content: btoa("ISO-10303-21;") } };
    };
    realDeleteFile = GlobalVariables.deleteFile;
    GlobalVariables.deleteFile = (...args) => deleted.push(args);
  });

  afterEach(() => {
    Object.assign(__test__.fetchers, realFetchers);
    GlobalVariables.cad = realCad;
    GlobalVariables.fetchFileContent = realFetchFileContent;
    GlobalVariables.deleteFile = realDeleteFile;
  });

  it("links an Import atom to the file as one undoable step", async () => {
    const result = await runTool(
      "import_file",
      { url: "https://github.com/MaslowCNC/Maslow4/blob/main/Belt%20End.step" },
      EDIT,
    );
    expect(result).toMatchObject({
      type: "Import",
      file: "MaslowCNC/Maslow4/Belt End.step",
      git_ref: "main",
      file_type: "STEP",
    });
    const atom = resolveAtom(result.id);
    expect(atom).toMatchObject({
      fileName: "Belt End.step",
      type: "STEP",
      repoOwner: "MaslowCNC",
      repoName: "Maslow4",
      gitRef: "main",
    });
    await settle();
    expect(fetched).toEqual([
      ["MaslowCNC", "Maslow4", "Belt End.step", "main"],
    ]);
    expect(atom.serialize()).toMatchObject({
      fileName: "Belt End.step",
      repoOwner: "MaslowCNC",
      gitRef: "main",
    });

    const history = await runTool("get_undo_history", {}, READ);
    expect(history.steps.map((s) => s.description)).toEqual([
      "AI: import Belt End.step",
    ]);
    // Neither the Delete key's file cleanup nor undoing the import may delete
    // the linked file.
    atom.deleteUploadedFile();
    expect(deleted).toEqual([]);
    await runTool("undo", {}, EDIT);
    expect(top.nodesOnTheScreen.find((a) => a === atom)).toBeUndefined();
    expect(deleted).toEqual([]);
  });

  it("can import inside apply_edits and wire the result by ref", async () => {
    await runTool(
      "apply_edits",
      {
        description: "import and place",
        edits: [
          {
            tool: "import_file",
            arguments: {
              url: "https://raw.githubusercontent.com/o/r/refs/heads/dev/parts/Arm.STP",
              ref: "arm",
            },
          },
          { tool: "add_atom", arguments: { type: "Move", ref: "place" } },
          {
            tool: "connect",
            arguments: { from: "arm", to: "place", input: "geometry" },
          },
        ],
      },
      EDIT,
    );
    const imported = top.nodesOnTheScreen.find((a) => a.atomType === "Import");
    expect(imported).toMatchObject({
      fileName: "parts/Arm.STP",
      type: "STEP",
      gitRef: "dev",
    });
    expect(GlobalVariables.undoCommandStack).toHaveLength(1);
  });

  it("explains addresses it can't import", async () => {
    for (const [url, pattern] of [
      ["not a url", /not a web address/],
      ["https://example.com/a.step", /isn't on GitHub/],
      ["https://github.com/o/r", /doesn't point to a file/],
      ["https://github.com/o/r/tree/main/parts", /doesn't point to a file/],
      ["https://github.com/o/r/blob/main/model.obj", /\.step, \.stp, \.stl/],
    ]) {
      await expectToolError(
        runTool("import_file", { url }, EDIT),
        ERROR_CODES.INVALID_PARAMS,
        pattern,
      );
    }
    __test__.fetchers.publicFile = async () => {
      throw new Error("not found");
    };
    await expectToolError(
      runTool(
        "import_file",
        { url: "https://github.com/me/Secret/blob/main/a.stl" },
        EDIT,
      ),
      ERROR_CODES.NOT_FOUND,
      /public repositories/,
    );
    expect(top.nodesOnTheScreen).toHaveLength(0);
    expect(GlobalVariables.undoCommandStack).toHaveLength(0);
  });

  it("parses the ref and path of GitHub file addresses", () => {
    expect(
      parseGitHubFileUrl(
        "https://github.com/o/r/raw/0a1b2c/dir/sub/Plate.svg?raw=true",
      ),
    ).toEqual({
      owner: "o",
      repo: "r",
      ref: "0a1b2c",
      path: "dir/sub/Plate.svg",
      name: "Plate.svg",
      type: "SVG",
    });
    expect(
      parseGitHubFileUrl("https://raw.githubusercontent.com/o/r/main/a.stl"),
    ).toMatchObject({ ref: "main", path: "a.stl", type: "STL" });
  });
});

describe("atom names follow the editor's rules", () => {
  it("refuses to name atoms the editor doesn't let users rename", async () => {
    for (const type of ["Rectangle", "Extrude", "Equation", "Code"]) {
      await expectToolError(
        runTool("add_atom", { type, name: "Blade", reason: "x" }, EDIT),
        ERROR_CODES.INVALID_PARAMS,
        /keep their standard name/,
      );
    }
    expect(top.nodesOnTheScreen).toHaveLength(0);
    // Molecules, Inputs, and Constants can be named.
    await runTool("add_atom", { type: "Molecule", name: "Frame" }, EDIT);
    await runTool("add_atom", { type: "Constant", name: "Gap" }, EDIT);
    expect(nameOf("Frame")).toBe("Frame");
    expect(nameOf("Gap")).toBe("Gap");
  });

  it("lets a batch refer to new atoms by ref without renaming them", async () => {
    await buildWidthAndDouble();
    const { results } = await runTool(
      "apply_edits",
      {
        description: "times five",
        edits: [
          { tool: "add_atom", arguments: { type: "Equation", ref: "five" } },
          {
            tool: "set_param",
            arguments: {
              atom: "five",
              param: "Current Equation",
              value: "x * 5",
            },
          },
          {
            tool: "connect",
            arguments: { from: "Width", to: "five", input: "x" },
          },
        ],
      },
      EDIT,
    );
    const id = results[0].result.id;
    expect(await valueOf(id)).toBe(50);
    expect(nameOf(id)).not.toBe("five");
    // Refs only live for their batch.
    await expectToolError(
      runTool("get_atom", { atom: "five" }, READ),
      ERROR_CODES.NOT_FOUND,
    );
  });

  it("restores standard names changed by older bridge versions, undoably", async () => {
    const realCad = GlobalVariables.cad;
    GlobalVariables.cad = { code: async () => 0 };
    try {
      const { id } = await runTool(
        "add_atom",
        { type: "Code", reason: "test" },
        EDIT,
      );
      await runTool("add_atom", { type: "Molecule", name: "Frame" }, EDIT);
      await runTool("add_atom", { type: "Constant", name: "Gap" }, EDIT);
      // Simulate the old bug: a built-in atom with a custom name.
      resolveAtom(id).name = "Curl";
      const result = await runTool("reset_atom_names", {}, EDIT);
      expect(result.renamed).toEqual([{ id, from: "Curl", to: "Code" }]);
      expect(nameOf(id)).toBe("Code");
      expect(nameOf("Frame")).toBe("Frame");
      expect(nameOf("Gap")).toBe("Gap");
      await runTool("undo", {}, EDIT);
      expect(nameOf(id)).toBe("Curl");
    } finally {
      GlobalVariables.cad = realCad;
    }
  });
});

describe("array params", () => {
  /** An array Input named Positions, as an agent would add one. */
  async function arrayInput(params = {}) {
    return (
      await runTool(
        "add_atom",
        {
          type: "Input",
          name: "Positions",
          params: { "Input Type": "array", ...params },
        },
        EDIT,
      )
    ).id;
  }

  it("sets an array Input's Default Values from a list, as one undo step", async () => {
    const id = await arrayInput();
    // The properties panel has never shown this atom
    expect(resolveAtom(id).setInputChanged).toBeUndefined();
    GlobalVariables.undoCommandStack = [];

    const result = await runTool(
      "set_param",
      { atom: id, param: "Default Values", value: [10, 20, 35] },
      EDIT,
    );
    expect(result.value).toEqual([10, 20, 35]);
    expect(resolveAtom(id).options).toEqual([10, 20, 35]);
    expect(resolveAtom(id).setInputChanged).toBeUndefined();
    await settle();
    expect(resolveAtom(id).value).toEqual([10, 20, 35]);

    const { params } = await runTool("get_atom", { atom: id }, READ);
    expect(params.find((p) => p.label === "Default Values")).toMatchObject({
      type: "array",
      value: [10, 20, 35],
    });

    await runTool("undo", {}, EDIT);
    expect(resolveAtom(id).options).toEqual([]);
  });

  it("takes Default Values with the Input in add_atom, and as text", async () => {
    const id = await arrayInput({ "Default Values": [1, 2.5] });
    expect(resolveAtom(id).options).toEqual([1, 2.5]);
    await runTool(
      "set_param",
      { atom: id, param: "Default Values", value: "4, 5,6" },
      EDIT,
    );
    expect(resolveAtom(id).options).toEqual([4, 5, 6]);
    await runTool(
      "set_param",
      { atom: id, param: "Default Values", value: "[7, 8]" },
      EDIT,
    );
    expect(resolveAtom(id).options).toEqual([7, 8]);
  });

  it("shows a long list whole", async () => {
    const list = Array.from({ length: 40 }, (_, i) => i * 5);
    const id = await arrayInput({ "Default Values": list });
    const { params } = await runTool("get_atom", { atom: id }, READ);
    expect(params.find((p) => p.label === "Default Values").value).toEqual(
      list,
    );
  });

  it("refuses values that aren't a list of plain values", async () => {
    const id = await arrayInput();
    for (const value of [{ a: 1 }, [[1, 2]], 5, "[1, 2"]) {
      await expectToolError(
        runTool(
          "set_param",
          { atom: id, param: "Default Values", value },
          EDIT,
        ),
        ERROR_CODES.INVALID_PARAMS,
        /needs a list/,
      );
    }
  });

  it("sets a molecule's array input from its parent", async () => {
    const mol = (
      await runTool("add_atom", { type: "Molecule", name: "Holes" }, EDIT)
    ).id;
    await runTool(
      "add_atom",
      {
        type: "Input",
        molecule: mol,
        name: "Positions",
        params: { "Input Type": "array", "Default Values": [1, 2] },
      },
      EDIT,
    );
    const result = await runTool(
      "set_param",
      { atom: mol, param: "Positions", value: [30, 60, 90] },
      EDIT,
    );
    expect(result.value).toEqual([30, 60, 90]);
    const holes = resolveAtom(mol);
    expect(holes.inputs.find((ap) => ap.name === "Positions").value).toEqual([
      30, 60, 90,
    ]);
  });
});

describe("range inputs", () => {
  it("sets a range Input's Step, and shows its molecule's slider with it", async () => {
    const mol = (
      await runTool("add_atom", { type: "Molecule", name: "Couch" }, EDIT)
    ).id;
    const id = (
      await runTool(
        "add_atom",
        {
          type: "Input",
          molecule: mol,
          name: "Back_Angle",
          params: { "Input Type": "range", "Min Value": 0, "Max Value": 113.9 },
        },
        EDIT,
      )
    ).id;
    const slider = async () =>
      (await runTool("get_atom", { atom: mol }, READ)).params.find(
        (p) => p.label === "Back_Angle",
      );
    const step = async () =>
      (await runTool("get_atom", { atom: id }, READ)).params.find(
        (p) => p.label === "Step",
      );

    // No step set: tenths, from 113.9
    expect(await slider()).toMatchObject({
      type: "rangeSlider",
      min: 0,
      max: 113.9,
      step: 0.1,
    });
    expect(await step()).toMatchObject({ type: "number", value: 0.1 });

    const result = await runTool(
      "set_param",
      { atom: id, param: "Step", value: 5 },
      EDIT,
    );
    expect(result.value).toBe(5);
    expect(resolveAtom(id).step).toBe(5);
    expect(await slider()).toMatchObject({ max: 113.9, step: 5 });

    // The slider's max is still a value the molecule takes
    await runTool(
      "set_param",
      { atom: mol, param: "Back_Angle", value: 113.9 },
      EDIT,
    );
    expect(
      resolveAtom(mol).inputs.find((ap) => ap.name === "Back_Angle").value,
    ).toBe(113.9);

    await runTool("undo", {}, EDIT);
    await runTool("undo", {}, EDIT);
    expect(resolveAtom(id).step).toBeUndefined();
    expect((await slider()).step).toBe(0.1);
  });

  it("takes Step with the Input in add_atom", async () => {
    const id = (
      await runTool(
        "add_atom",
        {
          type: "Input",
          name: "Shelves",
          params: {
            "Input Type": "range",
            "Min Value": 1,
            "Max Value": 6,
            Step: 1,
          },
        },
        EDIT,
      )
    ).id;
    expect(resolveAtom(id)).toMatchObject({ min: 1, max: 6, step: 1 });
  });
});

describe("input selections", () => {
  /** A molecule whose input named Shape is an Input atom of `type`. */
  async function selectionMolecule(type = "edgeselect") {
    const mol = (
      await runTool("add_atom", { type: "Molecule", name: "Pick" }, EDIT)
    ).id;
    await runTool(
      "add_atom",
      {
        type: "Input",
        molecule: mol,
        name: "Shape",
        params: { "Input Type": type },
      },
      EDIT,
    );
    await runTool(
      "add_atom",
      { type: "Input", molecule: mol, name: "Size" },
      EDIT,
    );
    return mol;
  }

  it("shows what a selection input picks and its picks", async () => {
    const mol = await selectionMolecule();
    const { inputs } = await runTool("get_atom", { atom: mol }, READ);
    expect(inputs.find((i) => i.name === "Shape")).toMatchObject({
      type: "geometry",
      selects: "edges",
      picks: [],
    });
    expect(inputs.find((i) => i.name === "Size").selects).toBeUndefined();

    const input = resolveAtom(`${nameOf(mol)}/Shape`);
    input.selectedEdgeData = { 0: [4, 7], 2: [1] };
    const after = await runTool("get_atom", { atom: mol }, READ);
    expect(after.inputs.find((i) => i.name === "Shape").picks).toEqual([
      { part: 0, index: 4 },
      { part: 0, index: 7 },
      { part: 2, index: 1 },
    ]);
  });

  it("explains which inputs take picks", async () => {
    const mol = await selectionMolecule("faceselect");
    await expectToolError(
      runTool(
        "set_input_selection",
        { atom: mol, input: "Size", picks: [] },
        EDIT,
      ),
      ERROR_CODES.INVALID_PARAMS,
      /isn't an edge-select.*"Shape" \(faces\)/,
    );
  });

  it("needs a shape connected before picking", async () => {
    const mol = await selectionMolecule();
    await expectToolError(
      runTool(
        "set_input_selection",
        { atom: mol, input: "Shape", picks: [{ center: [0, 0, 0] }] },
        EDIT,
      ),
      ERROR_CODES.CONFLICT,
      /Nothing is connected to "Shape".*Connect the shape/,
    );
  });

  it("picks on an imported GitHub molecule's inputs, not inside it", async () => {
    const mol = await selectionMolecule();
    const imported = resolveAtom(mol);
    imported.atomType = "GitHubMolecule";
    // Its own inputs are set from its panel, like any molecule's
    await expectToolError(
      runTool(
        "set_input_selection",
        { atom: mol, input: "Shape", picks: [{ center: [0, 0, 0] }] },
        EDIT,
      ),
      ERROR_CODES.CONFLICT,
      /Nothing is connected/,
    );
    // A molecule inside it belongs to the other project
    const inner = new Molecule({
      x: 0.5,
      y: 0.5,
      parent: imported,
      uniqueID: GlobalVariables.generateUniqueID(),
      name: "Inner",
    });
    imported.nodesOnTheScreen.push(inner);
    await expectToolError(
      runTool(
        "set_input_selection",
        { atom: inner.uniqueID, input: "Shape", picks: [] },
        EDIT,
      ),
      ERROR_CODES.PERMISSION_DENIED,
      /read-only/,
    );
  });

  it("checks each pick before looking at the geometry", async () => {
    const mol = await selectionMolecule();
    for (const [pick, message] of [
      [{ point: [0, 0, 0], center: [0, 0, 0] }, /point or center, not both/],
      [{ index: 2 }, /index needs the part/],
      [{ part: 0, index: 1, point: [1, 2, 3] }, /index or point\/center/],
      [{ center: [0, 0, 0], type: "plane" }, /isn't a type of edges/],
      [{ point: [0, 0] }, /"point" needs \[x, y, z\]/],
      [{ part: 0 }, /give point or center/],
      [{ nearest: [0, 0, 0] }, /unknown "nearest"/],
    ]) {
      await expectToolError(
        runTool(
          "set_input_selection",
          { atom: mol, input: "Shape", picks: [pick] },
          EDIT,
        ),
        ERROR_CODES.INVALID_PARAMS,
        message,
      );
    }
  });

  it("picks whole parts on a part-select input", async () => {
    const mol = await selectionMolecule("partselect");
    await expectToolError(
      runTool(
        "set_input_selection",
        {
          atom: mol,
          input: "Shape",
          picks: [{ part: 0, index: 1 }],
        },
        EDIT,
      ),
      ERROR_CODES.INVALID_PARAMS,
      /picks whole parts/,
    );
  });
});

describe("get_bom", () => {
  const entries = [
    { BOMitemName: "Screw", numberNeeded: 4, costUSD: 0.4, source: "" },
    ...["Side", "Side"].map((BOMitemName) => ({
      BOMitemName,
      numberNeeded: 1,
      costUSD: 0,
      source: "",
      madeBy: "Cut",
      material: "18 mm plywood",
    })),
  ];
  const items = [{ item: "Screw", quantity: 4, cost_usd: 0.4, source: null }];
  let realCad;

  beforeEach(() => {
    realCad = GlobalVariables.cad;
    top.status = "ready";
    top.value = {
      geometry: "g",
      geometryType: "replicad.Shape3D",
      tags: [],
      bom: entries,
    };
    top.compiledBom = top.compileBom();
  });
  afterEach(() => {
    GlobalVariables.cad = realCad;
  });

  it("lists what to buy, and what to make with sizes", async () => {
    const measure = { size: [452, 400, 18], volume: 1 };
    GlobalVariables.cad = {
      measureParts: async () => [null, measure, measure],
    };
    expect(await runTool("get_bom", {}, READ)).toMatchObject({
      items,
      total_cost_usd: 0.4,
      cut: [
        {
          part: "Side",
          material: "18 mm plywood",
          quantity: 2,
          size: [452, 400, 18],
        },
      ],
      print: [],
    });
  });

  it("still lists the parts when they can't be measured", async () => {
    GlobalVariables.cad = {
      measureParts: async () => {
        throw new Error("worker stopped");
      },
    };
    const result = await runTool("get_bom", {}, READ);
    expect(result.sizes_error).toMatch(/worker stopped/);
    expect(result.items).toEqual(items);
    expect(result.cut[0]).not.toHaveProperty("size");
  });
});

describe("Extract Tag", () => {
  /** One part per tag: Extract Tag lists and picks tags without the CAD worker. */
  const parts = (...tags) => ({
    geometry: tags.map((tag) => ({ geometry: `shape-${tag}`, tags: [tag] })),
    tags: [],
  });

  /** A Constant standing in for the project's parts. */
  async function partsSource(...tags) {
    const { id } = await runTool(
      "add_atom",
      { type: "Constant", name: "Parts" },
      EDIT,
    );
    const source = resolveAtom(id);
    source.setReady(parts(...tags));
    return source;
  }

  /** An Extract Tag in `molecule` wired to `from`, with `tags` ticked. */
  async function extractTag(from, tags, molecule) {
    const { id } = await runTool(
      "add_atom",
      {
        type: "ExtractTag",
        inputs: { geometry: from },
        ...(molecule ? { molecule } : {}),
      },
      EDIT,
    );
    for (const tag of tags) {
      await runTool("set_param", { atom: id, param: tag, value: true }, EDIT);
    }
    return resolveAtom(id);
  }

  /** Each tag checkbox get_atom lists, with whether it's ticked. */
  async function tagBoxes(atom) {
    const { params } = await runTool("get_atom", { atom: atom.uniqueID }, READ);
    return params
      .filter((p) => !["Untagged", "Not Keep Out"].includes(p.label))
      .map((p) => [p.label, p.value]);
  }

  /** What a failed batch must leave as it was. */
  const stateOf = (atom) => ({
    name: atom.name,
    selectedTags: [...atom.selectedTags],
    includeUntagged: atom.includeUntagged,
    notKeepOut: atom.notKeepOut,
    value: JSON.stringify(atom.value),
  });

  /** The parts' tags were renamed: the ones these Extract Tags tick are gone. */
  async function renamedTags() {
    const source = await partsSource("wood 18mm", "wood 12mm");
    const first = await extractTag(source.uniqueID, ["wood 18mm"]);
    const second = await extractTag(source.uniqueID, ["wood 12mm"]);
    await runTool(
      "set_param",
      { atom: first.uniqueID, param: "Untagged", value: true },
      EDIT,
    );
    first.name = "Sheet A parts";
    source.setReady(
      parts("cnc 18mm blank A", "cnc 18mm blank B", "panel saw 18mm"),
    );
    await settle();
    GlobalVariables.undoCommandStack = [];
    return { first, second };
  }

  it("leaves every Extract Tag as it was when a batch fails", async () => {
    const { first, second } = await renamedTags();
    const boxesBefore = await tagBoxes(first);
    expect(boxesBefore).toEqual([
      ["cnc 18mm blank A", false],
      ["cnc 18mm blank B", false],
      ["panel saw 18mm", false],
      ["wood 18mm (missing)", true],
    ]);
    const before = [stateOf(first), stateOf(second)];

    const err = await expectToolError(
      runTool(
        "apply_edits",
        {
          description: "re-point the cut sheets",
          edits: [
            {
              tool: "set_param",
              arguments: {
                atom: first.uniqueID,
                param: "wood 18mm (missing)",
                value: false,
              },
            },
            {
              tool: "set_param",
              arguments: {
                atom: first.uniqueID,
                param: "cnc 18mm blank A",
                value: true,
              },
            },
            {
              tool: "set_param",
              arguments: {
                atom: second.uniqueID,
                param: "wood 12mm (missing)",
                value: false,
              },
            },
            {
              tool: "set_param",
              arguments: {
                atom: second.uniqueID,
                param: "Not Keep Out",
                value: true,
              },
            },
            {
              tool: "set_param",
              arguments: {
                atom: second.uniqueID,
                param: "plywood",
                value: true,
              },
            },
          ],
        },
        EDIT,
      ),
      ERROR_CODES.NOT_FOUND,
    );
    expect(err.message).toMatch(
      /Edit 5 \(set_param\) failed, so none of the 5 edits were applied/,
    );
    await settle();
    expect([stateOf(first), stateOf(second)]).toEqual(before);
    expect(await tagBoxes(first)).toEqual(boxesBefore);
    expect(GlobalVariables.undoCommandStack).toHaveLength(0);
  });

  it("undoes changes to an Extract Tag, one agent step each", async () => {
    const { first } = await renamedTags();
    const before = stateOf(first);
    await runTool(
      "set_param",
      { atom: first.uniqueID, param: "wood 18mm (missing)", value: false },
      EDIT,
    );
    const result = await runTool(
      "set_param",
      { atom: first.uniqueID, param: "cnc 18mm blank A", value: true },
      EDIT,
    );
    expect(result.renamed).toMatchObject({
      to: "Extract cnc 18mm blank A, Untagged",
    });
    expect(GlobalVariables.undoCommandStack).toHaveLength(2);

    await runTool("undo", {}, EDIT);
    await runTool("undo", {}, EDIT);
    await settle();
    expect(stateOf(first)).toEqual(before);
  });

  it("computes a deferred Extract Tag before matching its tags", async () => {
    const source = await partsSource("wood 6mm", "wood 12mm", "wood 18mm");
    // Nothing uses the Extract Tags in this molecule
    await runTool("add_atom", { type: "Molecule", name: "Cut Sheets" }, EDIT);
    await runTool(
      "add_atom",
      {
        type: "Input",
        molecule: "Cut Sheets",
        name: "Shapes",
        params: { "Input Type": "geometry" },
      },
      EDIT,
    );
    await runTool(
      "connect",
      { from: source.uniqueID, to: "Cut Sheets", input: "Shapes" },
      EDIT,
    );
    // Computed once with its molecule open, then deferred when it's left
    await runTool("open_molecule", { molecule: "Cut Sheets" }, READ);
    const used = await extractTag(
      "Cut Sheets/Shapes",
      ["wood 12mm"],
      "Cut Sheets",
    );
    const neverComputed = resolveAtom(
      (
        await runTool(
          "add_atom",
          {
            type: "ExtractTag",
            molecule: "Cut Sheets",
            inputs: { geometry: "Cut Sheets/Shapes" },
          },
          EDIT,
        )
      ).id,
    );
    await settle();
    expect(used.tagList.tags.map((t) => t.tag)).toEqual([
      "wood 6mm",
      "wood 12mm",
      "wood 18mm",
    ]);
    await runTool("open_molecule", { molecule: "" }, READ);
    expect(isDeferred(used)).toBe(true);
    expect(isDeferred(neverComputed)).toBe(true);
    // As when the project opens: nothing has listed its input's tags yet
    neverComputed.tagList = { source: undefined, tags: [] };
    neverComputed.readyEpoch = undefined;

    // The parts' tags change while nothing computes the Extract Tags, so
    // they still list the old ones
    source.setReady(parts("cnc 18mm blank A", "panel saw 18mm"));
    await settle();
    expect(used.tagList.tags.map((t) => t.tag)).toContain("wood 6mm");

    await runTool(
      "set_param",
      { atom: used.uniqueID, param: "wood 12mm (missing)", value: false },
      EDIT,
    );
    await runTool(
      "set_param",
      { atom: used.uniqueID, param: "cnc 18mm blank A", value: true },
      EDIT,
    );
    expect(used.selectedTags).toEqual(["cnc 18mm blank A"]);
    await runTool(
      "set_param",
      { atom: neverComputed.uniqueID, param: "panel saw 18mm", value: true },
      EDIT,
    );
    expect(neverComputed.selectedTags).toEqual(["panel saw 18mm"]);
    await settle();
    expect(used.value.geometry.map((p) => p.tags)).toEqual([
      ["cnc 18mm blank A"],
    ]);
  });

  it("says when an atom's parameters wait on its inputs", async () => {
    const { id } = await runTool("add_atom", { type: "ExtractTag" }, EDIT);
    await expectToolError(
      runTool("set_param", { atom: id, param: "wood", value: true }, EDIT),
      ERROR_CODES.NOT_FOUND,
      /Parameters: Untagged, Not Keep Out\. .*inputs/,
    );
  });
});

describe("Assembly inputs", () => {
  /** Each ShapeN input of `atom`, in order, with the name of what feeds it. */
  const shapeInputs = (atom) =>
    atom.inputs
      .filter((i) => i.name.startsWith("Shape"))
      .map((i) => [
        i.name,
        i.connectors[0]?.attachmentPoint1.parentMolecule.name ?? null,
      ]);

  /**
   * An Assembly whose first input is free and whose next three are fed by
   * parts A, B and C: deleting A and B removes their inputs, as the Assembly
   * keeps only one free input.
   */
  async function assemblyWithFreeFirstInput() {
    const { results } = await runTool(
      "apply_edits",
      {
        description: "parts",
        edits: [
          ...["X", "Y", "A", "B", "C"].map((name) => ({
            tool: "add_atom",
            arguments: { type: "Molecule", name },
          })),
          { tool: "add_atom", arguments: { type: "Assembly", ref: "asm" } },
          ...["X", "Y", "A", "B", "C"].map((from, i) => ({
            tool: "connect",
            arguments: { from, to: "asm", input: `Shape${i + 1}` },
          })),
          { tool: "delete_atoms", arguments: { atoms: ["X", "Y"] } },
        ],
      },
      EDIT,
    );
    const asm = resolveAtom(results[5].result.id);
    await settle();
    expect(shapeInputs(asm)).toEqual([
      ["Shape 1", null],
      ["Shape3", "A"],
      ["Shape4", "B"],
      ["Shape5", "C"],
    ]);
    GlobalVariables.undoCommandStack = [];
    return asm;
  }

  it("rewires deleted parts when a batch that deleted them fails", async () => {
    const asm = await assemblyWithFreeFirstInput();
    const before = shapeInputs(asm);
    await expectToolError(
      runTool(
        "apply_edits",
        {
          description: "swap parts",
          edits: [
            { tool: "delete_atoms", arguments: { atoms: ["A", "B"] } },
            {
              tool: "set_param",
              arguments: { atom: asm.uniqueID, param: "nope", value: 1 },
            },
          ],
        },
        EDIT,
      ),
      ERROR_CODES.NOT_FOUND,
      /Edit 2 \(set_param\) failed, so none of the 2 edits were applied/,
    );
    await settle();
    expect(shapeInputs(asm)).toEqual(before);
    expect(GlobalVariables.undoCommandStack).toHaveLength(0);
  });

  it("rewires deleted parts on undo", async () => {
    const asm = await assemblyWithFreeFirstInput();
    const before = shapeInputs(asm);
    await runTool("delete_atoms", { atoms: ["A", "B"] }, EDIT);
    expect(shapeInputs(asm)).toEqual([
      ["Shape 1", null],
      ["Shape5", "C"],
    ]);
    await runTool("undo", {}, EDIT);
    await settle();
    expect(shapeInputs(asm)).toEqual(before);
  });

  it("rewires inputs disconnected one after another when a batch fails", async () => {
    const { results } = await runTool(
      "apply_edits",
      {
        description: "parts",
        edits: [
          { tool: "add_atom", arguments: { type: "Molecule", name: "A" } },
          { tool: "add_atom", arguments: { type: "Molecule", name: "B" } },
          { tool: "add_atom", arguments: { type: "Assembly", ref: "asm" } },
          {
            tool: "connect",
            arguments: { from: "A", to: "asm", input: "Shape 1" },
          },
          {
            tool: "connect",
            arguments: { from: "B", to: "asm", input: "Shape2" },
          },
        ],
      },
      EDIT,
    );
    const asm = resolveAtom(results[2].result.id);
    await settle();
    const before = shapeInputs(asm);
    expect(before).toEqual([
      ["Shape 1", "A"],
      ["Shape2", "B"],
      ["Shape3", null],
    ]);
    await expectToolError(
      runTool(
        "apply_edits",
        {
          description: "unwire",
          edits: [
            {
              tool: "disconnect",
              arguments: { atom: asm.uniqueID, input: "Shape 1" },
            },
            {
              tool: "disconnect",
              arguments: { atom: asm.uniqueID, input: "Shape2" },
            },
            { tool: "delete_atoms", arguments: { atoms: ["Nothing"] } },
          ],
        },
        EDIT,
      ),
      ERROR_CODES.NOT_FOUND,
    );
    await settle();
    expect(shapeInputs(asm)).toEqual(before);
  });

  it("wires a new part into the place of a deleted one in the same batch", async () => {
    const asm = await assemblyWithFreeFirstInput();
    const { results } = await runTool(
      "apply_edits",
      {
        description: "swap parts",
        edits: [
          { tool: "delete_atoms", arguments: { atoms: ["A", "B"] } },
          { tool: "add_atom", arguments: { type: "Molecule", name: "D" } },
          {
            tool: "connect",
            arguments: { from: "D", to: asm.uniqueID, input: "Shape3" },
          },
        ],
      },
      EDIT,
    );
    expect(results[2].result).toMatchObject({
      input: "Shape3",
      next_free_input: "Shape 1",
    });
    await settle();
    // Cut in the order the inputs are numbered, as A was
    expect(shapeInputs(asm)).toEqual([
      ["Shape 1", null],
      ["Shape3", "D"],
      ["Shape5", "C"],
    ]);
    await runTool("undo", {}, EDIT);
    await settle();
    expect(shapeInputs(asm)).toEqual([
      ["Shape 1", null],
      ["Shape3", "A"],
      ["Shape4", "B"],
      ["Shape5", "C"],
    ]);
  });
});
