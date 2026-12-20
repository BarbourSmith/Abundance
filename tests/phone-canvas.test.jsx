/**
 * On a phone the flow canvas keeps a laptop's proportions and scrolls
 * sideways, so atoms don't crowd together. The 3D view has a button that
 * covers the canvas with it.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/phone-canvas.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

import "../src/styles/global.css";
import FlowCanvas from "../src/components/main-routes/flowCanvas.jsx";
import LowerHalf from "../src/components/main-routes/lowerHalf.jsx";
import { RenderingProvider } from "../src/contexts/index.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { TOP_BAR_HEIGHT } from "../src/js/editorLayout.js";

const setExpandedMenu = vi.fn();
const editor = (width, height = innerHeight) =>
  render(
    <MemoryRouter>
      <RenderingProvider>
        <div style={{ height: TOP_BAR_HEIGHT }} />
        <FlowCanvas
          windowSize={{ width, height }}
          topInset={TOP_BAR_HEIGHT}
          setActiveAtom={() => {}}
          setExpandedMenu={setExpandedMenu}
          shortCuts={{}}
        />
        <LowerHalf windowSize={{ width, height }} />
      </RenderingProvider>
    </MemoryRouter>,
  );
afterEach(() => {
  cleanup();
  GlobalVariables.currentMolecule = null;
  vi.clearAllMocks();
});

const canvas = () => document.querySelector("#flow-canvas");
const scroller = () => document.querySelector(".flow-canvas-scroller");
const molecule = (nodes = []) => ({
  nodesOnTheScreen: nodes,
  sendToRender() {},
  clickUp() {},
});
/** An atom that's picked up wherever it's touched. */
const atom = () => ({
  update() {},
  clickDown() {
    this.isMoving = true;
    return this;
  },
  clickUp() {
    this.isMoving = false;
  },
  mouseMove: vi.fn(),
});
const touch = (x) => ({
  touches: [
    new Touch({ identifier: 1, target: canvas(), clientX: x, clientY: 100 }),
  ],
});
// Longer than the canvas goes without redrawing
const frames = () => new Promise((resolve) => setTimeout(resolve, 400));

it("is wider than a phone, by its height, and as wide as a bigger window", () => {
  editor(320);
  expect(scroller().clientWidth).toBe(320);
  expect(canvas().width / canvas().height).toBeCloseTo(3.5, 1);
  cleanup();
  editor(1000);
  expect(canvas().width).toBe(1000);
});

it("goes beside the 3D view on a phone on its side", () => {
  editor(800, 380);
  const box = (element) => element.getBoundingClientRect();
  const view = () => box(document.querySelector("#threeDView"));
  expect(box(scroller()).width).toBe(400);
  expect(box(scroller()).bottom).toBeCloseTo(380, 0);
  expect(canvas().width / canvas().height).toBeCloseTo(3.5, 1);
  expect(box(scroller()).left).toBe(400);
  expect(view().left).toBe(0);
  expect(view().width).toBe(400);
  expect(view().top).toBe(TOP_BAR_HEIGHT);
  expect(view().bottom).toBeCloseTo(380, 0);

  fireEvent.click(screen.getByRole("button", { name: "Expand 3D view" }));
  expect(view().width).toBe(800);
});

it("scrolls with a finger on the background, without opening a panel", () => {
  editor(320);
  GlobalVariables.currentMolecule = molecule();
  fireEvent.touchStart(canvas(), touch(100));
  expect(fireEvent.touchMove(canvas(), touch(60))).toBe(true);
  expect(setExpandedMenu).not.toHaveBeenCalled();
  // What a tap sends next
  fireEvent.mouseDown(canvas());
  expect(setExpandedMenu).toHaveBeenCalledWith("params");
});

it("drags an atom instead of scrolling, and scrolls at the edge", async () => {
  editor(320);
  const node = atom();
  GlobalVariables.currentMolecule = molecule([node]);
  fireEvent.touchStart(canvas(), touch(100));
  expect(fireEvent.touchMove(canvas(), touch(150))).toBe(false);
  await frames();
  expect(scroller().scrollLeft).toBe(0);

  fireEvent.touchMove(canvas(), touch(315));
  await frames();
  expect(scroller().scrollLeft).toBeGreaterThan(0);
  expect(node.mouseMove.mock.lastCall[0]).toBeCloseTo(
    315 + scroller().scrollLeft,
    0,
  );

  fireEvent.touchEnd(canvas(), { changedTouches: touch(315).touches });
  const left = scroller().scrollLeft;
  await frames();
  expect(scroller().scrollLeft).toBe(left);
});

it("opens a molecule at its start, and comes back to where it was", async () => {
  editor(320);
  const [outer, inner] = [molecule(), molecule()];
  GlobalVariables.currentMolecule = outer;
  await frames();
  scroller().scrollLeft = 120;
  GlobalVariables.currentMolecule = inner;
  await frames();
  expect(scroller().scrollLeft).toBe(0);
  GlobalVariables.currentMolecule = outer;
  await frames();
  expect(scroller().scrollLeft).toBe(120);
});

it("stays scrolled while the 3D view covers it", async () => {
  editor(320);
  await frames();
  scroller().scrollLeft = 150;
  fireEvent.click(screen.getByRole("button", { name: "Expand 3D view" }));
  await frames();
  fireEvent.click(screen.getByRole("button", { name: "Show the canvas" }));
  await frames();
  expect(scroller().scrollLeft).toBe(150);
});

it("covers the canvas with the 3D view, and the next project shows both", () => {
  editor(1000);
  const view = () =>
    document.querySelector("#threeDView").getBoundingClientRect();
  const before = view().height;
  const atomY = GlobalVariables.heightToPixels(0.7);
  fireEvent.click(screen.getByRole("button", { name: "Expand 3D view" }));
  expect(view().top).toBeCloseTo(TOP_BAR_HEIGHT, 0);
  expect(view().bottom).toBeCloseTo(innerHeight, 0);
  expect(GlobalVariables.heightToPixels(0.7)).toBe(atomY);
  fireEvent.click(screen.getByRole("button", { name: "Show the canvas" }));
  expect(view().height).toBe(before);
  fireEvent.click(screen.getByRole("button", { name: "Expand 3D view" }));
  cleanup();
  editor(1000);
  expect(screen.getByRole("button", { name: "Expand 3D view" })).toBeTruthy();
});
