/**
 * What the editor's 3D view is fitted to when a project opens.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/frame-project.test.jsx
 */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { Box3, EventDispatcher, OrthographicCamera, Vector3 } from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ three: {}, rendering: {} }));
vi.mock("@react-three/fiber", () => ({
  useThree: (pick) => pick(mocks.three),
}));
vi.mock("../src/contexts/RenderingContext.jsx", () => ({
  useRendering: () => mocks.rendering,
}));

import FrameProject from "../src/components/render/FrameProject.jsx";
import GlobalVariables from "../src/js/globalvariables.js";
import { isInView } from "../src/js/frameView.js";

const box = (min, max) => ({ faces: { vertices: [...min, ...max] } });
const SCREW = [box([0, 0, 0], [5, 5, 20])];
// Standing on the ground, away from the origin
const LAMP = [box([500, 500, 0], [700, 700, 1500])];
const NO_OUTPUT = [{ ...box([0, 0, 0], [290, 28, 0]), placeholder: true }];

function controlsFor(camera) {
  const controls = Object.assign(new EventDispatcher(), {
    target: new Vector3(),
    update() {
      camera.lookAt(this.target);
      camera.updateMatrixWorld();
    },
  });
  controls.update();
  return controls;
}

beforeEach(() => {
  const camera = new OrthographicCamera(-1, 1, 1, -1);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -5000, 3000);
  mocks.three = {
    camera,
    controls: controlsFor(camera),
    size: { width: 1440, height: 485 },
    invalidate: () => {},
  };
  mocks.rendering = { mesh: {}, topLevelWireMesh: null };
});
afterEach(cleanup);

/** Shows these, and returns the zoom. */
let view;
function show(rendering, { size, ...props } = {}) {
  Object.assign(mocks.rendering, rendering);
  if (size) mocks.three.size = size;
  const element = <FrameProject hasProject opened={1} {...props} />;
  if (view) view.rerender(element);
  else view = render(element);
  return mocks.three.camera.zoom;
}
afterEach(() => (view = null));
const sees = ([{ faces }]) =>
  isInView(mocks.three, new Box3().setFromArray(faces.vertices));

it("has all of a project in view, wherever it is", () => {
  show({ mesh: LAMP, topLevelWireMesh: LAMP });
  expect(sees(LAMP)).toBe(true);
  expect(mocks.three.controls.target.toArray()).toEqual([600, 600, 750]);
});

it("fits the project even when a part or no output shows first", () => {
  show({ mesh: NO_OUTPUT });
  const onPart = show({ mesh: SCREW });
  expect(sees(SCREW)).toBe(true);
  const onProject = show({ mesh: LAMP, topLevelWireMesh: LAMP });
  expect(onProject).toBeLessThan(onPart / 10);
  expect(sees(LAMP)).toBe(true);
});

it("then stays there while atoms are looked at", () => {
  const zoom = show({ mesh: LAMP, topLevelWireMesh: LAMP });
  expect(show({ mesh: SCREW })).toBe(zoom);
  expect(show({ mesh: NO_OUTPUT })).toBe(zoom);
});

it("fits a view that changes size, until someone moves it", () => {
  const zoom = show({ mesh: LAMP, topLevelWireMesh: LAMP });
  const smaller = show({}, { size: { width: 390, height: 280 } });
  expect(smaller).toBeLessThan(zoom);
  mocks.three.controls.dispatchEvent({ type: "start" });
  expect(show({}, { size: { width: 1440, height: 485 } })).toBe(smaller);
});

it("fits it again when the view gets new controls", () => {
  show({ mesh: LAMP, topLevelWireMesh: LAMP });
  mocks.three.controls = controlsFor(mocks.three.camera);
  show({});
  expect(mocks.three.controls.target.toArray()).toEqual([600, 600, 750]);
  expect(sees(LAMP)).toBe(true);
});

it("starts over for another project", () => {
  show({ mesh: LAMP, topLevelWireMesh: LAMP });
  mocks.three.controls.dispatchEvent({ type: "start" });
  show({ mesh: SCREW, topLevelWireMesh: SCREW }, { opened: 2 });
  expect(mocks.three.controls.target.toArray()).toEqual([2.5, 2.5, 10]);
});

it("keeps up with a new project that has no output yet", () => {
  show({ mesh: SCREW });
  show({ mesh: LAMP });
  expect(sees(LAMP)).toBe(true);
});

it("keeps to the first version shown where versions are compared", () => {
  const zoom = show(
    { mesh: LAMP, topLevelWireMesh: SCREW },
    { hasProject: false },
  );
  expect(sees(LAMP)).toBe(true);
  expect(show({ mesh: SCREW }, { hasProject: false })).toBe(zoom);
});

const inFabricate = (rendering, atom) => {
  GlobalVariables.displayedAtom = atom;
  return show(rendering, { followsShown: true });
};
afterEach(() => (GlobalVariables.displayedAtom = null));

it("follows what is shown in Fabricate, unless someone moved the view", () => {
  const SHEET = [box([0, 0, 0], [9000, 6000, 18])];
  show({ mesh: SCREW, topLevelWireMesh: SCREW });
  const onSheet = inFabricate({ mesh: SHEET }, "sheet");
  expect(sees(SHEET)).toBe(true);

  // Parts still being placed don't take the view back
  mocks.three.controls.dispatchEvent({ type: "start" });
  mocks.three.camera.zoom = onSheet * 10;
  expect(inFabricate({ mesh: [...SHEET] }, "sheet")).toBe(onSheet * 10);
  // Another card does
  inFabricate({ mesh: LAMP }, "lamp");
  expect(sees(LAMP)).toBe(true);
});

it("gives Design its own view back after Fabricate", () => {
  const zoom = show({ mesh: SCREW, topLevelWireMesh: SCREW });
  inFabricate({ mesh: LAMP }, "lamp");
  expect(show({ mesh: SCREW }, { followsShown: false })).toBe(zoom);

  mocks.three.controls.dispatchEvent({ type: "start" });
  mocks.three.camera.zoom = zoom * 3;
  inFabricate({ mesh: LAMP }, "lamp");
  expect(sees(LAMP)).toBe(true);
  expect(show({ mesh: SCREW }, { followsShown: false })).toBe(zoom * 3);
});
