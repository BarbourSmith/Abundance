/**
 * The Getting started tab: pick something to start with, and see it.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/getting-started.test.jsx
 */
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { page } from "@vitest/browser/context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../src/styles/global.css";
import GettingStartedShowcase from "../src/components/main-routes/GettingStartedShowcase.jsx";
import {
  AI_AGENT_START,
  TUTORIALS,
  VIDEOS,
} from "../src/js/gettingStartedItems.js";

const onClick = vi.fn();
const show = () =>
  render(
    <GettingStartedShowcase
      start={[...TUTORIALS.map((t) => ({ ...t, onClick })), AI_AGENT_START]}
      videos={VIDEOS}
      help={[{ label: "FAQ", about: "Quick answers", onClick }]}
    />,
  );
const option = (name) => screen.getByRole("button", { name });
const stage = () => document.querySelector(".start-here-stage");

beforeEach(() => page.viewport(1200, 760));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  onClick.mockReset();
});

it("shows building with an AI agent, and leads to its guide", () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  show();
  fireEvent.click(option(/^Build with an AI agent/));
  expect(stage().querySelector("video").src).toContain("/videos/ai_small.mp4");
  expect(stage().textContent).toContain("Build with an AI agent");
  fireEvent.click(option("See how to connect"));
  expect(open).toHaveBeenCalledWith(
    "/user-guide#working-with-an-ai-agent",
    "_blank",
  );
});

it("shows the tutorial the pointer rests on, and starts it", async () => {
  show();
  // Only passing over this one
  fireEvent.mouseMove(option(/^Assemblies/));
  fireEvent.mouseLeave(option(/^Assemblies/));
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(stage().textContent).toContain("Canvas Basics");

  fireEvent.mouseMove(option(/^Input Atoms/));
  await waitFor(() => expect(stage().textContent).toContain("Input Atoms"));
  expect(onClick).not.toHaveBeenCalled();
  fireEvent.click(option("Start tutorial"));
  expect(onClick).toHaveBeenCalledOnce();
});

it("leaves the tutorials out on a phone", async () => {
  await page.viewport(393, 750);
  show();
  expect(screen.queryByText("Canvas Basics")).toBeNull();
  expect(stage().querySelector("video").src).toContain("/videos/ai_small.mp4");
});
