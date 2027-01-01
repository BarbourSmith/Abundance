import React, { useEffect, useRef, useState } from "react";
import MenuIcon from "../icons/MenuIcons.jsx";

/**
 * A button in the top bar that opens a menu under it. Arrow keys, Home and End
 * move through the items; Escape closes it and returns to the button. Used
 * outside the top bar too, with a `className` for the button.
 * @prop {function} items - Returns the menu's entries, read each time it's
 *   drawn: { label, icon, onClick, external?, danger?, disabled?, title?, key? }, or
 *   { heading } for a label above the entries that follow it. Labels that may
 *   repeat need a `key`.
 */
export default function BarMenu({
  id,
  label,
  items,
  className = "top-bar-button",
  children,
}) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const button = useRef(null);
  const menu = useRef(null);

  const entries = () => [
    ...menu.current.querySelectorAll("[role=menuitem]:not(:disabled)"),
  ];

  useEffect(() => {
    if (!open) return;
    entries()[0]?.focus();
    const closeOutside = (e) => {
      if (!root.current.contains(e.target)) setOpen(false);
    };
    // Capture: the flow canvas and 3D view may stop these events
    document.addEventListener("pointerdown", closeOutside, true);
    return () =>
      document.removeEventListener("pointerdown", closeOutside, true);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current.focus();
  };

  const onKeyDown = (e) => {
    if (e.ctrlKey || e.metaKey) return;
    // The editor sends plain keys to the open panel
    e.stopPropagation();
    if (!open) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") return close();
    if (e.key === "Tab") return setOpen(false);
    const list = entries();
    const at = list.indexOf(document.activeElement);
    const next = {
      ArrowDown: (at + 1) % list.length,
      ArrowUp: (at - 1 + list.length) % list.length,
      Home: 0,
      End: list.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    list[next]?.focus();
  };

  return (
    <div className="bar-menu" ref={root} onKeyDown={onKeyDown}>
      <button
        ref={button}
        id={id}
        type="button"
        className={className}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {children}
      </button>
      {open && (
        <div
          ref={menu}
          className="bar-menu-list"
          role="menu"
          aria-label={label}
        >
          {items().map((item) =>
            item.heading ? (
              <div
                key={item.heading}
                className="bar-menu-heading"
                role="presentation"
              >
                {item.heading}
              </div>
            ) : (
              <button
                key={item.key ?? item.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={item.danger ? "is-danger" : undefined}
                disabled={item.disabled}
                onClick={() => {
                  close();
                  item.onClick();
                }}
              >
                <MenuIcon name={item.icon} size={16} />
                <span title={item.title}>{item.label}</span>
                {item.external && <MenuIcon name="external" size={14} />}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
