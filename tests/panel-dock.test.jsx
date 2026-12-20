/**
 * On an upright phone the side menus stack under the 3D view as sections that
 * open and close, so nothing covers the model. Elsewhere they float.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/panel-dock.test.jsx
 */
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";

import "../src/styles/global.css";
import FlowCanvas from "../src/components/main-routes/flowCanvas.jsx";
import LowerHalf from "../src/components/main-routes/lowerHalf.jsx";
import PanelDock from "../src/components/secondary/PanelDock.jsx";
import { SimpleControlPanel } from "../src/components/secondary/SimpleControlPanel.jsx";
import { RenderingProvider } from "../src/contexts/index.js";
import { panelDockHeight, TOP_BAR_HEIGHT } from "../src/js/editorLayout.js";

afterEach(cleanup);
const box = (element) => element.getBoundingClientRect();
const NOTES = Object.fromEntries(
  Array.from({ length: 12 }, (_, i) => [
    `n${i}`,
    { type: "note", value: `Note ${i}` },
  ]),
);

function Menus({ height, maxHeight = 340 }) {
  const [open, setOpen] = useState("First");
  return (
    <PanelDock height={height}>
      {["First", "Second"].map((title, row) => (
        <SimpleControlPanel
          key={title}
          id={title}
          title={title}
          controls={NOTES}
          position={{ top: 100 + row * 45, left: 10 }}
          initialCollapsed
          maxHeight={maxHeight}
          contentCollapsed={open !== title}
          setContentCollapsed={() => setOpen(title)}
          closeMenu={() => setOpen("none")}
        />
      ))}
    </PanelDock>
  );
}
const header = (name) => screen.getByRole("button", { name });

it("is only for upright phones and other narrow windows", () => {
  expect(panelDockHeight({ width: 390, height: 760 })).toBeGreaterThan(150);
  expect(panelDockHeight({ width: 760, height: 390 })).toBe(0);
  expect(panelDockHeight({ width: 1300, height: 800 })).toBe(0);
});

it("stacks the menus, one open at a time, and scrolls them together", async () => {
  const { container } = render(<Menus height={200} />);
  const list = container.querySelector(".panel-dock-list");
  expect(box(list).bottom).toBeCloseTo(box(document.body).bottom, 0);
  expect(header("First").getAttribute("aria-expanded")).toBe("true");
  expect(box(header("First")).width).toBe(list.clientWidth);
  expect(screen.getAllByText("Note 3")).toHaveLength(1);

  // More below than fits: the arrow scrolls to it
  fireEvent.click(await screen.findByLabelText("Scroll down for more"));
  await expect.poll(() => list.scrollTop).toBeGreaterThan(0);

  fireEvent.click(header("Second"));
  expect(header("First").getAttribute("aria-expanded")).toBe("false");
  expect(box(header("Second")).top).toBeCloseTo(box(list).top, 0);
  fireEvent.click(header("Second"));
  expect(screen.queryByText("Note 3")).toBeNull();
});

it("keeps the open menu when the phone is turned", () => {
  const { container, rerender } = render(<Menus height={200} />);
  fireEvent.click(header("Second"));
  rerender(<Menus height={0} />);
  expect(container.querySelector(".panel-dock")).toBeNull();
  expect(box(container.querySelector("#Second")).left).toBe(10);
  expect(screen.getByText("Note 3").closest("#Second")).toBeTruthy();
  expect(container.querySelector("#First.scp--collapsed")).toBeTruthy();

  rerender(<Menus height={0} maxHeight={150} />);
  expect(box(container.querySelector("#Second")).height).toBeLessThan(155);
});

it("leaves the canvas and the 3D view the rest of the window", () => {
  const windowSize = { width: 390, height: 700 };
  const dockHeight = panelDockHeight(windowSize);
  render(
    <MemoryRouter>
      <RenderingProvider>
        <div style={{ height: TOP_BAR_HEIGHT }} />
        <FlowCanvas
          {...{ windowSize, dockHeight, topInset: TOP_BAR_HEIGHT }}
          setActiveAtom={() => {}}
        />
        <LowerHalf {...{ windowSize, dockHeight }} />
      </RenderingProvider>
    </MemoryRouter>,
  );
  const view = () => box(document.querySelector("#threeDView"));
  const canvas = box(document.querySelector("#flow-canvas"));
  expect(canvas.height).toBeGreaterThan(180);
  expect(view().top).toBeCloseTo(canvas.bottom, 0);
  expect(view().bottom).toBeCloseTo(700 - dockHeight, 0);
  fireEvent.click(header("Expand 3D view"));
  expect(view().top).toBeCloseTo(TOP_BAR_HEIGHT, 0);
  expect(view().bottom).toBeCloseTo(700 - dockHeight, 0);
});
