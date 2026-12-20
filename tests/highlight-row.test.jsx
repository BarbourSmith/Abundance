/**
 * A panel row that shows its part in the 3D view when pointed at.
 */
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import HighlightRow from "../src/components/secondary/HighlightRow.jsx";

let container, rerender;
beforeEach(() => {
  ({ container, rerender } = render(<div />));
});
afterEach(cleanup);

const draw = (rows) =>
  rerender(
    rows.map(([id, onHighlight]) => (
      <HighlightRow key={id} id={id} onHighlight={onHighlight}>
        <span>{id}</span>
        <label>
          <input type="checkbox" />
        </label>
      </HighlightRow>
    )),
  );
const send = (selector, type, pointerType) =>
  act(() => {
    container
      .querySelector(selector)
      .dispatchEvent(new PointerEvent(type, { pointerType, bubbles: true }));
  });
const press = (selector, pointerType) => {
  send(selector, "pointerdown", pointerType);
  act(() => container.querySelector(selector).click());
};

it("is on while the mouse is over it, whatever is clicked", () => {
  const on = vi.fn();
  draw([["a", on]]);
  send("#a", "pointerover", "mouse");
  press("#a span", "mouse");
  press("#a input", "mouse");
  expect(on.mock.calls).toEqual([[true]]);
  expect(container.querySelector("#a").className).toContain("is-shown");
  send("#a", "pointerout", "mouse");
  expect(on.mock.calls).toEqual([[true], [false]]);
  expect(container.querySelector("#a").className).not.toContain("is-shown");
});

it("turns on and off with taps, one row at a time", () => {
  const a = vi.fn();
  const b = vi.fn();
  draw([
    ["a", a],
    ["b", b],
  ]);
  press("#a input", "touch");
  expect(a).not.toHaveBeenCalled();
  press("#a span", "touch");
  press("#b span", "touch");
  expect(a.mock.calls).toEqual([[true], [false]]);
  press("#b span", "touch");
  expect(b.mock.calls).toEqual([[true], [false]]);
});

it("turns off when the row goes away", () => {
  const on = vi.fn();
  draw([["a", on]]);
  send("#a", "pointerover", "mouse");
  draw([]);
  expect(on.mock.calls).toEqual([[true], [false]]);
});
