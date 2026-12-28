/**
 * Shapes that leave the geometry cache while atoms still use them.
 *
 * Atoms keep the ids of the shapes they computed, and the shapes are stored
 * in IndexedDB, which every tab of the site shares. Another tab's worker
 * deleted them: once the cache held more than four projects it evicted every
 * project but its own, and a save there swept away the shapes its own atoms
 * didn't use, in its project and every other one with the same id (projects
 * made the same way share one: six of one user's projects are all "id-1").
 * Then the next edit downstream of a deleted shape failed with "Geometry with
 * ID … not found in cache", and only reloading the page fixed it.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/geometry-cache-recovery.test.js
 */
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
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { Status } from "../src/prototypes/observableEntity.js";
import { CadWorkerManager } from "../src/worker/cadWorkerManager.js";
import * as interaction from "../src/worker/interaction.ts";
import * as worker from "../src/worker/worker.ts";
import * as util from "../src/worker/util.ts";
import { GeometryProvider } from "../src/worker/geometryProvider.ts";
import {
  deleteProjectCache,
  filter,
  shapeExists,
} from "../src/worker/indexeddbUtils.ts";
import { resolveAtom, runTool } from "../src/agent/runtime.js";

const EDIT = { mode: "edit" };
const READ = { mode: "read" };

// The worker methods called, in order
const calls = [];

/** A CadWorkerManager whose worker runs the real worker functions in-thread. */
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
              calls.push(method);
              const fn = worker.withReferencePolicy(method, api[method]);
              // Copied as comlink would, except callbacks (comlink proxies)
              return fn(
                ...args.map((arg) =>
                  typeof arg === "function" ? arg : structuredClone(arg),
                ),
              );
            },
        },
      ),
    };
  }, 60_000);
}

const settle = () => runTool("wait_for_settle", { timeout_ms: 60000 }, READ);
const add = async (type, args = {}) =>
  (await runTool("add_atom", { type, ...args }, EDIT)).id;
const connect = (from, to, input) =>
  runTool("connect", { from, to, input }, EDIT);
const setParam = (atom, param, value) =>
  runTool("set_param", { atom, param, value }, EDIT);
const errors = async () =>
  (await runTool("get_errors", {}, READ)).errors.map((e) => e.message);
const project = () => GlobalVariables.topLevelMolecule.getContext().project;

/** Loads every shape in an atom's result from the cache: throws if one is gone. */
async function loadShapes(atomId) {
  const atom = resolveAtom(atomId);
  const leaves = util.flattenAssembly(atom.value);
  expect(leaves.length).toBeGreaterThan(0);
  for (const leaf of leaves) {
    await util.geometryProvider.get(leaf.geometry, atom.getContext());
  }
}

describe("atoms whose shapes left the cache", () => {
  let realCad;

  beforeAll(async () => {
    await worker.started;
  });

  beforeEach(() => {
    realCad = GlobalVariables.cad;
    const canvas = document.createElement("canvas");
    GlobalVariables.canvas = { current: canvas };
    GlobalVariables.c = canvas.getContext("2d");
    GlobalVariables.writeToDisplay = () => {};
    GlobalVariables.undoCommandStack = [];
    GlobalVariables.undoCaptureStack = null;
    GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Proj" };
    GlobalVariables.cad = inThreadCad();
    // A project of its own, so nothing cached by an earlier run is reused
    const top = new Molecule({
      x: 0.5,
      y: 0.5,
      parent: null,
      uniqueID: `cache-recovery-${crypto.randomUUID()}`,
      topLevel: true,
    });
    top.name = "Proj";
    top.unitsKey = "MM";
    GlobalVariables.topLevelMolecule = top;
    GlobalVariables.currentMolecule = top;
  });

  afterEach(() => {
    GlobalVariables.cad = realCad;
    GlobalVariables.undoCaptureStack = null;
  });

  it("builds a deleted shape again from the atoms that made it", async () => {
    // The chains from the incident: a Rectangle feeding an Extrude, and a
    // Circle's Extrude moved into a make-disjoint Assembly
    const rectangle = await add("Rectangle", {
      params: { "x length": 68.1, "y length": 50 },
    });
    const slab = await add("Extrude", {
      params: { height: 10 },
      inputs: { geometry: rectangle },
    });
    const circle = await add("Circle", { params: { diameter: 10.2 } });
    const post = await add("Extrude", {
      params: { height: 40 },
      inputs: { geometry: circle },
    });
    const moved = await add("Move", {
      params: { xDist: 20 },
      inputs: { geometry: post },
    });
    const assembly = await add("Assembly");
    await connect(moved, assembly, "Shape1");
    await connect(slab, assembly, "Shape2");
    await settle();
    expect(await errors()).toEqual([]);

    // Another tab's worker deletes this project's cache
    await deleteProjectCache(project());

    // Edits downstream of the deleted shapes: the slab's new height is
    // extruded from the rectangle, and the moved post makes the Assembly
    // load both of its parts
    await setParam(slab, "height", 12);
    await setParam(moved, "xDist", 25);
    await settle();

    expect(await errors()).toEqual([]);
    for (const id of [rectangle, slab, circle, post, moved, assembly]) {
      expect(resolveAtom(id).status).toBe(Status.READY);
    }
    await loadShapes(assembly);
  });

  it("computes again a cached result whose shapes were deleted", async () => {
    // The inner Assembly cuts the post out of the block: a shape only it
    // makes, cached with the Assembly's result
    const square = await add("Rectangle", {
      params: { "x length": 30, "y length": 30 },
    });
    const block = await add("Extrude", {
      params: { height: 10 },
      inputs: { geometry: square },
    });
    const circle = await add("Circle", { params: { diameter: 12 } });
    const post = await add("Extrude", {
      params: { height: 30 },
      inputs: { geometry: circle },
    });
    const inner = await add("Assembly");
    await connect(post, inner, "Shape1");
    await connect(block, inner, "Shape2");
    const raised = await add("Move", {
      params: { zDist: 0 },
      inputs: { geometry: inner },
    });
    const base = await add("Rectangle", {
      params: { "x length": 80, "y length": 80 },
    });
    const plate = await add("Extrude", {
      params: { height: 5 },
      inputs: { geometry: base },
    });
    const outer = await add("Assembly");
    await connect(plate, outer, "Shape1");
    await connect(raised, outer, "Shape2");
    await settle();
    expect(await errors()).toEqual([]);

    // The shapes go but the inner Assembly's cached result, which names
    // them, stays: what a deletion cut short leaves behind
    await filter(project(), "ReplicadObject", () => false);

    await setParam(raised, "zDist", 3);
    await settle();

    expect(await errors()).toEqual([]);
    for (const id of [inner, raised, outer]) {
      expect(resolveAtom(id).status).toBe(Status.READY);
    }
    await loadShapes(outer);
  });

  it("makes all the missing parts an Assembly reads at once", async () => {
    const assembly = await add("Assembly");
    for (let i = 1; i <= 4; i++) {
      const rectangle = await add("Rectangle", {
        params: { "x length": 10 * i, "y length": 10 },
      });
      const extrude = await add("Extrude", {
        params: { height: 5 },
        inputs: { geometry: rectangle },
      });
      const moved = await add("Move", {
        params: { yDist: 20 * i },
        inputs: { geometry: extrude },
      });
      await connect(moved, assembly, `Shape${i}`);
    }
    await settle();
    expect(await errors()).toEqual([]);

    await deleteProjectCache(project());
    calls.length = 0;
    // News from upstream, though the parts are the same
    resolveAtom(assembly).onUpstreamChange();
    await settle();

    expect(await errors()).toEqual([]);
    expect(resolveAtom(assembly).status).toBe(Status.READY);
    await loadShapes(assembly);
    // One try finds the parts gone and one makes the Assembly: not a try
    // for each part, each one finding the next part gone
    const tries = calls.filter((method) => method === "assembly").length;
    expect(tries, calls.join(", ")).toBeLessThanOrEqual(3);
  });

  it("keeps a Cut Layout's placements when its parts left the cache", async () => {
    const rectangle = await add("Rectangle", {
      params: { "x length": 100, "y length": 60 },
    });
    const panel = await add("Extrude", {
      params: { height: 18 },
      inputs: { geometry: rectangle },
    });
    const circle = await add("Circle", { params: { diameter: 40 } });
    const disc = await add("Extrude", {
      params: { height: 18 },
      inputs: { geometry: circle },
    });
    const parts = await add("Assembly");
    await connect(panel, parts, "Shape1");
    await connect(disc, parts, "Shape2");
    await runTool(
      "set_param",
      { atom: parts, param: "makeDisjoint", value: false },
      EDIT,
    );
    const layoutId = await add("CutLayout", { inputs: { geometry: parts } });
    await settle();
    const layout = resolveAtom(layoutId);
    layout.createDefaultPlacements();
    await settle();
    expect(layout.status).toBe(Status.READY);
    const placements = structuredClone(layout.getPlacements());
    expect(placements.flat()).toHaveLength(2);

    await deleteProjectCache(project());
    // News from upstream, though the parts are the same: the layout shows
    // its placements again, which loads the parts
    layout.onUpstreamChange();
    await settle();

    // A Cut Layout that can't show its placements drops them for defaults,
    // as if the parts had changed: here they only had to be made again
    expect(layout.getPlacements()).toEqual(placements);
    expect(layout.status).toBe(Status.READY);
    expect(await errors()).toEqual([]);
    await loadShapes(layoutId);
  });
});

describe("another tab's worker", () => {
  beforeAll(async () => {
    await worker.started;
  });

  it("doesn't evict a project open in this tab", async () => {
    const run = crypto.randomUUID();
    const here = new GeometryProvider(false);
    const there = new GeometryProvider(false);
    const open = { project: `open-${run}` };
    const shape = await here.drawRectangle(68.1, 50, open);

    // The other tab opens five projects, one after another, and evicts
    // projects beyond the four it last used
    const others = [0, 1, 2, 3, 4].map((i) => ({ project: `other-${i}-${run}` }));
    for (const other of others) {
      await there.drawRectangle(10, 10, other);
    }
    await there.evictions;

    expect(await shapeExists(open.project, shape)).toBe(true);
    // A project nobody uses any more still goes: the first one it opened
    expect(await shapeExists(others[0].project, "rectangle-10-10")).toBe(false);
    expect(await shapeExists(others[4].project, "rectangle-10-10")).toBe(true);
  });

  it("doesn't sweep shapes this tab uses from a project with the same id", async () => {
    const run = crypto.randomUUID();
    const here = new GeometryProvider(false);
    const there = new GeometryProvider(false);
    // Two projects with the same top-level id share a cache
    const shared = { project: `shared-${run}` };
    const mine = await here.drawRectangle(68.1, 50, shared);
    const theirs = await there.drawCircle(5, shared);

    // A save in the other tab sweeps what its own atoms don't use
    await there.sweepCache(new Set([theirs]), shared);

    expect(await shapeExists(shared.project, mine)).toBe(true);
    expect(await shapeExists(shared.project, theirs)).toBe(true);
  });

  it("still sweeps a project no other tab has open", async () => {
    const run = crypto.randomUUID();
    const here = new GeometryProvider(false);
    const alone = { project: `alone-${run}` };
    const used = await here.drawRectangle(20, 30, alone);
    const unused = await here.drawCircle(7, alone);

    await here.sweepCache(new Set([used]), alone);

    expect(await shapeExists(alone.project, used)).toBe(true);
    expect(await shapeExists(alone.project, unused)).toBe(false);
  });
});
