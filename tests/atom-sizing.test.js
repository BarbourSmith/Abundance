import { describe, it, expect } from "vitest";
import {
  atomSizeFraction,
  defaultAtomRadiusPx,
  scaleFromLegacyAtomSize,
  MIN_RADIUS_PX,
  MAX_ATOM_SCALE,
  MIN_ATOM_SCALE,
} from "../src/js/atomSizing.js";

// The flow canvas is the full window width and 45% of the window height.
const canvasFor = (w, h) => [w, h * 0.45];
const radiusPx = (w, h, scale = 1) => {
  const [cw, ch] = canvasFor(w, h);
  return atomSizeFraction(cw, ch, scale) * cw;
};

describe("atom sizing", () => {
  it("keeps the usual desktop size on a roomy canvas", () => {
    expect(radiusPx(1440, 900)).toBeCloseTo(1440 / 65, 5);
    expect(radiusPx(1024, 768)).toBeCloseTo(1024 / 65, 5);
  });

  it("caps the radius by the canvas height on a wide, short window", () => {
    const [, ch] = canvasFor(1800, 500);
    expect(radiusPx(1800, 500)).toBeCloseTo(ch / 18, 5);
    // diameter stays a modest share of the canvas height
    expect((2 * radiusPx(1800, 500)) / ch).toBeLessThanOrEqual(1 / 9 + 1e-9);
  });

  it("keeps atoms tappable at phone width", () => {
    expect(radiusPx(375, 812)).toBe(MIN_RADIUS_PX);
  });

  it("depends only on the current size, not on resize history", () => {
    const sizes = [
      [375, 812],
      [1600, 900],
      [1800, 500],
      [800, 1200],
      [1600, 900],
    ];
    const seen = sizes.map(([w, h]) => radiusPx(w, h));
    expect(seen[4]).toBe(seen[1]);
    expect(seen[1]).toBeCloseTo(Math.min(1600 / 65, (900 * 0.45) / 18), 5);
  });

  it("applies the user's scale relative to the default", () => {
    expect(radiusPx(1440, 900, 2)).toBeCloseTo(2 * radiusPx(1440, 900), 5);
    expect(radiusPx(1800, 500, 1.5)).toBeCloseTo(
      1.5 * radiusPx(1800, 500),
      5,
    );
    expect(radiusPx(1440, 900, 100)).toBeCloseTo(
      MAX_ATOM_SCALE * radiusPx(1440, 900),
      5,
    );
  });

  it("has a sensible fallback before the canvas is sized", () => {
    expect(atomSizeFraction(0, 0)).toBeCloseTo(1 / 65, 10);
    expect(defaultAtomRadiusPx(0, 0)).toBe(0);
  });

  it("converts sizes saved by older versions into a scale", () => {
    expect(scaleFromLegacyAtomSize("0.015384615", false)).toBeCloseTo(1, 5);
    expect(scaleFromLegacyAtomSize(String(2 / 65), false)).toBeCloseTo(2, 5);
    expect(scaleFromLegacyAtomSize(String(1 / 30), true)).toBeCloseTo(1, 5);
    expect(scaleFromLegacyAtomSize("0.001", false)).toBe(MIN_ATOM_SCALE);
    expect(scaleFromLegacyAtomSize("nonsense", false)).toBe(1);
  });
});
