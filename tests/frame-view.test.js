/**
 * Where run mode's 3D view looks to have the model in it.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/frame-view.test.js
 */
import { Box3, OrthographicCamera, Vector3 } from "three";
import { expect, it } from "vitest";
import {
  fitsWell,
  isInView,
  look,
  meshBounds,
  viewOf,
} from "../src/js/frameView.js";

const viewFrom = (x, y, z, size) => {
  const camera = new OrthographicCamera(-1, 1, 1, -1);
  camera.up.set(0, 0, 1);
  camera.position.set(x, y, z);
  const controls = {
    target: new Vector3(),
    update() {
      camera.lookAt(this.target);
      camera.updateMatrixWorld();
    },
  };
  controls.update();
  return { camera, controls, size };
};

it("measures what is drawn", () => {
  const box = meshBounds([
    { faces: { vertices: [0, 0, 0, 10, 20, 5] } },
    { edges: { lines: [-4, 0, 0, 0, 0, 30] } },
  ]);
  expect(box.min.toArray()).toEqual([-4, 0, 0]);
  expect(box.max.toArray()).toEqual([10, 20, 30]);
  expect(meshBounds(undefined).isEmpty()).toBe(true);
});

it("fits a tall model in a short view, from the same side", () => {
  const view = viewFrom(0, -5000, 3000, { width: 375, height: 309 });
  const { camera, controls } = view;
  const before = camera.quaternion.clone();
  const box = new Box3(new Vector3(-110, -110, 0), new Vector3(110, 110, 400));
  expect(isInView(view, box)).toBe(false);

  look(view, viewOf(view, box, 0.75));
  expect(controls.target.toArray()).toEqual([0, 0, 200]);
  expect(camera.quaternion.angleTo(before)).toBeLessThan(1e-6);
  expect(isInView(view, box)).toBe(true);
  expect(fitsWell(view, box)).toBe(true);
  // It just doesn't fit when it's more than a third bigger
  camera.zoom *= 1.32;
  expect(isInView(view, box)).toBe(true);
  camera.zoom *= 1.03;
  expect(isInView(view, box)).toBe(false);
  // Too small to see well
  camera.zoom /= 3;
  expect(isInView(view, box)).toBe(true);
  expect(fitsWell(view, box)).toBe(false);
});
