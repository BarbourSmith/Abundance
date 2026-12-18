// Display meshes are cached one per part (src/js/partMeshCache.js). A request
// for an assembly is put together from the cache and the mesh worker is asked
// only for the parts that are missing. The result has to be what the worker
// gives for the whole assembly.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/part-mesh-cache.test.js

import { describe, expect, it } from "vitest";
import * as replicad from "replicad";
import * as workerpool from "workerpool";
import { BufferGeometry } from "three";
import MeshWorkerURL from "../src/worker/meshWorker.ts?url&worker";
import * as util from "../src/worker/util.ts";
import { putShape } from "../src/worker/indexeddbUtils.ts";
import { transformId, translation } from "../src/worker/lazyTransform.ts";
import {
  PartMeshCache,
  PartMeshes,
  partKey,
  partsOf,
} from "../src/js/partMeshCache.js";
import { DisplayScheduler, meshKey } from "../src/js/displayScheduler.js";
import { syncFaces } from "../src/js/displayMeshGeometry.js";

const leaf = (id, extra = {}) => ({
  geometry: id,
  geometryType: "replicad.Shape3D",
  plane: util.XYPlane,
  color: "#aad7f2",
  tags: [],
  bom: [],
  ...extra,
});
const assembly = (children) => ({ ...leaf("unused"), geometry: children });
const context = { project: "part-cache-unit" };

/**
 * A stand-in for the mesh worker: one entry per part, a unit box at x = the
 * number in the part's id. Records what it was asked for.
 */
function fakeWorker() {
  const calls = [];
  const exec = async (method, [value, , options]) => {
    const parts = partsOf(value);
    calls.push({ method, ids: parts.map((p) => p.geometry), options });
    if (parts.length === 0) return { id: value, mesh: [{ text: true }] };
    if (parts.some((p) => p.geometry === "missing")) {
      return {
        id: value,
        mesh: [{ text: true }],
        parts: [],
        boxes: [],
        fallback: true,
      };
    }
    const mesh = [];
    const owners = [];
    const boxes = [];
    parts.forEach((part, i) => {
      if (part.geometry === "unmeshable") return;
      const x = Number(part.geometry.replace(/\D/g, "")) || 0;
      mesh.push({
        cameraZoom: 7,
        color: part.color,
        faces: {
          vertices: new Float32Array([x, 0, 0, x + 1, 1, 1]),
          normals: new Float32Array(6),
          triangles: new Uint32Array([0, 1, 0]),
          faceGroups: [{ start: 0, count: 3, faceId: 1 }],
        },
      });
      owners.push(i);
      boxes.push({ min: [x, 0, 0], max: [x + 1, 1, 1] });
    });
    return { id: value, mesh, parts: owners, boxes, fallback: false };
  };
  return { calls, exec };
}

describe("partKey", () => {
  it("ignores colour, and the plane of a solid but not of a sketch", () => {
    const tilted = { ...util.XYPlane, origin: [0, 0, 5] };
    expect(partKey(leaf("a", { color: "#000000" }), context)).toBe(
      partKey(leaf("a"), context),
    );
    expect(partKey(leaf("a", { plane: tilted }), context)).toBe(
      partKey(leaf("a"), context),
    );
    const sketch = (plane) =>
      leaf("s", { geometryType: "replicad.Drawing", plane });
    expect(partKey(sketch(tilted), context)).not.toBe(
      partKey(sketch(util.XYPlane), context),
    );
    expect(partKey(leaf("a"), { project: "other" })).not.toBe(
      partKey(leaf("a"), context),
    );
  });
});

describe("PartMeshes", () => {
  it("asks the worker only for parts it doesn't hold", async () => {
    const worker = fakeWorker();
    const meshes = new PartMeshes(worker.exec);
    const first = assembly([leaf("p1"), assembly([leaf("p2"), leaf("p1")])]);
    expect(meshes.now("generateDisplayMesh", [first, context])).toBeUndefined();

    const shown = await meshes.exec("generateDisplayMesh", [first, context]);
    expect(worker.calls).toHaveLength(1);
    expect(worker.calls[0].ids).toEqual(["p1", "p2"]); // p1 once
    expect(worker.calls[0].options).toEqual({ parts: true });
    expect(shown.id).toBe(first);
    expect(shown.mesh.map((m) => m.faces.vertices[0])).toEqual([1, 2, 1]);

    // One part changed, one recoloured: only the new one is meshed
    const second = assembly([
      leaf("p1", { color: "#ff0000" }),
      leaf("p9"),
      leaf("emptyshape"),
    ]);
    const reshown = await meshes.exec("generateDisplayMesh", [second, context]);
    expect(worker.calls).toHaveLength(2);
    expect(worker.calls[1].ids).toEqual(["p9"]);
    expect(reshown.mesh.map((m) => m.color)).toEqual(["#ff0000", "#aad7f2"]);
    // Framed by this assembly's parts (x 1..10), not by the worker's share
    const zooms = new Set(reshown.mesh.map((m) => m.cameraZoom));
    expect(zooms.size).toBe(1);
    const example = Math.hypot(
      312.0005000624958,
      312.00074999364347,
      432.0009977339615,
    );
    expect([...zooms][0]).toBeCloseTo(
      (0.5 * example * 0.9) / Math.hypot(9, 1, 1),
      9,
    );

    // Everything held: answered at once, with no call to the worker
    const again = meshes.now("generateDisplayMesh", [first, context]);
    expect(again.mesh).toHaveLength(3);
    await meshes.exec("generateDisplayMesh", [first, context]);
    expect(worker.calls).toHaveLength(2);
    // The same mesh data is shared, not copied
    expect(again.mesh[0].faces).toBe(again.mesh[2].faces);
  });

  it("gives a held shape the material of the part it shows", async () => {
    const worker = fakeWorker();
    const meshes = new PartMeshes(worker.exec);
    await meshes.exec("generateDisplayMesh", [assembly([leaf("p1")]), context]);
    const metal = assembly([
      leaf("p1", { metadata: { material: "metal" } }),
      leaf("p1", { tags: ["keepout"] }),
      leaf("p1"),
    ]);
    const shown = await meshes.exec("generateDisplayMesh", [metal, context]);
    expect(worker.calls).toHaveLength(1);
    expect(shown.mesh.map((m) => m.material)).toEqual([
      "metal",
      "keepout",
      "default",
    ]);
  });

  it("passes everything else straight to the worker", async () => {
    const worker = fakeWorker();
    const meshes = new PartMeshes(worker.exec);
    await meshes.exec("generatePerFaceMeshes", [leaf("p1"), context]);
    await meshes.exec("generateDisplayMesh", [5, context]);
    await meshes.exec("generateDisplayMesh", [{ geometry: [] }, context]);
    expect(worker.calls.map((c) => c.options)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(meshes.cache.size).toBe(0);
  });

  it("shows the 'No output' text for a part that can't be loaded, and keeps nothing", async () => {
    const worker = fakeWorker();
    const meshes = new PartMeshes(worker.exec);
    const broken = assembly([leaf("p1"), leaf("missing")]);
    const shown = await meshes.exec("generateDisplayMesh", [broken, context]);
    expect(shown).toEqual({ id: broken, mesh: [{ text: true }] });
    expect(meshes.cache.size).toBe(0);

    // Parts that load but can't be meshed: the text again, once known
    const nothing = assembly([leaf("unmeshable")]);
    const text = await meshes.exec("generateDisplayMesh", [nothing, context]);
    expect(text.mesh).toEqual([{ text: true }]);
    expect(
      meshes.now("generateDisplayMesh", [nothing, context]),
    ).toBeUndefined();
  });

  it("forgets a project's parts, and evicts the oldest past its size", async () => {
    const worker = fakeWorker();
    const meshes = new PartMeshes(worker.exec, new PartMeshCache());
    const other = { project: "part-cache-other" };
    await meshes.exec("generateDisplayMesh", [leaf("p1"), context]);
    await meshes.exec("generateDisplayMesh", [leaf("p1"), other]);
    expect(meshes.cache.size).toBe(2);
    meshes.cache.forgetProject(context.project);
    expect(meshes.cache.size).toBe(1);
    expect(
      meshes.now("generateDisplayMesh", [leaf("p1"), other]),
    ).toBeDefined();
    expect(
      meshes.now("generateDisplayMesh", [leaf("p1"), context]),
    ).toBeUndefined();

    const small = new PartMeshes(
      worker.exec,
      new PartMeshCache({ maxBytes: 700 }),
    );
    const many = assembly([leaf("p1"), leaf("p2"), leaf("p3"), leaf("p4")]);
    // Larger than the cache, but the request still gets all its parts
    const shown = await small.exec("generateDisplayMesh", [many, context]);
    expect(shown.mesh).toHaveLength(4);
    expect(small.cache.size).toBeLessThan(4);
    expect(small.cache.bytes).toBeLessThanOrEqual(700);
  });
});

describe("DisplayScheduler with a part cache", () => {
  it("answers a held request at once, even while the worker is busy", async () => {
    const worker = fakeWorker();
    const meshes = new PartMeshes(worker.exec);
    await meshes.exec("generateDisplayMesh", [leaf("p1"), context]);

    let release;
    const busy = new Promise((resolve) => (release = resolve));
    const scheduler = new DisplayScheduler(
      async (method, args) => {
        if (args[0].geometry === "slow") await busy;
        return meshes.exec(method, args);
      },
      { now: (method, args) => meshes.now(method, args) },
    );
    const got = [];
    scheduler.request("background", {
      args: [leaf("slow"), context],
      key: meshKey(leaf("slow"), context),
      onResult: () => got.push("slow"),
    });
    scheduler.request("foreground", {
      args: [leaf("p1"), context],
      key: meshKey(leaf("p1"), context),
      onResult: (r) => got.push(`p1:${r.mesh.length}`),
    });
    expect(got).toEqual(["p1:1"]); // synchronously
    // Display meshes aren't also kept whole by the scheduler
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(got).toEqual(["p1:1", "slow"]);
    expect(scheduler.cache.size).toBe(0);
  });
});

describe("with the real mesh worker", () => {
  /** A display mesh with plain arrays and without per-load ids or zoom. */
  const comparable = (mesh) =>
    mesh.map((entry) => ({
      color: entry.color,
      faces: entry.faces && {
        vertices: Array.from(entry.faces.vertices),
        normals: Array.from(entry.faces.normals),
        triangles: Array.from(entry.faces.triangles),
        groups: entry.faces.faceGroups.map((g) => [g.start, g.count]),
      },
      edges: entry.edges && {
        lines: Array.from(entry.edges.lines),
        groups: entry.edges.edgeGroups.map((g) => [g.start, g.count]),
      },
    }));

  it("puts an assembly together exactly as the worker meshes it whole", async () => {
    await util.init(false);
    const gp = util.geometryProvider;
    const ctx = { project: `part-cache-${Date.now()}` };
    const store = (shape, name) => gp.addSingularToCache(shape, ctx, name, []);
    const box = await store(replicad.makeBaseBox(40, 20, 10), "box");
    const post = await store(replicad.makeCylinder(4, 60), "post");
    const sketch = await store(replicad.drawRectangle(30, 15), "sketch");
    const value = assembly([
      leaf(box),
      assembly([
        leaf(transformId(box, translation(100, 0, 0)), { color: "#112233" }),
        leaf(post),
        leaf("emptyshape"),
      ]),
      leaf(sketch, { geometryType: "replicad.Drawing" }),
      leaf(box, { color: "#445566" }),
    ]);

    const pool = workerpool.pool(MeshWorkerURL, {
      maxWorkers: 1,
      workerOpts: { type: "module" },
    });
    let asked = [];
    const meshes = new PartMeshes((method, args) => {
      asked.push(partsOf(args[0]).length);
      return pool.exec(method, args);
    });
    try {
      const whole = await pool.exec("generateDisplayMesh", [value, ctx]);
      const built = await meshes.exec("generateDisplayMesh", [value, ctx]);
      expect(asked).toEqual([4]); // the box is meshed once for its two uses
      expect(built.mesh).toHaveLength(whole.mesh.length);
      expect(comparable(built.mesh)).toEqual(comparable(whole.mesh));
      for (const entry of built.mesh) {
        expect(entry.cameraZoom).toBeCloseTo(whole.mesh[0].cameraZoom, 9);
        expect(entry.faces.vertices).toBeInstanceOf(Float32Array);
        expect(entry.faces.triangles).toBeInstanceOf(Uint32Array);
        expect(entry.edges.lines).toBeInstanceOf(Float32Array);
      }

      // three.js geometry from typed arrays
      const geometry = new BufferGeometry();
      syncFaces(geometry, built.mesh[0].faces);
      expect(geometry.index.count).toBe(built.mesh[0].faces.triangles.length);
      expect(geometry.attributes.position.count).toBe(
        built.mesh[0].faces.vertices.length / 3,
      );
      expect(geometry.groups.length).toBe(
        built.mesh[0].faces.faceGroups.length,
      );
      // The geometry has its own copy: changing it leaves the cache alone
      geometry.translate(1000, 0, 0);
      expect(built.mesh[0].faces.vertices[0]).toBeLessThan(500);

      // Shown again: nothing asked of the worker
      asked = [];
      await meshes.exec("generateDisplayMesh", [value, ctx]);
      expect(asked).toEqual([]);

      // One part added: only it is meshed, and the result still matches
      const more = assembly([
        value,
        leaf(transformId(post, translation(0, 200, 0))),
      ]);
      const builtMore = await meshes.exec("generateDisplayMesh", [more, ctx]);
      expect(asked).toEqual([1]);
      const wholeMore = await pool.exec("generateDisplayMesh", [more, ctx]);
      expect(comparable(builtMore.mesh)).toEqual(comparable(wholeMore.mesh));
      expect(builtMore.mesh[0].cameraZoom).toBeCloseTo(
        wholeMore.mesh[0].cameraZoom,
        9,
      );

      // A part that isn't stored: the text, as before
      const broken = assembly([leaf(box), leaf("not stored")]);
      const text = await meshes.exec("generateDisplayMesh", [broken, ctx]);
      const wholeText = await pool.exec("generateDisplayMesh", [broken, ctx]);
      expect(comparable(text.mesh)).toEqual(comparable(wholeText.mesh));

      // Recompute: the worker and the cache forget, and the new shape shows
      await putShape(
        ctx.project,
        box,
        replicad.makeBaseBox(400, 200, 100).serialize(),
      );
      await pool.exec("forgetProject", [ctx.project]);
      meshes.cache.forgetProject(ctx.project);
      const rebuilt = await meshes.exec("generateDisplayMesh", [value, ctx]);
      const wholeRebuilt = await pool.exec("generateDisplayMesh", [value, ctx]);
      expect(comparable(rebuilt.mesh)).toEqual(comparable(wholeRebuilt.mesh));
      expect(comparable(rebuilt.mesh)).not.toEqual(comparable(whole.mesh));
    } finally {
      await pool.terminate();
    }
  }, 120000);
});
