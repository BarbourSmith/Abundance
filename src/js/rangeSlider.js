/**
 * Steps for sliders. An <input type="range"> only stops on min + n * step,
 * so a max that falls between two stops (0 to 113.9 in steps of 1) can't be
 * reached. These pick the step of a range Input and let a slider reach both
 * of its ends whatever its step.
 */

/** The most decimal places a step picked from the ends goes to. */
const MAX_DEFAULT_PLACES = 6;

/**
 * Places after the decimal point that a number is written with:
 * 113.9 gives 1, 100 gives 0, 2.5e-7 gives 8.
 */
export function decimalPlaces(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const [digits, exponent = "0"] = String(Math.abs(n)).toLowerCase().split("e");
  const fraction = digits.split(".")[1] ?? "";
  return Math.max(0, fraction.length - Number(exponent));
}

/** A step a slider can use: a number above zero, else undefined. */
export function validStep(step) {
  if (step === null || step === undefined || step === "") return undefined;
  const n = Number(step);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * The step of a range that has none set: the finest decimal place either
 * end is written to, so 0 to 113.9 steps by 0.1 and 0 to 100 by 1. Both ends
 * are then stops.
 */
export function defaultStep(min, max) {
  const places = Math.min(
    MAX_DEFAULT_PLACES,
    Math.max(decimalPlaces(min), decimalPlaces(max)),
  );
  return Number(`1e-${places}`);
}

/** The step a range moves by: its own step when that works, else the default. */
export function rangeStep(min, max, step) {
  return validStep(step) ?? defaultStep(min, max);
}

/**
 * What a slider from min to max needs. A native slider runs from min to end
 * in steps of step. When max isn't a stop, end is the first stop past max,
 * and that stop stands for max (see sliderValue), so both ends can be
 * reached. Otherwise end is max.
 */
export function sliderTrack(min, max, step) {
  const lo = Number(min);
  const hi = Number(max);
  const by = rangeStep(lo, hi, step);
  const track = { min: lo, max: hi, step: by, end: hi };
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(hi > lo)) {
    return track;
  }
  const stops = (hi - lo) / by;
  // Allow for rounding: 0 to 0.3 by 0.1 is 2.9999999999999996 steps
  const tolerance = 1e-9 * Math.max(1, stops);
  const count = Math.ceil(stops - tolerance);
  if (Math.abs(stops - count) <= tolerance) return track;
  // Rounded so 4 steps of 0.3 end at 1.2, not 1.2000000000000002
  track.end = Number((lo + count * by).toPrecision(15));
  return track;
}

/** The position of a slider on this track that shows value. */
export function sliderPosition(value, track) {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) {
    return track.min;
  }
  return n >= track.max && track.end > track.max ? track.end : n;
}

/** The value a slider position on this track stands for. */
export function sliderValue(position, track) {
  const n = Number(position);
  return track.end > track.max && n > track.max ? track.max : n;
}
