/**
 * The AI agent button is in the top bar and shows the connection's status. The
 * expand button is at the right of the 3D view.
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
import { RenderingProvider } from "../src/contexts/index.js";
import { setViewExpanded } from "../src/hooks/useViewExpanded.js";
import { TOP_BAR_HEIGHT } from "../src/js/editorLayout.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setViewExpanded(false);
});
const box = (element) => element.getBoundingClientRect();
function connect() {
  const state = {
    ...agentBridge.getState(),
    status: "connected",
    settings: { ...agentBridge.getState().settings, enabled: true },
  };
  vi.spyOn(agentBridge, "getState").mockReturnValue(state);
}

it.each([false, true])("opens the dialog (connected: %s)", (connected) => {
  if (connected) connect();
  const opened = vi.fn();
  window.addEventListener("abundance-open-agent-dialog", opened);
  render(<AgentButton />);
  const button = screen.getByRole("button", {
    name: connected ? "AI agent connected" : "Connect an AI agent",
  });
  expect(!!button.querySelector("[data-status=connected]")).toBe(connected);
  fireEvent.click(button);
  expect(opened).toHaveBeenCalledOnce();
  window.removeEventListener("abundance-open-agent-dialog", opened);
});

it("shows its status under it", () => {
  connect();
  const { container } = render(<AgentButton />);
  const button = screen.getByRole("button", { name: "AI agent connected" });
  button.focus();
  const details = container.querySelector(".agent-button-details");
  expect(getComputedStyle(details).display).toBe("flex");
  expect(box(details).top).toBeGreaterThanOrEqual(box(button).bottom);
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
