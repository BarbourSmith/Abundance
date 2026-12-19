// How the editor shares the window: the flow canvas on top, the 3D view
// below it, both sized from window.innerHeight. The top bar takes its height
// out of the flow canvas, so the split between the two stays put.

// Height of .top-bar (TopBar.css), including its border
export const TOP_BAR_HEIGHT = 44;

// Share of the window's height the flow canvas takes
export const FLOW_CANVAS_HEIGHT_SCALE = 0.45;

// The flow canvas's padding-bottom (.flow-canvas in flowCanvas.css)
const FLOW_CANVAS_PADDING_BOTTOM = 10;

// What's left of the flow canvas's share under a bar topInset pixels tall
export function flowCanvasHeight(windowHeight, topInset = 0) {
  return Math.max(0, windowHeight * FLOW_CANVAS_HEIGHT_SCALE - topInset);
}

// Up to this width, the flow canvas is wider than the window and scrolls
const NARROW_WINDOW = 768;

// Width to height of the flow canvas in a narrow window, about what it has on
// a laptop
const NARROW_CANVAS_RATIO = 3.5;

// Atoms are placed by the canvas's width, so one as narrow as a phone would
// crowd them together. There its height decides how wide it is.
export function flowCanvasWidth(windowWidth, canvasHeight) {
  return windowWidth > NARROW_WINDOW
    ? windowWidth
    : Math.max(windowWidth, Math.round(canvasHeight * NARROW_CANVAS_RATIO));
}

// The 3D view gets what the flow canvas leaves. A taller view ran past the
// bottom of the window, which hid the bottom of the view and let the page
// scroll down (see body in global.css).
export function threeDViewHeight(windowHeight) {
  return Math.max(
    0,
    windowHeight * (1 - FLOW_CANVAS_HEIGHT_SCALE) - FLOW_CANVAS_PADDING_BOTTOM,
  );
}

// Up to this height, a window that's clearly wider than tall (a phone on its
// side) has the 3D view on the left and the canvas on the right.
// codeWindow.css has the same limits.
const SHORT_WINDOW = 500;
const WIDE_WINDOW_RATIO = 1.2;

export function isSideBySide({ width, height }) {
  return height <= SHORT_WINDOW && width > height * WIDE_WINDOW_RATIO;
}

// The room the flow canvas shows in, which it can be wider than
export function flowCanvasPane({ width, height }, topInset = 0) {
  if (isSideBySide({ width, height })) {
    const left = Math.ceil(width / 2);
    return {
      left,
      width: width - left,
      height: Math.max(0, height - topInset - FLOW_CANVAS_PADDING_BOTTOM),
    };
  }
  return { left: 0, width, height: flowCanvasHeight(height, topInset) };
}

// Where the 3D view goes. Stacked, it follows the flow canvas down the page,
// and has no top.
export function threeDViewPane({ width, height }, expanded = false) {
  const under = Math.max(0, height - TOP_BAR_HEIGHT);
  if (isSideBySide({ width, height })) {
    return {
      top: TOP_BAR_HEIGHT,
      width: expanded ? width : Math.ceil(width / 2),
      height: under,
    };
  }
  return { width, height: expanded ? under : threeDViewHeight(height) };
}

// Where a side menu's button goes, by its place in the column: over the 3D
// view, from the middle of the window down or, side by side, from its top
export function sideMenuSpot(windowSize, row) {
  const top = isSideBySide(windowSize)
    ? TOP_BAR_HEIGHT + 8
    : windowSize.height / 2 - 10;
  return { top: top + row * 45, left: 10 };
}
