/**
 * The projects page's preview card: the picture shrinks before it scrolls.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/preview-card-fits.test.jsx
 */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import "../src/styles/global.css";
import "../src/styles/LoginMode.css";

afterEach(cleanup);

const card = (textHeight) => {
  render(
    <aside
      className="project-preview"
      style={{ display: "block", width: 380, height: 500 }}
    >
      <div className="run-details">
        <div className="project-preview-image" />
        <div style={{ height: textHeight }} />
      </div>
    </aside>,
  );
  const panel = document.querySelector(".project-preview");
  return {
    picture: document.querySelector(".project-preview-image").offsetHeight,
    scrolls: panel.scrollHeight > panel.clientHeight,
  };
};

it("shrinks the picture for a long description, then scrolls", () => {
  const short = card(150);
  expect(short.picture).toBeGreaterThan(240); // 4:3, across the card
  expect(short.scrolls).toBe(false);
  cleanup();
  const long = card(300);
  expect(long.picture).toBeLessThan(190);
  expect(long.scrolls).toBe(false);
  cleanup();
  const veryLong = card(700);
  expect(veryLong.picture).toBe(80);
  expect(veryLong.scrolls).toBe(true);
});
