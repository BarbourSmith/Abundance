import { useSyncExternalStore } from "react";
import { isSideBySide } from "../js/editorLayout.js";

// The window's size, as if the on-screen keyboard weren't there. Some phone
// browsers make the window shorter for it, which would swap the layout while
// someone types, and don't always say when it's tall again.

// A keyboard is taller than this, the browser's own bars aren't
const KEYBOARD_MIN_HEIGHT = 120;
// Closing the keyboard can be reported a moment after the field loses focus
const TYPING_ENDS_AFTER_MS = 1000;

/**
 * The size to lay out for.
 * @param {object} last - The last one, { width, height, keyboard }: keyboard is
 *   true while the window is thought to be shorter because of it
 * @param {object} window - The size the browser gives, { width, height }
 * @param {boolean} typing - Whether the on-screen keyboard may be open
 */
export function withoutKeyboard(last, { width, height }, typing) {
  if (last && width === last.width && height < last.height) {
    const missing = last.height - height;
    if (typing || (last.keyboard && missing > KEYBOARD_MIN_HEIGHT)) {
      return last.keyboard ? last : { ...last, keyboard: true };
    }
  }
  if (last && !last.keyboard && width === last.width && height === last.height)
    return last;
  return { width, height, keyboard: false };
}

let size = null;
let leftFieldAt = -Infinity;
const listeners = new Set();

const inField = () =>
  !!document.activeElement?.matches(
    "input, textarea, select, [contenteditable=true]",
  );

function measure() {
  const hasKeyboard = window.matchMedia("(pointer: coarse)").matches;
  const typing =
    hasKeyboard &&
    (inField() || performance.now() - leftFieldAt < TYPING_ENDS_AFTER_MS);
  const before = size;
  size = withoutKeyboard(
    size,
    { width: window.innerWidth, height: window.innerHeight },
    typing,
  );

  const root = document.documentElement;
  root.toggleAttribute("data-side-by-side", isSideBySide(size));
  // While typing, the page ends above the keyboard. After that it's as tall as
  // the layout, even if the browser hasn't caught up (body in global.css).
  if (size.keyboard && !inField()) {
    root.style.setProperty("--page-height", `${size.height}px`);
  } else {
    root.style.removeProperty("--page-height");
  }
  if (size !== before) listeners.forEach((listener) => listener());
}

const onFocusOut = () => {
  leftFieldAt = performance.now();
  // Once the keyboard has slid away, in case no resize is reported
  setTimeout(() => listeners.size && measure(), 400);
  setTimeout(() => listeners.size && measure(), TYPING_ENDS_AFTER_MS + 100);
};

function subscribe(listener) {
  if (!listeners.size) {
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    document.addEventListener("focusin", measure);
    document.addEventListener("focusout", onFocusOut);
  }
  listeners.add(listener);
  measure();
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.removeEventListener("resize", measure);
    window.visualViewport?.removeEventListener("resize", measure);
    document.removeEventListener("focusin", measure);
    document.removeEventListener("focusout", onFocusOut);
    // The next page measures afresh
    size = null;
    document.documentElement.style.removeProperty("--page-height");
    document.documentElement.removeAttribute("data-side-by-side");
  };
}

/** The window's size now, { width, height }, without the keyboard */
export function getWindowSize() {
  if (!size) measure();
  return size;
}

/** The window's size, { width, height }, which the keyboard doesn't change */
export default function useWindowSize() {
  return useSyncExternalStore(subscribe, getWindowSize);
}
