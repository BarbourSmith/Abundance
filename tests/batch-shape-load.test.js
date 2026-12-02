// Showing an assembly loads every part's shape. The mesh worker used to read
// them from IndexedDB one at a time, opening the database for each, and read
// and parsed a stored shape again for every moved copy of it. It now loads a
// request's shapes in one read (GeometryProvider.getMany), and its shape cache
// is bounded by size, not by a count that large assemblies overflowed.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/batch-shape-load.test.js

import { describe, expect, it } from "vitest";
import * as replicad from "replicad";
import * as workerpool from "workerpool";
import MeshWorkerURL from "../src/worker/meshWorker.ts?url&worker";
import * as util from "../src/worker/util.ts";
import { getShapes, putShape } from "../src/worker/indexeddbUtils.ts";
import {
  rotationXYZ,
  transformId,
  translation,
} from "../src/worker/lazyTransform.ts";

const leaf = (id) => ({
  geometry: id,
  geometryType: "replicad.Shape3D",
  plane: util.XYPlane,
  color: "#aad7f2",
  tags: [],
  bom: [],
});

/** Sorted vertex positions, rounded so float noise doesn't matter. */
function vertices(shape) {
  const points = [];
  for (const v of replicad.iterTopo(shape.wrapped, "vertex")) {
    points.push(
      new replicad.Vertex(v)
        .asTuple()
        .map((c) => Math.round(c * 1e6) / 1e6 || 0),
    );
  }
  return points.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

/** A shape with no symmetry, so any wrong placement changes its vertices. */
function lopsided() {
  return replicad
    .makeBaseBox(40, 20, 10)
    .translate(5, 3, 1)
    .fuse(replicad.makeBaseBox(6, 6, 30).translate(20, 9, 0));
}

describe("getShapes", () => {
  it("reads the stored keys and leaves out the missing ones", async () => {
    await util.init(false);
    const project = `batch-read-${Date.now()}`;
    await putShape(project, "a", "shape a");
    await putShape(project, "b", "shape b");
    const found = await getShapes(project, ["a", "missing", "b"]);
    expect([...found.keys()].sort()).toEqual(["a", "b"]);
    expect(found.get("b").serialized).toBe("shape b");
    expect((await getShapes(project, [])).size).toBe(0);
  });
});

describe("GeometryProvider.getMany", () => {
  it("loads what get() loads, sharing one stored shape between its copies", async () => {
    await util.init(false);
    const gp = util.geometryProvider;
    const context = { project: `batch-load-${Date.now()}` };
    const base = await gp.addSingularToCache(lopsided(), context, "base", []);
    const other = await gp.addSingularToCache(
      replicad.makeBaseBox(5, 6, 7),
      context,
      "other",
      [],
    );
    const moved = transformId(base, translation(100, -20, 3));
    const turned = transformId(moved, rotationXYZ(30, 0, 90));
    const ids = [
      moved,
      turned,
      other,
      "not-stored",
      transformId("not-stored", translation(1, 0, 0)),
      gp.EMPTY_SHAPE_SENTINEL,
      moved, // asked for twice
    ];

    const loaded = await gp.getMany(ids, context);

    expect([...loaded.keys()].sort()).toEqual([moved, turned, other].sort());
    for (const id of [moved, turned, other]) {
      const single = await gp.get(id, context);
      expect(vertices(loaded.get(id).shape)).toEqual(vertices(single));
      expect(loaded.get(id).bytes).toBeGreaterThan(0);
    }
    // The base itself wasn't asked for and has been released. Its copies
    // don't depend on it, or on each other.
    loaded.get(moved).shape.delete();
    expect(replicad.measureVolume(loaded.get(turned).shape)).toBeCloseTo(
      replicad.measureVolume(lopsided()),
      3,
    );
  });

  it("returns the stored shape itself when it is asked for with its copies", async () => {
    await util.init(false);
    const gp = util.geometryProvider;
    const context = { project: `batch-load-base-${Date.now()}` };
    const base = await gp.addSingularToCache(lopsided(), context, "base", []);
    const moved = transformId(base, translation(0, 0, 50));
    const loaded = await gp.getMany([moved, base], context);
    expect(vertices(loaded.get(base).shape)).toEqual(vertices(lopsided()));
    expect(vertices(loaded.get(moved).shape)).toEqual(
      vertices(lopsided().translate(0, 0, 50)),
    );
  });
});

describe("the mesh worker", () => {
  it("shows an assembly of a part and its moved copies, each in place", async () => {
    await util.init(false);
    const gp = util.geometryProvider;
    const context = { project: `batch-mesh-${Date.now()}` };
    const base = await gp.addSingularToCache(lopsided(), context, "base", []);
    const offsets = [0, 100, 250];
    const assembly = {
      ...leaf(base),
      geometry: offsets.map((x) =>
        leaf(x === 0 ? base : transformId(base, translation(x, 0, 0))),
      ),
    };
    const pool = workerpool.pool(MeshWorkerURL, {
      maxWorkers: 1,
      workerOpts: { type: "module" },
    });
    try {
      const minX = (mesh) => {
        let min = Infinity;
        const v = mesh.faces.vertices;
        for (let i = 0; i < v.length; i += 3) min = Math.min(min, v[i]);
        return min;
      };
      // Twice: the second request is served from the worker's shape cache.
      for (let pass = 0; pass < 2; pass++) {
        const { mesh } = await pool.exec("generateDisplayMesh", [
          assembly,
          context,
        ]);
        expect(mesh).toHaveLength(3);
        const first = minX(mesh[0]);
        mesh.forEach((m, i) => {
          expect(m.faces.triangles.length).toBe(mesh[0].faces.triangles.length);
          expect(minX(m) - first).toBeCloseTo(offsets[i], 3);
        });
      }
      // A part that isn't stored still fails the way it did.
      const broken = { ...assembly, geometry: [leaf(base), leaf("gone")] };
      const { mesh } = await pool.exec("generateDisplayMesh", [
        broken,
        context,
      ]);
      expect(mesh).toHaveLength(1); // the "No output to display" text
    } finally {
      await pool.terminate();
    }
  }, 60000);
});
