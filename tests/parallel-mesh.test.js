// Parts are meshed on several mesh workers at once: the part mesh cache asks
// for the parts it is missing, they are dealt out, each worker meshes its
// share, and the shares are joined (src/js/parallelMesh.js). What is shown
// has to be what one worker gives: same entries, same order, same zoom.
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
import { PartMeshes } from "../src/js/partMeshCache.js";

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
  it("numbers each entry by its part in the whole request, with its box", () => {
    const shares = [{ indexes: [0, 3] }, { indexes: [1, 2] }];
    const results = [
      {
        mesh: ["p0", "p3a", "p3b"],
        parts: [0, 1, 1],
        boxes: ["b0", "b3a", "b3b"],
        fallback: false,
      },
      {
        mesh: ["p2", "p1"],
        parts: [1, 0],
        boxes: ["b2", null],
        fallback: false,
      },
    ];
    expect(joinShares("value", shares, results)).toEqual({
      id: "value",
      mesh: ["p0", "p3a", "p3b", "p2", "p1"],
      parts: [0, 3, 3, 2, 1],
      boxes: ["b0", "b3a", "b3b", "b2", null],
      fallback: false,
    });
  });

  it("is the 'No output' text if any share is", () => {
    const text = [{ name: "text" }];
    const joined = joinShares(
      "value",
      [{ indexes: [0] }, { indexes: [1] }],
      [
        { mesh: ["p0"], parts: [0], boxes: [null], fallback: false },
        { mesh: text, parts: [], boxes: [], fallback: true },
      ],
    );
    expect(joined).toEqual({
      id: "value",
      mesh: text,
      parts: [],
      boxes: [],
      fallback: true,
    });
  });
});

describe("MeshWorkers", () => {
  // Pools that record what they were asked and answer one entry per part
  const fakePools = () => {
    const asked = [];
    const make = () => {
      const number = asked.length;
      asked.push([]);
      return {
        exec: async (method, args) => {
          asked[number].push({ method, args });
          const parts = args[0].geometry;
          return {
            id: args[0],
            mesh: parts.map((part) => ({ name: part.geometry })),
            parts: parts.map((_, i) => i),
            boxes: parts.map(() => null),
            fallback: false,
          };
        },
      };
    };
    return { asked, make };
  };

  it("sends parts that all fall to one worker to that worker, not the primary", async () => {
    // Copies of one shape all go to the same worker. Find a shape whose
    // worker isn't the primary.
    const copies = (id) =>
      assembly(Array.from({ length: MIN_PARTS_TO_SPLIT }, () => leaf(id)));
    let value;
    let worker = 0;
    for (let n = 0; worker === 0; n++) {
      value = copies(`one-worker-${n}`);
      const shares = splitForWorkers(value, 4);
      expect(shares).toHaveLength(1);
      worker = shares[0].worker;
    }

    const { asked, make } = fakePools();
    const workers = new MeshWorkers(make(), make, 4);
    const result = await workers.exec("generateDisplayMesh", [
      value,
      { project: "p" },
      { parts: true },
    ]);

    expect(asked[0]).toHaveLength(0);
    expect(workers._pools[worker]).toBeDefined();
    expect(asked.flat()).toHaveLength(1);
    expect(result.parts).toEqual(
      Array.from({ length: MIN_PARTS_TO_SPLIT }, (_, i) => i),
    );
    expect(result.fallback).toBe(false);
  });

  it("sends small requests to the parts' own workers once the workers are running", async () => {
    const { asked, make } = fakePools();
    const workers = new MeshWorkers(make(), make, 4);
    const context = { project: "p" };
    const big = assembly(
      Array.from({ length: MIN_PARTS_TO_SPLIT * 2 }, (_, i) =>
        leaf(`big-${i}`),
      ),
    );
    await workers.exec("generateDisplayMesh", [big, context, { parts: true }]);
    // Which pool each part went to, by the order the pools were made
    const poolOf = new Map();
    asked.forEach((calls, pool) =>
      calls.forEach((call) =>
        call.args[0].geometry.forEach((part) =>
          poolOf.set(part.geometry, pool),
        ),
      ),
    );
    expect(poolOf.size).toBe(MIN_PARTS_TO_SPLIT * 2);
    const away = big.geometry.filter((part) => poolOf.get(part.geometry) !== 0);
    expect(away.length).toBeGreaterThan(0);

    // A few of those parts on their own go back to the same workers
    asked.forEach((calls) => (calls.length = 0));
    const few = assembly([away[0], big.geometry[0], away[away.length - 1]]);
    const result = await workers.exec("generateDisplayMesh", [
      few,
      context,
      { parts: true },
    ]);
    asked.forEach((calls, pool) =>
      calls.forEach((call) =>
        call.args[0].geometry.forEach((part) =>
          expect(poolOf.get(part.geometry)).toBe(pool),
        ),
      ),
    );
    expect(asked.flat().flatMap((call) => call.args[0].geometry)).toHaveLength(
      3,
    );
    expect([...result.parts].sort()).toEqual([0, 1, 2]);
    result.mesh.forEach((entry, i) =>
      expect(entry.name).toBe(few.geometry[result.parts[i]].geometry),
    );

    // A request with no parts still gets the primary's "No output" text
    asked.forEach((calls) => (calls.length = 0));
    await workers.exec("generateDisplayMesh", [
      assembly([]),
      context,
      { parts: true },
    ]);
    expect(asked[0]).toHaveLength(1);
    expect(asked.flat()).toHaveLength(1);
  });

  it("runs small requests and other methods on the primary", async () => {
    const { asked, make } = fakePools();
    const workers = new MeshWorkers(make(), make, 4);
    const small = assembly([leaf("a"), leaf("b")]);
    await workers.exec("generateDisplayMesh", [small, {}, { parts: true }]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toHaveLength(1);
    expect(asked[0][0].args[0]).toBe(small);
  });
});

describe("MeshWorkers under the part mesh cache", () => {
  /** Display meshes with plain arrays and without per-load ids. */
  const plain = (mesh) =>
    comparable(mesh).map((entry) => ({
      ...entry,
      ...(entry.faces
        ? {
            faces: {
              ...entry.faces,
              vertices: Array.from(entry.faces.vertices),
              normals: Array.from(entry.faces.normals),
              triangles: Array.from(entry.faces.triangles),
            },
          }
        : {}),
      ...(entry.edges
        ? { edges: { ...entry.edges, lines: Array.from(entry.edges.lines) } }
        : {}),
    }));

  it("shows a large assembly meshed on several workers exactly as one worker's", async () => {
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
    // The app's arrangement: the cache asks the workers for missing parts
    const viaWorkers = new PartMeshes((m, a) => workers.exec(m, a));
    const viaOne = new PartMeshes((m, a) => single.exec(m, a));
    const show = (meshes, v) =>
      meshes.exec("generateDisplayMesh", [v, context]);
    try {
      const expected = await show(viaOne, value);
      expect(expected.mesh).toHaveLength(92);

      const joined = await show(viaWorkers, value);
      expect(extra.length).toBe(2); // really split three ways
      expect(joined.mesh).toHaveLength(92);
      const want = plain(expected.mesh);
      plain(joined.mesh).forEach((entry, i) => {
        expect(entry, `entry ${i}`).toEqual(want[i]);
      });

      // Few missing parts, and everything else, run on the primary alone
      const few = assembly(
        [0, 1, 2].map((i) =>
          leaf(transformId(box, translation(0, 0, 900 + i))),
        ),
      );
      expect(plain((await show(viaWorkers, few)).mesh)).toEqual(
        plain((await show(viaOne, few)).mesh),
      );
      const text = await workers.exec("generateDisplayMesh", [5, context]);
      expect(text.mesh).toHaveLength(1);
      expect(extra.length).toBe(2);

      // A part that can't be loaded: the whole assembly shows the text
      const fresh = Array.from({ length: 70 }, (_, i) =>
        leaf(transformId(box, translation(0, 5000 + i, 0))),
      );
      const broken = assembly([...fresh, leaf("not stored")]);
      const brokenJoined = await show(viaWorkers, broken);
      expect(brokenJoined.mesh).toHaveLength(1);
      expect(plain(brokenJoined.mesh)).toEqual(
        plain((await show(viaOne, broken)).mesh),
      );

      // Every worker forgets a project: a rebuilt shape is shown by all
      const bigger = replicad.makeBaseBox(400, 200, 100);
      await putShape(context.project, box, bigger.serialize());
      await workers.forgetProject(context.project);
      viaWorkers.cache.forgetProject(context.project);
      await single.exec("forgetProject", [context.project]);
      viaOne.cache.forgetProject(context.project);
      const rebuilt = plain((await show(viaWorkers, value)).mesh);
      expect(rebuilt).toEqual(plain((await show(viaOne, value)).mesh));
      expect(rebuilt).not.toEqual(want);
    } finally {
      await Promise.all(
        [primary, single, ...extra].map((pool) => pool.terminate()),
      );
    }
  }, 120000);
});
