// A molecule whose output has no result yet used to show "processing"
// whenever its own inputs were ready, even with nothing inside computing. An
// Extract Tag with no tag ticked, or a wire disconnected inside, left that
// molecule and every molecule above it "processing" forever, so the project
// never finished and wait_for_settle timed out. A molecule now shows
// "processing" only while something inside it computes, at any depth, and
// "waiting" once nothing does.
//
// The CAD worker's functions run in this thread, so geometry is real.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/molecule-blocked-status.test.js

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
  proxy: (x) => x,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { Status } from "../src/prototypes/observableEntity.js";
import { CadWorkerManager } from "../src/worker/cadWorkerManager.js";
import * as interaction from "../src/worker/interaction.ts";
import * as worker from "../src/worker/worker.ts";
import { resolveAtom, runTool } from "../src/agent/runtime.js";

const EDIT = { mode: "edit" };
const READ = { mode: "read" };

/** Worker methods whose calls wait, each until its promise resolves */
let held = new Map();

/** Hold calls of a worker method until the returned function is called */
function holdCalls(method) {
  let release;
  held.set(method, new Promise((resolve) => (release = resolve)));
  return () => {
    held.delete(method);
    release();
  };
}

function inThreadCad() {
  const api = { ...interaction, ...worker };
  return new CadWorkerManager(function () {
    return {
      addEventListener() {},
      removeEventListener() {},
      terminate() {},
      postMessage() {},
      __proxy: new Proxy(
        {},
        {
          get:
            (_target, method) =>
            async (...args) => {
              if (!api[method]) return undefined;
              await held.get(method);
              const fn = worker.withReferencePolicy(method, api[method]);
              // Comlink copies values and proxies callbacks
              return fn(
                ...args.map((a) =>
                  typeof a === "function" ? a : structuredClone(a),
                ),
              );
            },
        },
      ),
    };
  }, 60_000);
}

let realCad;
let top;

beforeAll(async () => {
  await worker.started;
});

beforeEach(async () => {
  held = new Map();
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.undoCommandStack = [];
  GlobalVariables.undoCaptureStack = null;
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Proj" };
  GlobalVariables.cad = inThreadCad();
  top = new Molecule({
    x: 0.5,
    y: 0.5,
    parent: null,
    uniqueID: GlobalVariables.generateUniqueID(),
    topLevel: true,
  });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  // As the editor opens a project: this places the top level's Output atom
  await top.deserialize({
    atomType: "Molecule",
    name: "Proj",
    topLevel: true,
    unitsKey: "MM",
    allAtoms: [],
    allConnectors: [],
  });
});

afterEach(() => {
  GlobalVariables.cad = realCad;
  GlobalVariables.undoCaptureStack = null;
});

const settle = (timeout_ms = 10000) =>
  runTool("wait_for_settle", { timeout_ms }, READ);
const add = async (type, molecule, params) =>
  (await runTool("add_atom", { type, molecule, params }, EDIT)).id;
const addMolecule = (name, molecule) =>
  runTool("add_atom", { type: "Molecule", name, molecule }, EDIT);
const setParam = (atom, param, value) =>
  runTool("set_param", { atom, param, value }, EDIT);
const connect = (from, to, input = "geometry") =>
  runTool("connect", { from, to, input }, EDIT);
const toOutput = (from, molecule) =>
  connect(from, molecule.output.id, "number or geometry");
const toTopOutput = (from) =>
  connect(from, top.getOutputAtom().uniqueID, "number or geometry");
const statusOf = (id) => resolveAtom(id).status;
const firstInputOf = (id) => resolveAtom(id).inputs[0].name;

/** A 20 x 20 x 10 box tagged "a" in `molecule` (the top level if omitted) */
async function taggedBox(molecule) {
  const rectangle = await add("Rectangle", molecule, {
    "x length": 20,
    "y length": 20,
  });
  const extrude = await add("Extrude", molecule);
  await connect(rectangle, extrude);
  const tag = await add("Tag", molecule, { "Add Tag": "a" });
  await connect(extrude, tag);
  return { rectangle, tag };
}

// The parts of the 2D_Slice and Offset_2D library molecules that matter here
const SLICE_JS = `"use strict";
function run(shape) {
  return shape.onLeafs((leaf) => {
    const solid = leaf.geometry;
    const finder = new replicad.FaceFinder().inPlane("XY", 0);
    let faces = finder.applyFilter(solid);
    if (faces.length === 0) {
      const [[x0, y0], [x1, y1, z1]] = solid.boundingBox.bounds;
      const above = replicad
        .drawRectangle(x1 - x0 + 2, y1 - y0 + 2)
        .sketchOnPlane("XY")
        .extrude(z1 + 1)
        .translate((x0 + x1) / 2, (y0 + y1) / 2, 0);
      faces = finder.applyFilter(solid.cut(above));
    }
    leaf.geometry = replicad.drawFaceOutline(faces[0]);
    leaf.tags = [];
    return leaf;
  });
}`;
const OFFSET_JS = `"use strict";
function run(shape, distance = 1) {
  return shape.onLeafs((leaf) => {
    leaf.geometry = leaf.geometry.offset(distance);
    return leaf;
  });
}`;
const typed = (js) =>
  js
    .replace('"use strict";\n', "")
    .replace("run(shape)", "run(shape: Assembly): Assembly")
    .replace(
      "run(shape, distance = 1)",
      "run(shape: Assembly, distance: number = 1): Assembly",
    );

async function codeAtom(molecule, js) {
  const { id } = await runTool(
    "add_atom",
    { type: "Code", molecule, reason: "test" },
    EDIT,
  );
  await runTool(
    "set_code",
    { atom: id, code: typed(js), compiled_code: js },
    EDIT,
  );
  return id;
}

describe("a molecule whose output waits on something that won't change by itself", () => {
  it("waits, with the molecules above it, while an Extract Tag has no tag ticked", async () => {
    // Top: tagged box -> Outer (geometry input) -> Inner (geometry input) -> Move
    const { tag } = await taggedBox();
    const outer = await addMolecule("Outer");
    const outerShape = await add("Input", outer.id, {
      "Input Type": "geometry",
    });
    const inner = await addMolecule("Inner", outer.id);
    const innerShape = await add("Input", inner.id, {
      "Input Type": "geometry",
    });
    const move = await add("Move", inner.id, { zDist: -5 });
    await connect(innerShape, move);
    await toOutput(move, inner);
    await connect(outerShape, inner.id, firstInputOf(inner.id));
    await toOutput(inner.id, outer);
    await connect(tag, outer.id, firstInputOf(outer.id));
    await toTopOutput(outer.id);
    expect((await settle()).top_level_status).toBe(Status.READY);

    // Insert an Extract Tag before its tag is chosen
    const extract = await add("extracttag", inner.id);
    await runTool(
      "apply_edits",
      {
        description: "Insert an Extract Tag",
        edits: [
          {
            tool: "connect",
            arguments: { from: innerShape, to: extract, input: "geometry" },
          },
          {
            tool: "connect",
            arguments: { from: extract, to: move, input: "geometry" },
          },
        ],
      },
      EDIT,
    );
    const result = await settle(5000);

    expect(result.settled).toBe(true);
    expect(result.still_processing).toBeUndefined();
    expect(result.top_level_status).toBe(Status.WAITING);
    expect(result.waiting_on_inputs.map((a) => a.id)).toContain(extract);
    for (const id of [extract, move, inner.id, outer.id]) {
      expect(statusOf(id), resolveAtom(id).name).toBe(Status.WAITING);
    }

    // Ticking the tag computes everything
    await setParam(extract, "a", true);
    expect((await settle()).top_level_status).toBe(Status.READY);
    expect(statusOf(move)).toBe(Status.READY);
    expect(statusOf(outer.id)).toBe(Status.READY);
  }, 60000);

  it("waits when a wire inside is disconnected, and computes again when it's reconnected", async () => {
    const part = await addMolecule("Part");
    const rectangle = await add("Rectangle", part.id);
    const extrude = await add("Extrude", part.id);
    await connect(rectangle, extrude);
    const move = await add("Move", part.id, { zDist: -5 });
    await connect(extrude, move);
    await toOutput(move, part);
    await toTopOutput(part.id);
    expect((await settle()).top_level_status).toBe(Status.READY);

    await runTool("disconnect", { atom: move, input: "geometry" }, EDIT);
    const result = await settle(5000);
    expect(result.settled).toBe(true);
    expect(result.still_processing).toBeUndefined();
    expect(statusOf(part.id)).toBe(Status.WAITING);
    expect(top.status).toBe(Status.WAITING);

    await connect(extrude, move);
    expect((await settle()).top_level_status).toBe(Status.READY);
    expect(statusOf(part.id)).toBe(Status.READY);
  }, 60000);

  it("finishes when the slicing chain gets an empty assembly", async () => {
    // Untagged matches nothing in a box tagged "a": an empty assembly. Each
    // atom after it ends with a result or an error, never still computing.
    const part = await addMolecule("Part");
    const { tag } = await taggedBox(part.id);
    const extract = await add("extracttag", part.id);
    await connect(tag, extract);
    await settle();
    await setParam(extract, "Untagged", true);

    const move = await add("Move", part.id, { zDist: -5 });
    await connect(extract, move);
    const fusion = await add("Fusion", part.id, { simplify: false });
    await connect(move, fusion, "Shape1");
    const slice = await codeAtom(part.id, SLICE_JS);
    await connect(fusion, slice, "shape");
    const offset = await codeAtom(part.id, OFFSET_JS);
    await connect(slice, offset, "shape");
    await setParam(offset, "distance", -1.5);
    const extrude = await add("Extrude", part.id, { height: 4 });
    await connect(offset, extrude);
    const color = await add("Color", part.id, { Color: "Keep Out" });
    await connect(extrude, color);
    await toOutput(color, part);
    await toTopOutput(part.id);
    const chain = [extract, move, fusion, slice, offset, extrude, color];

    const result = await settle();
    expect(result.settled).toBe(true);
    const finished = [Status.READY, Status.ERROR, Status.UPSTREAM_ERROR];
    for (const id of [...chain, part.id]) {
      expect(finished, resolveAtom(id).atomType).toContain(statusOf(id));
    }

    // With the tag ticked instead, the whole chain computes
    await setParam(extract, "Untagged", false);
    await setParam(extract, "a", true);
    expect((await settle()).top_level_status).toBe(Status.READY);
    for (const id of chain) {
      expect(statusOf(id), resolveAtom(id).atomType).toBe(Status.READY);
    }
  }, 60000);
});

describe("a molecule whose output is on its way", () => {
  it("is processing while a molecule inside computes, even one waiting on an input it doesn't use", async () => {
    // Outer holds Inner, whose output is a Circle. Inner also has an input
    // it doesn't use, fed by an Extrude with nothing connected, which waits
    // forever. So Inner itself shows "waiting" until its output is ready.
    const outer = await addMolecule("Outer");
    const inner = await addMolecule("Inner", outer.id);
    await add("Input", inner.id, { "Input Type": "geometry" });
    const circle = await add("Circle", inner.id);
    await toOutput(circle, inner);
    const unconnected = await add("Extrude", outer.id);
    await connect(unconnected, inner.id, firstInputOf(inner.id));
    await toOutput(inner.id, outer);
    await toTopOutput(outer.id);
    await settle();

    const release = holdCalls("circle");
    await setParam(circle, "diameter", 7);
    // Long enough for a molecule with nothing computing inside to give up
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(statusOf(circle)).toBe(Status.PROCESSING);
    expect(statusOf(inner.id)).toBe(Status.WAITING);
    expect(statusOf(outer.id)).toBe(Status.PROCESSING);
    expect(top.status).toBe(Status.PROCESSING);

    release();
    await settle();
    expect(statusOf(circle)).toBe(Status.READY);
    expect(statusOf(outer.id)).not.toBe(Status.PROCESSING);
  }, 60000);

  it("shows processing, never waiting, through a recompute", async () => {
    const part = await addMolecule("Part");
    const { rectangle, tag } = await taggedBox(part.id);
    await toOutput(tag, part);
    await toTopOutput(part.id);
    expect((await settle()).top_level_status).toBe(Status.READY);

    const seen = new Map();
    for (const molecule of [resolveAtom(part.id), top]) {
      const setStatus = molecule.setStatus.bind(molecule);
      seen.set(molecule, []);
      molecule.setStatus = (status, value, propagate) => {
        seen.get(molecule).push(status);
        return setStatus(status, value, propagate);
      };
    }
    await setParam(rectangle, "x length", 30);
    expect((await settle()).top_level_status).toBe(Status.READY);

    for (const statuses of seen.values()) {
      expect(statuses).toContain(Status.PROCESSING);
      expect(statuses).not.toContain(Status.WAITING);
    }
  }, 60000);
});
