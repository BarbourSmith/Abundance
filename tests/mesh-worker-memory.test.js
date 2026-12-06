// The mesh worker's OpenCascade memory grew to 1.2 GB or more when a large
// assembly was shown, and WebAssembly memory never shrinks. Three things made
// it so:
//
// - Deleting a shape from JS freed nothing: replicad-opencascadejs 1.0.0 was
//   built with empty destructors, so every shape the worker had ever loaded
//   stayed in memory. 1.2.1 frees them (see shape-release.test.js).
// - All of a request's shapes were loaded before any was meshed. They are now
//   loaded and meshed one stored shape at a time.
// - The mesher's working memory grows with the number of faces it is given at
//   once (see bounded-mesh.test.js).
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/mesh-worker-memory.test.js

import { describe, expect, it } from "vitest";
import * as replicad from "replicad";
import * as workerpool from "workerpool";
import MeshWorkerURL from "../src/worker/meshWorker.ts?url&worker";
import * as util from "../src/worker/util.ts";
import { putShape } from "../src/worker/indexeddbUtils.ts";
import { releaseShape } from "../src/worker/occtWorkarounds.ts";
import { transformId, translation } from "../src/worker/lazyTransform.ts";

const MB = 1024 * 1024;

const leaf = (id) => ({
  geometry: id,
  geometryType: "replicad.Shape3D",
  plane: util.XYPlane,
  color: "#aad7f2",
  tags: [],
  bom: [],
});

/** The stored text of a part made of many small blocks. */
function blocksText(count) {
  const blocks = [];
  for (let i = 0; i < count; i++) {
    blocks.push(
      replicad
        .makeBaseBox(8, 8, 8)
        .translate((i % 20) * 10, Math.floor(i / 20) * 10, 0),
    );
  }
  return replicad.makeCompound(blocks).serialize();
}

describe("releasing a shape", () => {
  it("gives its memory back", async () => {
    await util.init(false);
    const gp = util.geometryProvider;
    const context = { project: `release-${Date.now()}` };
    const text = blocksText(1000);
    expect(text.length).toBeGreaterThan(2 * MB);
    await putShape(context.project, "blocks", text);
    const moved = transformId("blocks", translation(0, 0, 50));

    const loadAndRelease = async () => {
      const loaded = await gp.getMany(["blocks", moved], context);
      expect(loaded.size).toBe(2);
      for (const { shape } of loaded.values()) releaseShape(shape);
    };
    // The first loads may grow the memory; after that it is reused
    for (let i = 0; i < 3; i++) await loadAndRelease();
    const before = util.wasmHeapBytes();
    for (let i = 0; i < 40; i++) await loadAndRelease();
    // Kept, the 40 loads took over 300 MB
    expect(util.wasmHeapBytes() - before).toBeLessThan(48 * MB);
  }, 120000);
});

describe("loading shapes one at a time", () => {
  it("hands over each stored shape with its copies, and null for a missing one", async () => {
    await util.init(false);
    const gp = util.geometryProvider;
    const context = { project: `load-each-${Date.now()}` };
    const a = await gp.addSingularToCache(
      replicad.makeBaseBox(4, 5, 6),
      context,
      "a",
      [],
    );
    const b = await gp.addSingularToCache(
      replicad.makeBaseBox(7, 8, 9),
      context,
      "b",
      [],
    );
    const movedA = transformId(a, translation(10, 0, 0));
    const groups = [];
    const ids = [movedA, b, "not-stored", a, gp.EMPTY_SHAPE_SENTINEL];
    for await (const group of gp.loadEach(ids, context)) {
      groups.push(
        [...group].map(([id, entry]) => [
          id,
          entry ? Math.round(replicad.measureVolume(entry.shape)) : null,
        ]),
      );
      for (const entry of group.values()) releaseShape(entry?.shape);
    }
    expect(groups).toEqual([
      [
        [movedA, 120],
        [a, 120],
      ],
      [[b, 504]],
      [["not-stored", null]],
    ]);
  });
});

describe("the mesh worker", () => {
  it("shows a large assembly, again and again, in the memory of a few parts", async () => {
    await util.init(false);
    const context = { project: `worker-memory-${Date.now()}` };
    // Sixteen parts of 400 blocks each. Every part is stored under its own
    // id, so each is read and parsed for itself.
    const text = blocksText(400);
    const ids = Array.from({ length: 16 }, (_, i) => `part-${i}`);
    for (const id of ids) await putShape(context.project, id, text);
    const assembly = { ...leaf(ids[0]), geometry: ids.map(leaf) };

    const pool = workerpool.pool(MeshWorkerURL, {
      maxWorkers: 1,
      workerOpts: { type: "module" },
    });
    try {
      const show = async () => {
        const { mesh } = await pool.exec("generateDisplayMesh", [
          assembly,
          context,
          { parts: true },
        ]);
        expect(mesh).toHaveLength(ids.length);
        for (const part of mesh) {
          // Each block is twelve triangles
          expect(part.faces.triangles.length).toBe(400 * 12 * 3);
        }
        // So the next request has to load every part again
        await pool.exec("forgetProject", [context.project]);
      };
      const start = await pool.exec("wasmHeapBytes", []);
      await show();
      const afterFirst = await pool.exec("wasmHeapBytes", []);
      // Meshing one of these parts whole takes about 1 GB
      expect(afterFirst - start).toBeLessThan(160 * MB);

      for (let i = 0; i < 3; i++) await show();
      const afterMore = await pool.exec("wasmHeapBytes", []);
      // With the parts kept after each request, it grew by about 140 MB
      expect(afterMore - afterFirst).toBeLessThan(96 * MB);
    } finally {
      await pool.terminate();
    }
  }, 240000);
});
