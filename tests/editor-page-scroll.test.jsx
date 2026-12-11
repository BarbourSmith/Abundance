/**
 * The editor's page never scrolls. The flow canvas and the 3D view under it
 * fill the window exactly, and nothing can scroll the page, not even a panel
 * hanging past the bottom of the window. The editor used to run 5% + 10px
 * past the bottom of the window, and the page's overflow: hidden still let
 * focus() and scrollIntoView() scroll it. The top of the editor (logo,
 * molecule path) then went off screen with no way back short of a reload.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/editor-page-scroll.test.jsx
 */
import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import "../src/styles/global.css";
import FlowCanvas from "../src/components/main-routes/flowCanvas.jsx";
import LowerHalf from "../src/components/main-routes/lowerHalf.jsx";
import { RenderingProvider } from "../src/contexts/index.js";

/** The editor's two halves, as CreateMode lays them out, sized to the window. */
function renderEditor() {
  const windowSize = { width: innerWidth, height: innerHeight };
  const flowProps = { windowSize, setActiveAtom() {}, setExpandedMenu() {} };
  return render(
    createElement(
      MemoryRouter,
      null,
      createElement(
        RenderingProvider,
        null,
        createElement(FlowCanvas, flowProps),
        createElement(
          "div",
          { className: "parent flex-parent", id: "lowerHalf" },
          createElement(LowerHalf, { windowSize }),
        ),
      ),
    ),
  );
}

const page = () => document.scrollingElement;
const flowCanvasTop = () =>
  document.querySelector("#flow-canvas").getBoundingClientRect().top;

afterEach(() => {
  cleanup();
  page().scrollTop = 0;
});

describe("the editor's page", () => {
  it("is filled by the flow canvas and the 3D view, with nothing past the bottom", () => {
    renderEditor();
    expect(flowCanvasTop()).toBe(0);
    const view = document.querySelector("#threeDView").getBoundingClientRect();
    const flow = document.querySelector("#flow-canvas").getBoundingClientRect();
    expect(view.top).toBeCloseTo(flow.bottom, 0);
    expect(view.bottom).toBeCloseTo(innerHeight, 0);
    expect(page().scrollHeight).toBeLessThanOrEqual(page().clientHeight);
  });

  it("can't be scrolled, even past a panel hanging below the window", () => {
    const { container } = renderEditor();
    // A panel placed like the README panel: from mid-window, taller than
    // what's left below it, with an input at its bottom.
    const panel = document.createElement("div");
    Object.assign(panel.style, {
      position: "absolute",
      top: innerHeight / 2 + "px",
      left: "20px",
      width: "200px",
      height: innerHeight + "px",
    });
    const input = document.createElement("input");
    Object.assign(input.style, { position: "absolute", bottom: "0px" });
    panel.appendChild(input);
    container.appendChild(panel);

    input.focus();
    expect(document.activeElement).toBe(input);
    expect(page().scrollTop).toBe(0);

    input.scrollIntoView();
    document.querySelector("#threeDView").scrollIntoView({ block: "end" });
    window.scrollTo(0, innerHeight);
    expect(page().scrollTop).toBe(0);
    expect(flowCanvasTop()).toBe(0);
  });
});
