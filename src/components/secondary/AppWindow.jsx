import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import MenuIcon from "../icons/MenuIcons.jsx";
import { useTopBarSlot } from "../../contexts/TopBarContext.jsx";

import "../../styles/TopBar.css";
import "../../styles/AppWindow.css";

/**
 * A window over the page, with a title bar and a close button. Escape closes
 * it. It leaves the editor's top bar uncovered.
 * @prop {boolean} single - One column sized to its contents, with no sections
 *   down the side
 * @prop {boolean} compact - A smaller `single`, for a question or one field,
 *   which doesn't fill a phone's screen
 */
export default function AppWindow({
  id,
  title,
  onClose,
  single,
  compact,
  children,
}) {
  const hasTopBar = !!useTopBarSlot();
  const panel = useRef(null);

  // Focus moves into the window, then back to the button that opened it
  useEffect(() => {
    const opener = document.activeElement;
    (panel.current.querySelector("[data-autofocus]") ?? panel.current).focus();
    return () => opener?.focus?.();
  }, []);

  // A focused button that's disabled while it works drops the focus, and the
  // window would stop hearing Escape
  useEffect(() => {
    const focused = document.activeElement;
    if (focused === document.body || focused?.disabled) panel.current.focus();
  });

  return createPortal(
    <div className={`app-window-overlay${hasTopBar ? " has-top-bar" : ""}`}>
      <div
        ref={panel}
        id={id}
        className={
          "app-window" +
          (single || compact ? " app-window-single" : "") +
          (compact ? " app-window-compact" : "")
        }
        role="dialog"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        onKeyDown={(event) => {
          // The editor's shortcuts listen on the window, and would act on
          // what's behind. Nor should the browser save the page.
          event.stopPropagation();
          if ((event.ctrlKey || event.metaKey) && event.key === "s") {
            event.preventDefault();
          }
          // An open list inside handles its own Escape
          if (event.key === "Escape" && !event.defaultPrevented) onClose();
        }}
      >
        <div className="app-window-head">
          <h2 id={`${id}-title`}>{title}</h2>
          <button
            type="button"
            className="top-bar-button"
            aria-label={`Close ${title}`}
            title="Close"
            onClick={onClose}
          >
            <MenuIcon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** A field's name and hint, with its control beside it, or below if `stacked`. */
export function Row({ label, htmlFor, hint, hintId, stacked, children }) {
  return (
    <div className={`app-window-row${stacked ? " is-stacked" : ""}`}>
      <div className="app-window-label">
        {htmlFor ? (
          <label htmlFor={htmlFor}>{label}</label>
        ) : (
          <span>{label}</span>
        )}
        {hint && <small id={hintId}>{hint}</small>}
      </div>
      <div className="app-window-value">{children}</div>
    </div>
  );
}

/** Props that give a react-select field the window's look. */
export const tagSelectProps = {
  unstyled: true,
  menuPosition: "fixed",
  menuPlacement: "auto",
  className: "app-window-tags",
  classNamePrefix: "app-window-tags",
};
