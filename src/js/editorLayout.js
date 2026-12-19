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

// The 3D view gets what the flow canvas leaves. A taller view ran past the
// bottom of the window, which hid the bottom of the view and let the page
// scroll down (see body in global.css).
export function threeDViewHeight(windowHeight) {
  return Math.max(
    0,
    windowHeight * (1 - FLOW_CANVAS_HEIGHT_SCALE) - FLOW_CANVAS_PADDING_BOTTOM,
  );
}
