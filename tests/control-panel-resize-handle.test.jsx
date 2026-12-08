import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import React from "react";
import { SimpleControlPanel } from "../src/components/secondary/SimpleControlPanel.jsx";

const nextFrame = () => new Promise(requestAnimationFrame);

/** One Gcode-style file row per sheet, each with download and send buttons. */
function fileRows(count) {
  const controls = {};
  for (let i = 1; i <= count; i++) {
    controls["file" + i] = {
      type: "fileRow",
      label: `stool-sheet-${i}.gcode`,
      onDownload: () => {},
      send: { title: `Send sheet ${i}`, onSend: () => {} },
    };
  }
  return controls;
}

/** The panel's scrolling list of controls. */
function controlList(container) {
  let el = container.querySelector(".file-row");
  while (el && getComputedStyle(el).overflowY !== "auto") el = el.parentElement;
  return el;
}

/**
 * Every Send button the list shows must take a click itself: the panel's
 * resize handle in the bottom-right corner must not be on top of it.
 */
function expectVisibleSendButtonsClickable(container) {
  const list = controlList(container);
  const listRect = list.getBoundingClientRect();
  const buttons = [
    ...container.querySelectorAll('button[aria-label^="Send "]'),
  ];
  const handle = [...container.querySelectorAll("div")].find(
    (el) => getComputedStyle(el).cursor === "nwse-resize",
  );
  const h = handle.getBoundingClientRect();
  let checked = 0;
  for (const button of buttons) {
    const r = button.getBoundingClientRect();
    // Only the part of the button the list shows can be clicked.
    const top = Math.max(r.top, listRect.top);
    const bottom = Math.min(r.bottom, listRect.bottom);
    if (bottom <= top) continue;
    const overlaps =
      r.left < h.right && r.right > h.left && top < h.bottom && bottom > h.top;
    expect(
      overlaps,
      button.getAttribute("aria-label") + " under the handle",
    ).toBe(false);
    checked++;
  }
  expect(checked).toBeGreaterThan(0);
}

describe("SimpleControlPanel resize handle", () => {
  afterEach(cleanup);

  it("leaves the last Send button clickable when the rows fit", async () => {
    const { container } = render(
      <SimpleControlPanel controls={fileRows(3)} maxHeight={600} />,
    );
    await act(nextFrame);
    expectVisibleSendButtonsClickable(container);
  });

  it("leaves Send buttons clickable when the list scrolls", async () => {
    const { container } = render(
      <SimpleControlPanel controls={fileRows(12)} maxHeight={300} />,
    );
    await act(nextFrame);
    const scroller = controlList(container);
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    for (const top of [0, scroller.scrollHeight / 2, scroller.scrollHeight]) {
      scroller.scrollTop = top;
      await act(nextFrame);
      expectVisibleSendButtonsClickable(container);
    }
  });
});
