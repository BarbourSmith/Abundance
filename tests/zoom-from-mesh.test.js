// The camera zoom that frames a displayed value used to come from asking
// OpenCascade for every part's bounding box before meshing, which took longer
// than the meshing itself on a large assembly. It is now read from the
// finished meshes (zoomToFit in src/worker/meshWorker.ts).
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/zoom-from-mesh.test.js

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as replicad from "replicad";
import * as workerpool from "workerpool";
import MeshWorkerURL from "../src/worker/meshWorker.ts?url&worker";
import * as util from "../src/worker/util.ts";
import { transformId, translation } from "../src/worker/lazyTransform.ts";

const leaf = (id, geometryType = "replicad.Shape3D") => ({
  geometry: id,
  geometryType,
  plane: util.XYPlane,
  color: "#aad7f2",
  tags: [],
  bom: [],
});

/** The zoom the app uses for a box of this size. */
function zoomFor(width, height, depth) {
  const example = Math.hypot(
    312.0005000624958,
    312.00074999364347,
    432.0009977339615,
  );
  return (0.5 * example * 0.9) / Math.hypot(width, height, depth);
}

describe("the camera zoom of a display mesh", () => {
  const context = { project: `zoom-from-mesh-${Date.now()}` };
  let pool;
  let store;
  const zoomOf = async (value) => {
    const { mesh } = await pool.exec("generateDisplayMesh", [value, context]);
    const zooms = new Set(mesh.map((m) => m.cameraZoom));
    expect(zooms.size).toBe(1); // every entry carries the same zoom
    return [...zooms][0];
  };

  beforeAll(async () => {
    await util.init(false);
    store = (shape, name) =>
      util.geometryProvider.addSingularToCache(shape, context, name, []);
    pool = workerpool.pool(MeshWorkerURL, {
      maxWorkers: 1,
      workerOpts: { type: "module" },
    });
  });
  afterAll(() => pool.terminate());

  it("frames a box by its size", async () => {
    const box = await store(replicad.makeBaseBox(40, 20, 10), "box");
    expect(await zoomOf(leaf(box))).toBeCloseTo(zoomFor(40, 20, 10), 6);
  });

  it("frames a curved part to within the mesh tolerance", async () => {
    const post = await store(replicad.makeCylinder(25, 80), "post");
    const zoom = await zoomOf(leaf(post));
    const exact = zoomFor(50, 50, 80);
    expect(Math.abs(zoom - exact) / exact).toBeLessThan(0.01);
  });

  it("frames all the parts of an assembly, moved copies included", async () => {
    const box = await store(replicad.makeBaseBox(40, 20, 10), "box");
    const value = {
      ...leaf("unused"),
      geometry: [
        leaf(box),
        leaf(transformId(box, translation(500, 0, 0))),
        leaf(transformId(box, translation(0, -300, 90))),
      ],
    };
    // x -20..520, y -310..10, z 0..100
    expect(await zoomOf(value)).toBeCloseTo(zoomFor(540, 320, 100), 6);
  });

  it("frames a sketch and a wire, which have no solid", async () => {
    const sketch = await store(replicad.drawRectangle(30, 15), "sketch");
    const zoom = await zoomOf(leaf(sketch, "replicad.Drawing"));
    const flat = zoomFor(30, 15, 0);
    expect(Math.abs(zoom - flat) / flat).toBeLessThan(0.001);

    const wire = await store(
      replicad.assembleWire([
        replicad.makeLine([0, 0, 0], [100, 0, 0]),
        replicad.makeLine([100, 0, 0], [100, 50, 0]),
      ]),
      "wire",
    );
    expect(await zoomOf(leaf(wire))).toBeCloseTo(zoomFor(100, 50, 0), 6);
  });
});
