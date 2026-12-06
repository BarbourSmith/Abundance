// The CAD worker's OpenCascade memory reached 2.5 GB on a first load of a
// large assembly, and WebAssembly memory never shrinks. About 1.1 GB of that
// was shapes nothing referred to any more:
//
// - replicad-opencascadejs 1.0.0 registered an empty destructor for about
//   2,100 classes, among them every shape, builder and explorer, so delete()
//   freed nothing. 1.2.1 has real destructors.
// - A handle that is dropped without delete() is never freed by the
//   bindings, and it keeps its shape's geometry alive. replicad drops one in
//   every cast() (so for the result of every extrude, fillet and boolean)
//   and one for each face or edge it visits. installOcctWorkarounds has the
//   garbage collector destroy those, and the geometry provider deletes what
//   it loads and builds as soon as it is stored.
//
// A shape's memory is watched here through the reference count of the
// surface under its first face. OpenCascade counts a reference for each face
// that uses the surface and one for each handle this test holds, so when
// only the test's handles are left, the faces have been destroyed.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/shape-release.test.js

import { beforeAll, describe, expect, it } from "vitest";
import * as replicad from "replicad";
import * as util from "../src/worker/util.ts";
import {
  resetExplorer,
  runBooleanMany,
} from "../src/worker/occtWorkarounds.ts";
import { extrude, move } from "../src/worker/actions.ts";
import { circle, rectangle } from "../src/worker/shapes.ts";
import { assembly, difference } from "../src/worker/interaction.ts";

const MB = 1024 * 1024;
let oc;
let gp;

beforeAll(async () => {
  await util.init(false);
  oc = replicad.getOC();
  gp = util.geometryProvider;
});

/** The surface handles being watched (two shapes can share a surface). */
const watched = [];

/**
 * Watches the surface under the first face of a shape, without leaving any
 * shape handle behind.
 */
function watchSurface(shape) {
  const { TopAbs_FACE, TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;
  const explorer = new oc.TopExp_Explorer(shape, TopAbs_FACE, TopAbs_SHAPE);
  const current = explorer.Current();
  const face = oc.TopoDS.Face(current);
  // With a location, the surface the face itself holds (without one, a moved
  // face gives a moved copy of its surface)
  const location = new oc.TopLoc_Location();
  const surface = oc.BRep_Tool.Surface(face, location);
  location.delete();
  face.delete();
  current.delete();
  explorer.delete();
  watched.push(surface);
  return {
    /** True while a face on the surface is alive. */
    alive: () =>
      surface.GetRefCount() >
      watched.filter((other) => other.isAliasOf(surface)).length,
    done: () => {
      watched.splice(watched.indexOf(surface), 1);
      surface.delete();
    },
  };
}

/** The stored text of a 10 x 20 x 30 box, moved by `x`. */
const boxText = (x = 0) => {
  const box = replicad.makeBaseBox(10, 20, 30).translate(x, 0, 0);
  try {
    return box.serialize();
  } finally {
    box.delete();
  }
};

/** A shape handle read from text, for the caller to delete. */
const read = (text) => oc.BRepToolsWrapper.Read(text);

/** A replicad solid read from text, with no handle to it but its own. */
function solid(text) {
  const handle = read(text);
  try {
    return new replicad.Solid(oc.TopoDS.Solid(handle));
  } finally {
    handle.delete();
  }
}

/**
 * Makes the garbage collector run until `done` is true (or 10 s pass), and
 * gives finalizers a turn of the event loop to run in.
 */
async function collectUntil(done) {
  const deadline = performance.now() + 10000;
  while (!done() && performance.now() < deadline) {
    if (typeof globalThis.gc === "function") {
      globalThis.gc();
    } else {
      // Enough short-lived memory for the browser to start a full collection
      const junk = [];
      for (let i = 0; i < 48; i++) junk.push(new ArrayBuffer(MB));
      for (let i = 0; i < 100000; i++) junk.push({ i });
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return done();
}

/**
 * Bytes of OpenCascade's memory in use: its size, less what C++ can still
 * allocate without growing it. Found by allocating until it is full, with
 * growth blocked.
 */
function memoryInUse() {
  const memory = oc.wasmMemory;
  const blocks = [];
  let free = 0;
  memory.grow = () => {
    throw new Error("no growth while measuring");
  };
  try {
    for (let size = MB; size >= 16; size /= 2) {
      for (;;) {
        // The allocator's own malloc: it returns 0 when there is no room
        const block = oc.___libc_malloc(size);
        if (!block) break;
        blocks.push(block);
        free += size;
      }
    }
  } finally {
    blocks.forEach((block) => oc.___libc_free(block));
    delete memory.grow;
  }
  return memory.buffer.byteLength - free;
}

const leaf = (id) => ({
  geometry: id,
  geometryType: "replicad.Shape3D",
  plane: util.XYPlane,
  color: "#aad7f2",
  tags: [],
  bom: [],
});

/** A stored plate with a grid of holes: about 130 KB of text. */
async function storedPlate(context) {
  let plate = replicad.drawRectangle(400, 300).sketchOnPlane().extrude(18);
  for (let i = 0; i < 60; i++) {
    const hole = replicad
      .drawCircle(6)
      .sketchOnPlane()
      .extrude(18)
      .translate(-180 + (i % 10) * 40, -120 + Math.floor(i / 10) * 48, 0);
    const cut = plate.cut(hole);
    plate.delete();
    hole.delete();
    plate = cut;
  }
  const id = await gp.addSingularToCache(plate, context, "plate", []);
  plate.delete();
  return leaf(id);
}

describe("deleting a shape", () => {
  it("frees its geometry", () => {
    const handle = read(boxText());
    const watch = watchSurface(handle);
    expect(watch.alive()).toBe(true);
    handle.delete();
    expect(watch.alive()).toBe(false);
    watch.done();
  });

  it("frees it once every handle to it is deleted", () => {
    const shape = solid(boxText());
    const copy = shape.clone();
    const watch = watchSurface(shape.wrapped);
    shape.delete();
    expect(watch.alive()).toBe(true);
    copy.delete();
    expect(watch.alive()).toBe(false);
    watch.done();
  });

  it("frees what a builder and an explorer kept of it", () => {
    const { TopAbs_FACE, TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;
    const handle = read(boxText());
    const watch = watchSurface(handle);
    const identity = new oc.gp_Trsf();
    const builder = new oc.BRepBuilderAPI_Transform(
      handle,
      identity,
      false,
      false,
    );
    const explorer = new oc.TopExp_Explorer(handle, TopAbs_FACE, TopAbs_SHAPE);
    handle.delete();
    expect(watch.alive()).toBe(true);
    builder.delete();
    expect(watch.alive()).toBe(true);
    explorer.delete();
    expect(watch.alive()).toBe(false);
    identity.delete();
    watch.done();
  });

  it("is not held up by an explorer that was reset", () => {
    const { TopAbs_FACE, TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;
    const handle = read(boxText());
    const watch = watchSurface(handle);
    const explorer = new oc.TopExp_Explorer(handle, TopAbs_FACE, TopAbs_SHAPE);
    handle.delete();
    // Clear() ends the exploration but keeps the shape it was started on
    explorer.Clear();
    expect(watch.alive()).toBe(true);
    resetExplorer(explorer);
    expect(watch.alive()).toBe(false);
    explorer.delete();
    watch.done();
  });
});

describe("a shape handle that is dropped without delete()", () => {
  it("is destroyed by the garbage collector when replicad's cast() drops it", async () => {
    const watch = (() => {
      // cast() wraps a copy of the handle and forgets the one it is given
      const shape = replicad.cast(read(boxText()));
      const watching = watchSurface(shape.wrapped);
      shape.delete();
      return watching;
    })();
    expect(watch.alive()).toBe(true);
    expect(await collectUntil(() => !watch.alive())).toBe(true);
    watch.done();
  });

  it("is destroyed when replicad has visited the shape's faces and edges", async () => {
    const watch = (() => {
      const shape = solid(boxText());
      const watching = watchSurface(shape.wrapped);
      // Each face and edge handed out is a wrapper of its own to delete; the
      // handles made on the way to them are dropped inside replicad
      for (const face of shape.faces) face.delete();
      for (const edge of shape.edges) edge.delete();
      shape.delete();
      return watching;
    })();
    expect(watch.alive()).toBe(true);
    expect(await collectUntil(() => !watch.alive())).toBe(true);
    watch.done();
  });

  it("is destroyed after replicad's own operations", async () => {
    const watches = (() => {
      const box = replicad.drawRectangle(30, 20).sketchOnPlane().extrude(10);
      const rounded = box.fillet(2);
      const moved = rounded.clone().translate(5, 0, 0);
      const watching = [box, rounded, moved].map((shape) =>
        watchSurface(shape.wrapped),
      );
      box.delete();
      rounded.delete();
      moved.delete();
      return watching;
    })();
    expect(
      await collectUntil(() => watches.every((watch) => !watch.alive())),
    ).toBe(true);
    watches.forEach((watch) => watch.done());
  });
});

describe("booleans", () => {
  it("keep nothing of their inputs or their results", () => {
    // Three boxes 10 wide: b and c overlap a from either side
    const a = solid(boxText());
    const b = solid(boxText(6));
    const c = solid(boxText(-6));
    const results = [
      a.cut(b),
      a.fuse(b),
      a.intersect(b),
      runBooleanMany("cut", a, [b, c]),
      runBooleanMany("fuse", a, [b, c]),
    ];
    const shapes = [a, b, c, ...results];
    const watches = shapes.map((shape) => watchSurface(shape.wrapped));
    shapes.forEach((shape) => shape.delete());
    for (const watch of watches) expect(watch.alive()).toBe(false);
    watches.forEach((watch) => watch.done());
  });
});

describe("the geometry provider", () => {
  it("hands out shapes the caller may delete, in a batch too", async () => {
    const context = { project: `release-own-${Date.now()}` };
    const box = replicad.makeBaseBox(4, 5, 6);
    const id = await gp.addSingularToCache(box, context, "box", []);
    box.delete();
    const batch = await gp.startBatchOperation(context, "own-shapes");
    try {
      for (let i = 0; i < 3; i++) {
        const shape = await gp.get(id, batch);
        expect(replicad.measureVolume(shape)).toBeCloseTo(120, 6);
        shape.delete();
      }
      const moved = await gp.get(await gp.move(id, 1, 2, 3, batch), batch);
      expect(replicad.measureVolume(moved)).toBeCloseTo(120, 6);
      moved.delete();
      const again = await gp.get(id, batch);
      expect(replicad.measureVolume(again)).toBeCloseTo(120, 6);
      again.delete();
    } finally {
      gp.cleanupBatchWithoutCaching(batch);
    }
  });

  it("frees a loaded shape when it is deleted, moved or not", async () => {
    const context = { project: `release-load-${Date.now()}` };
    const box = replicad.makeBaseBox(4, 5, 6);
    const id = await gp.addSingularToCache(box, context, "box", []);
    box.delete();
    for (const shapeId of [id, await gp.move(id, 10, 0, 0, context)]) {
      const shape = await gp.get(shapeId, context);
      const watch = watchSurface(shape.wrapped);
      expect(watch.alive()).toBe(true);
      shape.delete();
      expect(watch.alive()).toBe(false);
      watch.done();
    }
  });

  it("frees the shapes a batch loaded when the batch ends", async () => {
    const context = { project: `release-batch-${Date.now()}` };
    const box = replicad.makeBaseBox(4, 5, 6);
    const id = await gp.addSingularToCache(box, context, "box", []);
    box.delete();
    const batch = await gp.startBatchOperation(context, "batch-shapes");
    const shape = await gp.get(id, batch);
    const watch = watchSurface(shape.wrapped);
    shape.delete();
    // The batch keeps its own copy until it ends
    expect(watch.alive()).toBe(true);
    gp.cleanupBatchWithoutCaching(batch);
    expect(watch.alive()).toBe(false);
    watch.done();
  });

  it("keeps nothing of a large part after cutting it", async () => {
    const context = { project: `release-cuts-${Date.now()}` };
    const plate = await storedPlate(context);
    const cutOnce = async (i) => {
      const peg = await move(
        await extrude(await circle(9 + i * 0.01, context), 30, context),
        100,
        50,
        -5,
        context,
      );
      const cut = await difference(plate, peg, context);
      expect(cut.geometry).not.toBe(plate.geometry);
    };
    for (let i = 0; i < 5; i++) await cutOnce(i);
    const before = memoryInUse();
    for (let i = 5; i < 45; i++) await cutOnce(i);
    // Each cut loads the plate, about 0.35 MB in memory, and makes another.
    // Kept, as they were, these 40 held on to 15 MB.
    expect(memoryInUse() - before).toBeLessThan(3 * MB);
  }, 120000);

  it("keeps nothing of the parts of an assembly", async () => {
    const context = { project: `release-assemblies-${Date.now()}` };
    const plate = await storedPlate(context);
    const box = async (i, width) =>
      extrude(await rectangle(width + i * 0.01, 25, context), 10, context);
    const assembleOnce = async (i) => {
      const parts = [
        await move(await box(i, 100), 50, 20, 5, context),
        await move(await box(i, 101), -80, 20, 5, context),
        await move(await box(i, 102), 0, -90, 5, context),
        plate,
      ];
      const result = await assembly(parts, context);
      expect(util.flattenAssembly(result).length).toBeGreaterThanOrEqual(4);
    };
    for (let i = 0; i < 5; i++) await assembleOnce(i);
    const before = memoryInUse();
    for (let i = 5; i < 65; i++) await assembleOnce(i);
    // The plate is cut by all three boxes at once. Kept, as the results and
    // the boxes were, these 60 assemblies held on to 28 MB.
    expect(memoryInUse() - before).toBeLessThan(3 * MB);
  }, 120000);
});
