/**
 * How big atoms draw on the flow canvas.
 *
 * Atom radii are stored as a fraction of the canvas width (GlobalVariables.atomSize)
 * and converted with widthToPixels. The default is recomputed from the canvas's
 * current width and height on every read, so it follows window resizes instead of
 * being fixed at whatever the window was when the page loaded. The user's own
 * choice is a multiplier on that default (the Atom Size setting), so it survives
 * resizes too.
 */

/** Default radius as a share of the canvas width on a roomy canvas. */
export const DEFAULT_WIDTH_FRACTION = 1 / 65;

/** Default radius is never more than this share of the canvas height. */
export const MAX_HEIGHT_FRACTION = 1 / 18;

/** Smallest default radius in pixels, so atoms stay tappable on narrow screens. */
export const MIN_RADIUS_PX = 13;

/** Range of the user's multiplier on the default size. */
export const MIN_ATOM_SCALE = 0.5;
export const MAX_ATOM_SCALE = 4;

/** Defaults that older versions stored in localStorage "atomSize". */
const LEGACY_DESKTOP_ATOM_SIZE = 1 / 65;
const LEGACY_MOBILE_ATOM_SIZE = 1 / 30;

export function clampAtomScale(scale) {
  if (!Number.isFinite(scale) || scale <= 0) {
    return 1;
  }
  return Math.min(MAX_ATOM_SCALE, Math.max(MIN_ATOM_SCALE, scale));
}

/**
 * The default atom radius in pixels for a canvas of the given size: a share of
 * the width, at least MIN_RADIUS_PX, and capped by the height so a wide, short
 * canvas doesn't fill up with oversized atoms.
 */
export function defaultAtomRadiusPx(canvasWidth, canvasHeight) {
  if (!(canvasWidth > 0)) {
    return 0;
  }
  let radius = Math.max(canvasWidth * DEFAULT_WIDTH_FRACTION, MIN_RADIUS_PX);
  if (canvasHeight > 0) {
    radius = Math.min(radius, canvasHeight * MAX_HEIGHT_FRACTION);
  }
  return radius;
}

/**
 * Atom radius as a fraction of the canvas width, the unit GlobalVariables.atomSize
 * uses. Before the canvas has a size this falls back to the roomy-canvas default.
 */
export function atomSizeFraction(canvasWidth, canvasHeight, scale = 1) {
  const userScale = clampAtomScale(scale);
  if (!(canvasWidth > 0)) {
    return DEFAULT_WIDTH_FRACTION * userScale;
  }
  return (defaultAtomRadiusPx(canvasWidth, canvasHeight) * userScale) / canvasWidth;
}

/**
 * Converts an absolute size saved by older versions (localStorage "atomSize") to
 * a multiplier on the default, relative to the default that applied then.
 */
export function scaleFromLegacyAtomSize(storedSize, isMobile) {
  const size = parseFloat(storedSize);
  if (!Number.isFinite(size) || size <= 0) {
    return 1;
  }
  const legacyDefault = isMobile
    ? LEGACY_MOBILE_ATOM_SIZE
    : LEGACY_DESKTOP_ATOM_SIZE;
  return clampAtomScale(size / legacyDefault);
}
