/**
 * The landing page's headline: which words show, and when the logo turns.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/landing-headline.test.jsx
 */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LandingHeadline from "../src/components/secondary/LandingHeadline.jsx";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const words = () =>
  document
    .querySelector(".landing-words > .is-shown")
    .textContent.replace("®", "")
    .trim();
const turned = () =>
  document.querySelector(".landing-logo > div").style.transform;

it("goes through the words in order, turning the logo each time", () => {
  render(<LandingHeadline />);
  const seen = [];
  for (let i = 0; i < 4; i++) {
    seen.push(words());
    expect(turned()).toBe(`rotateY(${i * 360}deg)`);
    act(() => vi.advanceTimersToNextTimer());
  }
  expect(seen).toEqual([
    "Abundance",
    "Design it. Share it. Make it.",
    "Free CAD for things you will actually build.",
    "Abundance",
  ]);
});

it("gives screen readers one heading that doesn't change", () => {
  render(<LandingHeadline />);
  const name =
    "Abundance. Design it. Share it. Make it. Free CAD for things you will actually build.";
  expect(screen.getByRole("heading", { name })).toBeTruthy();
  act(() => vi.advanceTimersToNextTimer());
  expect(screen.getByRole("heading", { name })).toBeTruthy();
});
