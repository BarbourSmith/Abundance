/**
 * The editor's panel: beside the 3D view, which makes room for it, or under it
 * on an upright phone.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/editor-panel.test.jsx
 */
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

import "../src/styles/global.css";
import FlowCanvas from "../src/components/main-routes/flowCanvas.jsx";
import LowerHalf from "../src/components/main-routes/lowerHalf.jsx";
import EditorPanel from "../src/components/secondary/EditorPanel.jsx";
import EditorViewButtons from "../src/components/secondary/EditorViewButtons.jsx";
import { forkStatusText } from "../src/components/secondary/ForkStatusLine.jsx";
import ShownParts from "../src/components/secondary/ShownParts.jsx";
import { RenderingProvider } from "../src/contexts/index.js";
import { useEditorPanel } from "../src/hooks/useEditorPanel.js";
import { setViewExpanded } from "../src/hooks/useViewExpanded.js";
import { panelDockHeight, TOP_BAR_HEIGHT } from "../src/js/editorLayout.js";

afterEach(() => {
  cleanup();
  setViewExpanded(false);
});
const box = (element) => element.getBoundingClientRect();
const DESKTOP = { width: 1200, height: 800 };
const PHONE = { width: 390, height: 700 };

function Editor({ windowSize, menu = "params" }) {
  const [expandedMenu, setExpandedMenu] = useState(menu);
  const dockHeight = panelDockHeight(windowSize);
  const panel = useEditorPanel(
    windowSize,
    dockHeight,
    expandedMenu,
    setExpandedMenu,
  );
  return (
    <>
      <div style={{ height: TOP_BAR_HEIGHT }} />
      <EditorPanel {...{ panel, setExpandedMenu, activeAtom: { name: "Leg" } }}>
        Showing {panel.tab}
      </EditorPanel>
      <EditorViewButtons {...{ panel, dockHeight }} canSetThumbnail />
      <FlowCanvas
        {...{ windowSize, dockHeight, topInset: TOP_BAR_HEIGHT }}
        panelWidth={panel.pane.taken}
        setActiveAtom={() => {}}
      />
      <LowerHalf
        {...{ windowSize, dockHeight }}
        panelWidth={panel.pane.taken}
      />
    </>
  );
}
const show = (props) =>
  render(
    <MemoryRouter>
      <RenderingProvider>
        <Editor {...props} />
      </RenderingProvider>
    </MemoryRouter>,
  );
const view = () => box(document.querySelector("#threeDView"));
const panelBox = () => box(document.querySelector(".editor-panel"));
const press = (name) => fireEvent.click(screen.getByRole("button", { name }));

it("is as tall as the 3D view and ends where that starts", () => {
  show({ windowSize: DESKTOP });
  expect(panelBox().height).toBeCloseTo(view().height, 0);
  expect(panelBox().left).toBe(0);
  expect(panelBox().right).toBeCloseTo(view().left, 0);
  expect(view().right).toBeCloseTo(DESKTOP.width, 0);
});

it("gives the 3D view its room when hidden, and comes back as it was", () => {
  show({ windowSize: DESKTOP });
  fireEvent.click(screen.getByRole("tab", { name: "Parts List" }));
  press("Hide panel");
  expect(view().width).toBe(DESKTOP.width);
  expect(document.querySelector(".editor-panel").hidden).toBe(true);
  press("Show panel");
  expect(screen.getByText("Showing bom")).toBeTruthy();
});

it("has its button level with the expand button, either way", () => {
  show({ windowSize: DESKTOP });
  for (const name of ["Hide panel", "Show panel"]) {
    const toggle = screen.getByRole("button", { name });
    const expand = screen.getByRole("button", { name: "Expand 3D view" });
    expect(box(toggle).top).toBe(box(expand).top);
    expect(box(toggle).height).toBe(box(expand).height);
    expect(getComputedStyle(toggle).opacity).toBe(
      getComputedStyle(expand).opacity,
    );
    expect(box(toggle).left).toBeGreaterThanOrEqual(view().left);
    fireEvent.click(toggle);
  }
});

it("is under the 3D view on an upright phone, and always there", () => {
  show({ windowSize: PHONE, menu: "none" });
  expect(screen.getByText("Showing params")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Hide panel" })).toBeNull();
  const dockHeight = panelDockHeight(PHONE);
  const canvas = box(document.querySelector("#flow-canvas"));
  expect(canvas.height).toBeGreaterThan(180);
  expect(view().top).toBeCloseTo(canvas.bottom, 0);
  expect(view().bottom).toBeCloseTo(PHONE.height - dockHeight, 0);
  expect(panelBox().width).toBe(PHONE.width);
  press("Expand 3D view");
  expect(view().top).toBeCloseTo(TOP_BAR_HEIGHT, 0);
  expect(view().bottom).toBeCloseTo(PHONE.height - dockHeight, 0);
});

it.each([
  [568, 320],
  [667, 375],
  [844, 390],
  [932, 430],
])(
  "gives panel, 3D view and canvas a column each, %i x %i",
  (width, height) => {
    show({ windowSize: { width, height } });
    const canvas = () => box(document.querySelector(".flow-canvas-scroller"));
    expect(panelBox().left).toBe(0);
    expect(view().left).toBeCloseTo(panelBox().right, 0);
    expect(canvas().left).toBeCloseTo(view().right, 0);
    expect(canvas().right).toBeCloseTo(width, 0);
    expect(Math.abs(view().width - canvas().width)).toBeLessThanOrEqual(1);
    // The two buttons at its corners don't meet
    expect(view().width).toBeGreaterThan(140);

    press("Hide panel");
    expect(view().left).toBe(0);
    expect(view().width).toBe(Math.ceil(width / 2));
    expect(canvas().left).toBe(Math.ceil(width / 2));
  },
);

it("has the molecule search in place of the tabs", () => {
  show({ windowSize: DESKTOP, menu: "git-search" });
  expect(screen.queryByRole("tab")).toBeNull();
  press("Close the search");
  expect(screen.getByRole("tab", { name: "Leg" }).ariaSelected).toBe("true");
});

it("is only under the view in upright, narrow windows", () => {
  expect(panelDockHeight({ width: 390, height: 760 })).toBeGreaterThan(150);
  expect(panelDockHeight({ width: 760, height: 390 })).toBe(0);
  expect(panelDockHeight({ width: 1300, height: 800 })).toBe(0);
});

it("says how a copy compares with its original", () => {
  const text = (aheadBy, behindBy) =>
    forkStatusText({ status: { aheadBy, behindBy } });
  expect(text(1, 0)).toBe("1 save ahead");
  expect(text(3, 2)).toBe("3 saves ahead, 2 behind");
  expect(text(0, 0)).toBe("Same as the original");
  expect(forkStatusText({ error: new Error() })).toMatch(/Couldn't compare/);
});

it("greys out a part hidden by its tag, and folds a group", () => {
  render(
    <ShownParts
      viewFilter={{
        list: {
          parts: ["part:Leg"],
          tags: ["Glued"],
          shapes: [["part:Leg", "Glued"]],
        },
        filter: { hidden: new Set(["Glued"]), only: null },
        setFilter: () => {},
      }}
    />,
  );
  const eye = (name) => screen.getByRole("button", { name: `Show ${name}` });
  expect(eye("Leg").disabled).toBe(true);
  expect(eye("Glued").disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Parts" }));
  expect(screen.queryByText("Leg")).toBe(null);
});
