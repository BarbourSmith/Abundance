// Large assemblies are meshed on several mesh workers at once: the parts are
// dealt out, each worker meshes its share, and the shares are joined
// (src/js/parallelMesh.js). The joined result has to be what one worker gives
// for the whole assembly: same entries, same order, same camera zoom.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/parallel-mesh.test.js

import { describe, expect, it } from "vitest";
import * as replicad from "replicad";
import * as workerpool from "workerpool";
import MeshWorkerURL from "../src/worker/meshWorker.ts?url&worker";
import * as util from "../src/worker/util.ts";
import { putShape } from "../src/worker/indexeddbUtils.ts";
import { transformId, translation } from "../src/worker/lazyTransform.ts";
import {
  MIN_PARTS_TO_SPLIT,
  MeshWorkers,
  joinShares,
  splitForWorkers,
} from "../src/js/parallelMesh.js";

const leaf = (id, geometryType = "replicad.Shape3D") => ({
  geometry: id,
  geometryType,
  plane: util.XYPlane,
  color: "#aad7f2",
  tags: [],
  bom: [],
});
const assembly = (children) => ({ ...leaf("unused"), geometry: children });

/**
 * Display meshes without their face and edge ids. Those are OpenCascade's
 * hashes of the loaded shape, which differ every time a shape is loaded, so
 * no two workers agree on them.
 */
const comparable = (mesh) =>
  mesh.map((entry) => ({
    ...entry,
    ...(entry.faces
      ? {
          faces: {
            ...entry.faces,
            faceGroups: entry.faces.faceGroups.map((g) => ({
              ...g,
              faceId: 0,
            })),
          },
        }
      : {}),
    ...(entry.edges
      ? {
          edges: {
            ...entry.edges,
            edgeGroups: entry.edges.edgeGroups.map((g) => ({
              ...g,
              edgeId: 0,
            })),
          },
        }
      : {}),
  }));

const makePool = () =>
  workerpool.pool(MeshWorkerURL, {
    maxWorkers: 1,
    workerOpts: { type: "module" },
  });

describe("splitForWorkers", () => {
  const big = assembly(
    Array.from({ length: MIN_PARTS_TO_SPLIT + 20 }, (_, i) => leaf(`p${i}`)),
  );

  it("leaves small assemblies, single parts and other values alone", () => {
    expect(splitForWorkers(big, 1)).toBeNull();
    expect(splitForWorkers(leaf("one"), 4)).toBeNull();
    expect(splitForWorkers(5, 4)).toBeNull();
    expect(splitForWorkers(null, 4)).toBeNull();
    const small = assembly(big.geometry.slice(0, MIN_PARTS_TO_SPLIT - 1));
    expect(splitForWorkers(small, 4)).toBeNull();
  });

  it("gives every part to exactly one worker, numbered as the worker flattens them", () => {
    // Nested, with an empty shape the worker skips
    const nested = assembly([
      assembly(big.geometry.slice(0, 30)),
      leaf("emptyshape"),
      assembly([assembly(big.geometry.slice(30))]),
    ]);
    const shares = splitForWorkers(nested, 4);
    expect(shares.length).toBeGreaterThan(1);
    const seen = [];
    for (const share of shares) {
      expect(share.value.geometry).toHaveLength(share.indexes.length);
      share.indexes.forEach((index, i) => {
        expect(share.value.geometry[i].geometry).toBe(`p${index}`);
        seen.push(index);
      });
    }
    expect(seen.sort((a, b) => a - b)).toEqual(big.geometry.map((_, i) => i));
  });

  it("sends a part to the same worker whatever else is in the assembly", () => {
    const workerOf = (value) => {
      const byPart = new Map();
      for (const share of splitForWorkers(value, 4)) {
        for (const part of share.value.geometry) {
          byPart.set(part.geometry, share.worker);
        }
      }
      return byPart;
    };
    const before = workerOf(big);
    const after = workerOf(
      assembly([leaf("new part"), ...big.geometry.slice(5).reverse()]),
    );
    for (const [id, worker] of after) {
      if (before.has(id)) expect(worker).toBe(before.get(id));
    }
  });
});

describe("joinShares", () => {
  it("puts parts back in order, references last, under one zoom", () => {
    const shares = [{ indexes: [0, 3] }, { indexes: [1, 2] }];
    const entry = (name, extra = {}) => ({ name, cameraZoom: 99, ...extra });
    const results = [
      {
        mesh: [entry("p0"), entry("p3a"), entry("p3b")],
        share: {
          parts: [0, 1, 1],
          bounds: { min: [0, 0, 0], max: [10, 10, 10] },
          fallback: false,
        },
      },
      {
        mesh: [entry("p2"), entry("ref1", { reference: {} })],
        share: {
          parts: [1, 0],
          bounds: { min: [-10, 0, 0], max: [0, 30, 10] },
          fallback: false,
        },
      },
    ];
    const joined = joinShares("value", shares, results);
    expect(joined.id).toBe("value");
    expect(joined.mesh.map((m) => m.name)).toEqual([
      "p0",
      "p2",
      "p3a",
      "p3b",
      "ref1",
    ]);
    const zooms = new Set(joined.mesh.map((m) => m.cameraZoom));
    expect(zooms.size).toBe(1);
    // The 20 x 30 x 10 box around both shares
    const diagonal = Math.hypot(20, 30, 10);
    const example = Math.hypot(
      312.0005000624958,
      312.00074999364347,
      432.0009977339615,
    );
    expect([...zooms][0]).toBeCloseTo((0.5 * example * 0.9) / diagonal, 9);
  });

  it("is the 'No output' text if any share is", () => {
    const text = [{ name: "text" }];
    const joined = joinShares(
      "value",
      [{ indexes: [0] }, { indexes: [1] }],
      [
        { mesh: [{ name: "p0" }], share: { parts: [0], fallback: false } },
        { mesh: text, share: { parts: [], fallback: true } },
      ],
    );
    expect(joined).toEqual({ id: "value", mesh: text });
  });
});

describe("MeshWorkers", () => {
  it("meshes a large assembly on several workers exactly as one worker does", async () => {
    await util.init(false);
    const gp = util.geometryProvider;
    const context = { project: `parallel-mesh-${Date.now()}` };
    const box = await gp.addSingularToCache(
      replicad.makeBaseBox(40, 20, 10),
      context,
      "box",
      [],
    );
    const post = await gp.addSingularToCache(
      replicad.makeCylinder(4, 60),
      context,
      "post",
      [],
    );
    const sketch = await gp.addSingularToCache(
      replicad.drawRectangle(30, 15),
      context,
      "sketch",
      [],
    );
    const parts = [];
    for (let i = 0; i < 90; i++) {
      const base = i % 3 === 0 ? post : box;
      parts.push(leaf(transformId(base, translation(i * 50, (i % 7) * 30, i))));
    }
    const value = assembly([
      assembly(parts.slice(0, 40)),
      leaf("emptyshape"),
      leaf(sketch, "replicad.Drawing"),
      assembly(parts.slice(40)),
      leaf(box),
    ]);

    const primary = makePool();
    const extra = [];
    const workers = new MeshWorkers(
      primary,
      () => {
        extra.push(makePool());
        return extra.at(-1);
      },
      3,
    );
    const single = makePool();
    try {
      const expected = await single.exec("generateDisplayMesh", [
        value,
        context,
      ]);
      expect(expected.mesh).toHaveLength(92);

      const joined = await workers.exec("generateDisplayMesh", [
        value,
        context,
      ]);
      expect(extra.length).toBe(2); // really split three ways
      expect(joined.mesh).toHaveLength(92);
      const want = comparable(expected.mesh);
      comparable(joined.mesh).forEach((entry, i) => {
        expect(entry, `entry ${i}`).toEqual(want[i]);
      });

      // Anything else, and small assemblies, run on the primary worker alone
      const few = assembly(parts.slice(0, 5));
      const fewJoined = await workers.exec("generateDisplayMesh", [
        few,
        context,
      ]);
      const fewSingle = await single.exec("generateDisplayMesh", [
        few,
        context,
      ]);
      expect(comparable(fewJoined.mesh)).toEqual(comparable(fewSingle.mesh));
      expect(extra.length).toBe(2);

      // A part that can't be loaded: the whole assembly shows the text
      const broken = assembly([...parts, leaf("not stored")]);
      const brokenJoined = await workers.exec("generateDisplayMesh", [
        broken,
        context,
      ]);
      const brokenSingle = await single.exec("generateDisplayMesh", [
        broken,
        context,
      ]);
      expect(comparable(brokenJoined.mesh)).toEqual(
        comparable(brokenSingle.mesh),
      );
      expect(brokenJoined.mesh).toHaveLength(1);

      // Every worker forgets a project: a rebuilt shape is shown by all
      const bigger = replicad.makeBaseBox(400, 200, 100);
      await putShape(context.project, box, bigger.serialize());
      await workers.forgetProject(context.project);
      const rebuilt = await workers.exec("generateDisplayMesh", [
        value,
        context,
      ]);
      await single.exec("forgetProject", [context.project]);
      const rebuiltSingle = await single.exec("generateDisplayMesh", [
        value,
        context,
      ]);
      expect(comparable(rebuilt.mesh)).toEqual(comparable(rebuiltSingle.mesh));
      expect(comparable(rebuilt.mesh)).not.toEqual(want);
    } finally {
      await Promise.all(
        [primary, single, ...extra].map((pool) => pool.terminate()),
      );
    }
  }, 120000);
});
