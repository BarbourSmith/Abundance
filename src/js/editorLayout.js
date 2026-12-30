// How the editor shares the window: the flow canvas on top, the 3D view
// below it, both sized from useWindowSize. The top bar takes its height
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
// useWindowSize.js tells the styles with data-side-by-side on <html>.
const SHORT_WINDOW = 500;
const WIDE_WINDOW_RATIO = 1.2;

export function isSideBySide({ width, height }) {
  return height <= SHORT_WINDOW && width > height * WIDE_WINDOW_RATIO;
}

// Side by side, where the flow canvas starts. An open panel is a column of its
// own, and the 3D view and the canvas share what it leaves.
const sideBySideSplit = (width, panelWidth) =>
  panelWidth + Math.ceil((width - panelWidth) / 2);

// The shares of an upright phone's window, under the top bar, that the 3D view
// and the panel under it take. The flow canvas gets the rest.
const DOCKED_VIEW_SHARE = 0.35;
const PANEL_DOCK_SHARE = 0.32;

// How tall the place for the panel under the 3D view is: 0 where the panel is
// beside the 3D view instead
export function panelDockHeight({ width, height }) {
  return width <= NARROW_WINDOW && height > SHORT_WINDOW
    ? Math.round((height - TOP_BAR_HEIGHT) * PANEL_DOCK_SHARE)
    : 0;
}

// The room the flow canvas shows in, which it can be wider than. dockHeight is
// panelDockHeight's, where the panel is under the 3D view, and panelWidth what
// editorPanelPane takes, where it's beside it.
export function flowCanvasPane(
  { width, height },
  topInset = 0,
  dockHeight = 0,
  panelWidth = 0,
) {
  if (isSideBySide({ width, height })) {
    const left = sideBySideSplit(width, panelWidth);
    return {
      left,
      width: width - left,
      height: Math.max(0, height - topInset - FLOW_CANVAS_PADDING_BOTTOM),
    };
  }
  if (dockHeight) {
    const taken = dockHeight + dockedViewHeight(height);
    return {
      left: 0,
      width,
      height: height - topInset - taken - FLOW_CANVAS_PADDING_BOTTOM,
    };
  }
  return { left: 0, width, height: flowCanvasHeight(height, topInset) };
}

function dockedViewHeight(windowHeight) {
  return Math.round((windowHeight - TOP_BAR_HEIGHT) * DOCKED_VIEW_SHARE);
}

// Where the 3D view goes, with the panel at its left. Stacked, it follows the flow canvas down the page.
// buttonsTop is where the buttons over its right side start, if not at their
// usual place in the middle of the window.
export function threeDViewPane(
  { width, height },
  expanded = false,
  dockHeight = 0,
  panelWidth = 0,
) {
  const under = Math.max(0, height - TOP_BAR_HEIGHT - dockHeight);
  if (isSideBySide({ width, height })) {
    return {
      beside: true,
      width: expanded ? width : sideBySideSplit(width, panelWidth),
      height: under,
      buttonsTop: TOP_BAR_HEIGHT + 8,
    };
  }
  if (dockHeight) {
    const viewHeight = expanded ? under : dockedViewHeight(height);
    return {
      width,
      height: viewHeight,
      buttonsTop: height - dockHeight - viewHeight + 8,
    };
  }
  return expanded
    ? { width, height: under, buttonsTop: TOP_BAR_HEIGHT + 8 }
    : { width, height: threeDViewHeight(height) };
}

// Where a side menu's button goes, by its place in the column: over the 3D
// view, from the middle of the window down or, side by side, from its top
export function sideMenuSpot(windowSize, row) {
  const top = isSideBySide(windowSize)
    ? TOP_BAR_HEIGHT + 8
    : windowSize.height / 2 - 10;
  return { top: top + row * 45, left: 10 };
}

// The editor's panel takes a third of the 3D view's width, within these, and
// always leaves some of the view
const EDITOR_PANEL_MIN_WIDTH = 300;
const EDITOR_PANEL_MAX_WIDTH = 440;
const EDITOR_VIEW_MIN_WIDTH = 100;
// On a phone on its side, this share of the window, and at least so much
const SIDE_BY_SIDE_PANEL_SHARE = 0.3;
const SIDE_BY_SIDE_PANEL_MIN_WIDTH = 240;

/**
 * Where the editor's panel goes: at the left of the 3D view, which makes room
 * for it, or on an upright phone in the place under it.
 * @param {{width: number, height: number}} windowSize
 * @param {boolean} expanded - Whether the 3D view covers the flow canvas
 * @param {number} dockHeight - From panelDockHeight
 * @param {boolean} shown
 * @returns {{docked: boolean, width: number, height: number, taken: number}}
 *   taken is how much narrower the 3D view gets
 */
export function editorPanelPane(windowSize, expanded, dockHeight, shown) {
  if (dockHeight) {
    const { width } = windowSize;
    return { docked: true, width, height: dockHeight, taken: 0 };
  }
  const view = threeDViewPane(windowSize, expanded);
  const wanted = view.beside
    ? Math.max(
        SIDE_BY_SIDE_PANEL_MIN_WIDTH,
        Math.round(windowSize.width * SIDE_BY_SIDE_PANEL_SHARE),
      )
    : Math.min(
        EDITOR_PANEL_MAX_WIDTH,
        Math.max(EDITOR_PANEL_MIN_WIDTH, Math.round(view.width / 3)),
      );
  const room = view.beside ? windowSize.width : view.width;
  const width = shown
    ? Math.max(0, Math.min(wanted, room - EDITOR_VIEW_MIN_WIDTH))
    : 0;
  return {
    docked: false,
    width,
    height: view.height,
    taken: width,
  };
}

// Run mode's panel takes a third of the window, or on an upright phone, what
// the 3D view above it leaves
const RUN_PANEL_MIN_WIDTH = 300;
const RUN_STACKED_WIDTH = 600;
const RUN_STACKED_VIEW_SHARE = 0.42;

/**
 * Where run mode's 3D view and its panel go, under the top bar.
 * @param {{width: number, height: number}} windowSize
 * @param {boolean} panelShown
 * @returns {{stacked: boolean, view: object, panel: object}} The size of each
 */
export function runModePanes({ width, height }, panelShown = true) {
  const under = Math.max(0, height - TOP_BAR_HEIGHT);
  const stacked =
    width <= RUN_STACKED_WIDTH && !isSideBySide({ width, height });
  if (!panelShown) {
    return {
      stacked,
      view: { width, height: under },
      panel: { width: 0, height: 0 },
    };
  }
  if (stacked) {
    const viewHeight = Math.round(under * RUN_STACKED_VIEW_SHARE);
    return {
      stacked,
      view: { width, height: viewHeight },
      panel: { width, height: under - viewHeight },
    };
  }
  const panelWidth = Math.max(RUN_PANEL_MIN_WIDTH, Math.round(width / 3));
  return {
    stacked,
    view: { width: Math.max(0, width - panelWidth), height: under },
    panel: { width: panelWidth, height: under },
  };
}

// The X, Y, Z control in the 3D view's corner, in pixels: scale is the length
// of an axis, headScale the size of its ends next to that, and margin how far
// its middle is from the right and the bottom. It's smaller in a small view,
// with bigger ends to read and tap.
const AXIS_LENGTH = { min: 24, max: 40, share: 1 / 9 };
// How far an end reaches past its axis, as a share of its size, when pointed at
const HEAD_REACH = 0.3;
const AXIS_EDGE_GAP = 8;

export function axisControlSize({ width, height }) {
  const { min, max, share } = AXIS_LENGTH;
  const scale = Math.min(
    max,
    Math.max(min, Math.round(Math.min(width, height) * share)),
  );
  const shrunk = (max - scale) / (max - min); // 0 at full size, 1 at smallest
  const headScale = 1 + 0.25 * shrunk;
  // As close to the corner as it can turn without being cut off
  const margin =
    Math.ceil(scale * (1 + HEAD_REACH * headScale)) + AXIS_EDGE_GAP;
  return { scale, headScale, margin: [margin, margin] };
}
