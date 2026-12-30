/**
 * The X, Y, Z control in the 3D view's corner is smaller in a small view.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/axis-control-size.test.js
 */
import { expect, it } from "vitest";
import { axisControlSize } from "../src/js/editorLayout.js";

// An end is drawn as a circle half as wide as its sprite, which grows by a
// fifth when pointed at
const reach = ({ scale, headScale }) => scale * (1 + (headScale / 4) * 1.2);

it("keeps its size on a computer", () => {
  expect(axisControlSize({ width: 1200, height: 408 })).toEqual({
    scale: 40,
    headScale: 1,
    margin: [60, 60],
  });
});

it.each([
  ["upright", 393, 212],
  ["small upright", 320, 150],
  ["on its side", 375, 296],
])("takes under a third of the view on a phone, %s", (_, width, height) => {
  const control = axisControlSize({ width, height });
  expect((2 * reach(control)) / Math.max(height, 200)).toBeLessThan(1 / 3);
  // Inside the view, with ends big enough to tap
  expect(Math.min(...control.margin)).toBeGreaterThan(reach(control));
  expect(control.scale * control.headScale).toBeGreaterThanOrEqual(30);
});
