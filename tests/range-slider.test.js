/**
 * Steps of range sliders (src/js/rangeSlider.js): the default step of a
 * range Input, and reaching both ends whatever the step.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/range-slider.test.js
 */
import { describe, expect, it } from "vitest";
import {
  decimalPlaces,
  defaultStep,
  rangeStep,
  sliderPosition,
  sliderTrack,
  sliderValue,
  validStep,
} from "../src/js/rangeSlider.js";

/** Every value a native slider on this track can stop on, as the track reads it. */
function reachable(track) {
  const values = new Set();
  for (let i = 0; ; i++) {
    const position = Number((track.min + i * track.step).toPrecision(12));
    if (position > track.end + 1e-9) break;
    values.add(sliderValue(position, track));
  }
  return [...values];
}

describe("decimalPlaces", () => {
  it("counts the places a number is written with", () => {
    expect(decimalPlaces(113.9)).toBe(1);
    expect(decimalPlaces(100)).toBe(0);
    expect(decimalPlaces(-0.25)).toBe(2);
    expect(decimalPlaces(2.5e-7)).toBe(8);
    expect(decimalPlaces(1e21)).toBe(0);
    expect(decimalPlaces("12.50")).toBe(1);
    expect(decimalPlaces(undefined)).toBe(0);
    expect(decimalPlaces(NaN)).toBe(0);
  });
});

describe("range steps", () => {
  it("defaults to the finest decimal place of min and max", () => {
    expect(defaultStep(0, 113.9)).toBe(0.1);
    expect(defaultStep(0, 100)).toBe(1);
    expect(defaultStep(0.25, 2)).toBe(0.01);
    expect(defaultStep(-5, 5)).toBe(1);
  });

  it("goes no finer than a millionth", () => {
    expect(defaultStep(0, 0.1 + 0.2)).toBe(0.000001);
  });

  it("uses a step that's set, unless it can't be used", () => {
    expect(rangeStep(0, 113.9, 5)).toBe(5);
    expect(rangeStep(0, 113.9, "0.5")).toBe(0.5);
    for (const unusable of [undefined, null, "", 0, -1, NaN, "abc"]) {
      expect(validStep(unusable)).toBeUndefined();
      expect(rangeStep(0, 113.9, unusable)).toBe(0.1);
    }
  });
});

describe("sliderTrack", () => {
  it("leaves a slider alone when max is a stop", () => {
    expect(sliderTrack(0, 100, 1)).toEqual({
      min: 0,
      max: 100,
      step: 1,
      end: 100,
    });
    // 0.3 / 0.1 is 2.9999999999999996
    expect(sliderTrack(0, 0.3, 0.1).end).toBe(0.3);
    expect(sliderTrack(-123.456, 123.456, 123.456 / 50).end).toBe(123.456);
  });

  it("reaches 113.9 with no step set, in tenths", () => {
    const track = sliderTrack(0, 113.9);
    expect(track.step).toBe(0.1);
    expect(track.end).toBe(113.9);
    const values = reachable(track);
    expect(values[0]).toBe(0);
    expect(values.at(-1)).toBe(113.9);
    expect(values).toHaveLength(1140);
  });

  it("reaches both ends when max isn't a whole number of steps away", () => {
    const track = sliderTrack(0, 113.9, 1);
    expect(track.end).toBe(114);
    const values = reachable(track);
    expect(values[0]).toBe(0);
    expect(values.slice(-3)).toEqual([112, 113, 113.9]);

    // Coarse steps, and a step that doesn't divide evenly in binary
    expect(reachable(sliderTrack(0, 10, 4))).toEqual([0, 4, 8, 10]);
    expect(reachable(sliderTrack(0, 1, 0.3))).toEqual([0, 0.3, 0.6, 0.9, 1]);
    expect(reachable(sliderTrack(2.5, 10, 2))).toEqual([
      2.5, 4.5, 6.5, 8.5, 10,
    ]);
  });

  it("shows max at the end of the slider, and other values where they are", () => {
    const track = sliderTrack(0, 113.9, 1);
    expect(sliderPosition(113.9, track)).toBe(114);
    expect(sliderPosition(57, track)).toBe(57);
    expect(sliderPosition(0, track)).toBe(0);
    expect(sliderPosition(undefined, track)).toBe(0);
    expect(sliderValue(114, track)).toBe(113.9);
    expect(sliderValue(113, track)).toBe(113);
  });

  it("copes with a range that's empty or upside down", () => {
    expect(sliderTrack(5, 5).end).toBe(5);
    expect(sliderTrack(10, 0).end).toBe(0);
    const track = sliderTrack(10, 0);
    expect(sliderValue(10, track)).toBe(10);
  });
});
