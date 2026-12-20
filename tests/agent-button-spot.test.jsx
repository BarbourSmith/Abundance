/**
 * The AI agent button ends the editor's column of side menus: a row under the
 * 3D view on an upright phone, a button on the left elsewhere. The expand
 * button is at the right of the 3D view.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/agent-button-spot.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "@vitest/browser/context";

import "../src/styles/global.css";
import { agentBridge } from "../src/agent/bridgeClient.js";
import LowerHalf from "../src/components/main-routes/lowerHalf.jsx";
import { AgentButton } from "../src/components/secondary/AgentBridge.jsx";
import PanelDock from "../src/components/secondary/PanelDock.jsx";
import { RenderingProvider } from "../src/contexts/index.js";
import { setViewExpanded } from "../src/hooks/useViewExpanded.js";
import { sideMenuSpot, TOP_BAR_HEIGHT } from "../src/js/editorLayout.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setViewExpanded(false);
});
const box = (element) => element.getBoundingClientRect();
const show = (height) =>
  render(
    <PanelDock height={height}>
      <AgentButton
        style={sideMenuSpot({ width: 844, height: 390 }, 5)}
        detailsSide="right"
      />
    </PanelDock>,
  );
function connect() {
  const state = {
    ...agentBridge.getState(),
    status: "connected",
    settings: { ...agentBridge.getState().settings, enabled: true },
  };
  vi.spyOn(agentBridge, "getState").mockReturnValue(state);
}

it.each([false, true])("is a row in the dock (connected: %s)", (connected) => {
  if (connected) connect();
  const opened = vi.fn();
  window.addEventListener("abundance-open-agent-dialog", opened);
  const { container } = show(200);
  const row = screen.getByRole("button", {
    name: connected ? "AI agent connected" : "Connect an AI agent",
  });
  expect(box(row).width).toBe(
    container.querySelector(".panel-dock-list").clientWidth,
  );
  expect(!!row.querySelector("[data-status=connected]")).toBe(connected);
  fireEvent.click(row);
  expect(opened).toHaveBeenCalledOnce();
  window.removeEventListener("abundance-open-agent-dialog", opened);
});

it("shows its status to the right of the column", () => {
  connect();
  const { container } = show(0);
  const button = screen.getByRole("button", { name: "AI agent connected" });
  expect(box(button).left).toBe(10);
  button.focus();
  const details = container.querySelector(".agent-button-details");
  expect(getComputedStyle(details).display).toBe("flex");
  expect(box(details).left).toBeGreaterThanOrEqual(box(button).right);
});

it.each([
  [1200, 760],
  [844, 390],
  [390, 760],
])(
  "has the expand button at the right of the view, %i x %i",
  async (width, height) => {
    await page.viewport(width, height);
    const dockHeight = width < 500 ? 200 : 0;
    render(
      <MemoryRouter>
        <RenderingProvider>
          <LowerHalf {...{ windowSize: { width, height }, dockHeight }} />
        </RenderingProvider>
      </MemoryRouter>,
    );
    const button = box(screen.getByRole("button", { name: "Expand 3D view" }));
    const viewRight = width === 844 ? 422 : width;
    expect(viewRight - button.right).toBeGreaterThan(0);
    expect(viewRight - button.right).toBeLessThan(30);

    // Expanded, it's in the window's top right corner
    fireEvent.click(screen.getByRole("button", { name: "Expand 3D view" }));
    const corner = box(document.querySelector(".expand-view-button"));
    expect(corner.top).toBe(TOP_BAR_HEIGHT + 8);
    expect(width - corner.right).toBeGreaterThan(0);
    expect(width - corner.right).toBeLessThan(30);
  },
);
