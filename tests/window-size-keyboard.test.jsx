/**
 * Some phone browsers make the window shorter for the on-screen keyboard, and
 * don't always say when it's tall again. The editor keeps its layout.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/window-size-keyboard.test.jsx
 */
import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../src/styles/global.css";
import PanelDock from "../src/components/secondary/PanelDock.jsx";
import useWindowSize, { withoutKeyboard } from "../src/hooks/useWindowSize.js";
import { panelDockHeight } from "../src/js/editorLayout.js";

describe("withoutKeyboard", () => {
  const full = { width: 393, height: 650, keyboard: false };
  const open = { ...full, keyboard: true };
  const at = (width, height) => ({ width, height });

  it("keeps the height while typing, until it's back", () => {
    expect(withoutKeyboard(full, at(393, 395), true)).toEqual(open);
    expect(withoutKeyboard(open, at(393, 395), false)).toBe(open);
    expect(withoutKeyboard(open, at(393, 650), false)).toEqual(full);
    // The browser's own bars came back meanwhile
    expect(withoutKeyboard(open, at(393, 600), false).height).toBe(600);
  });
  it("follows turning the phone, and a window made shorter", () => {
    expect(withoutKeyboard(open, at(750, 330), true).height).toBe(330);
    expect(withoutKeyboard(full, at(393, 395), false).height).toBe(395);
    expect(withoutKeyboard(full, at(393, 700), true).height).toBe(700);
  });
});

describe("the editor's layout", () => {
  let touch;
  const setWindow = (width, height) =>
    act(() => {
      vi.spyOn(window, "innerWidth", "get").mockReturnValue(width);
      vi.spyOn(window, "innerHeight", "get").mockReturnValue(height);
      window.dispatchEvent(new Event("resize"));
    });
  function Editor() {
    const size = useWindowSize();
    return (
      <>
        <PanelDock height={panelDockHeight(size)}>
          <input aria-label="Diameter" />
        </PanelDock>
        <p data-testid="size">{`${size.width}x${size.height}`}</p>
      </>
    );
  }
  const root = document.documentElement;

  beforeEach(() => {
    touch = true;
    vi.spyOn(window, "matchMedia").mockImplementation(() => ({
      matches: touch,
    }));
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("stays when the keyboard opens, and when the browser doesn't say it closed", () => {
    setWindow(393, 650);
    const { container, getByLabelText, getByTestId } = render(<Editor />);
    const field = getByLabelText("Diameter");
    act(() => field.focus());
    setWindow(393, 300); // wider than tall, like a phone on its side
    expect(container.querySelector(".panel-dock")).toBeTruthy();
    expect(getByTestId("size").textContent).toBe("393x650");
    expect(root.hasAttribute("data-side-by-side")).toBe(false);
    // The page ends above the keyboard, so the field isn't under it
    expect(root.style.getPropertyValue("--page-height")).toBe("");

    act(() => field.blur());
    act(() => vi.advanceTimersByTime(5000));
    setWindow(393, 300);
    expect(container.querySelector(".panel-dock")).toBeTruthy();
    expect(root.style.getPropertyValue("--page-height")).toBe("650px");

    setWindow(393, 650);
    expect(root.style.getPropertyValue("--page-height")).toBe("");
  });

  it("changes when the phone is turned, also while typing", () => {
    setWindow(393, 650);
    const { container, getByLabelText, unmount } = render(<Editor />);
    act(() => getByLabelText("Diameter").focus());
    setWindow(750, 180);
    expect(container.querySelector(".panel-dock")).toBeNull();
    expect(root.hasAttribute("data-side-by-side")).toBe(true);
    unmount();
    expect(root.hasAttribute("data-side-by-side")).toBe(false);
  });

  it("follows a computer's window while typing", () => {
    touch = false;
    setWindow(1200, 800);
    const { getByLabelText, getByTestId } = render(<Editor />);
    act(() => getByLabelText("Diameter").focus());
    setWindow(1200, 500);
    expect(getByTestId("size").textContent).toBe("1200x500");
    fireEvent.blur(getByLabelText("Diameter"));
  });
});
