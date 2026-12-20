/**
 * Draws a 2D canvas at the screen's own resolution.
 *
 * A canvas has two sizes: the layout size it takes up on the page, in CSS
 * pixels, and the number of pixels it stores (canvas.width/height). On a
 * high-density screen (or with the browser zoomed in) one CSS pixel covers
 * several screen pixels, so storing only one per CSS pixel looks blurry.
 *
 * sizeCanvas stores one pixel per screen pixel and scales the drawing context
 * to match, so drawing and mouse positions both stay in CSS pixels. Measure the
 * canvas with canvasLayoutSize, not canvas.width/height.
 */

/** Layout size of each canvas sized here. @type {WeakMap<object, {width: number, height: number}>} */
const layoutSizes = new WeakMap();

/**
 * Sets a canvas's resolution for its layout size. Clears the canvas.
 * @param {HTMLCanvasElement} canvas
 * @param {number} width - Layout width in CSS pixels
 * @param {number} height - Layout height in CSS pixels
 * @param {number} pixelRatio - Screen pixels per CSS pixel
 */
export function sizeCanvas(
  canvas,
  width,
  height,
  pixelRatio = window.devicePixelRatio || 1,
) {
  // Setting either dimension also resets the context's transform
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  layoutSizes.set(canvas, { width, height });
  if (canvas.width > 0 && canvas.height > 0) {
    canvas
      .getContext("2d")
      .setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  }
}

/**
 * The size of a canvas in the units it is drawn in. A canvas that was never
 * passed to sizeCanvas is drawn in its own pixels.
 * @param {HTMLCanvasElement|null|undefined} canvas
 * @return {{width: number, height: number}|null} null without a canvas
 */
export function canvasLayoutSize(canvas) {
  if (!canvas) return null;
  return (
    layoutSizes.get(canvas) ?? { width: canvas.width, height: canvas.height }
  );
}

/**
 * Calls back when the screen's pixel ratio changes, e.g. when the window moves
 * to another monitor, which doesn't always resize the window.
 * @param {() => void} callback
 * @return {() => void} Stops watching
 */
export function watchPixelRatio(callback) {
  let query;
  const onChange = () => {
    watch();
    callback();
  };
  // The query only matches the current ratio, so each change needs a new one
  const watch = () => {
    query?.removeEventListener("change", onChange);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", onChange);
  };
  watch();
  return () => query.removeEventListener("change", onChange);
}
