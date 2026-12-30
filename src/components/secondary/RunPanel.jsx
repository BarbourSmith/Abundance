import React, { useRef } from "react";
import "../../styles/RunPanel.css";

const TABS = [
  ["see", "See it"],
  ["change", "Change it"],
  ["make", "Make it"],
];

/**
 * Run mode's panel beside the 3D view, or under it on a phone: tabs for seeing
 * the project, changing its parameters and making it.
 * @prop {"see"|"change"|"make"} view, {function} setView - The open tab
 * @prop {{stacked: boolean, panel: object}} panes - From runModePanes
 * @prop {boolean} hidden
 * @prop {React.ReactNode} children - What the open tab shows
 */
export default function RunPanel({ view, setView, panes, hidden, children }) {
  const tabsRef = useRef(null);
  const { width, height } = panes.panel;

  const onKeyDown = (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const from = TABS.findIndex(([tab]) => tab === view);
    const to = (from + step + TABS.length) % TABS.length;
    setView(TABS[to][0]);
    tabsRef.current.children[to].focus();
  };

  return (
    <aside
      className={panes.stacked ? "run-panel is-stacked" : "run-panel"}
      style={panes.stacked ? { width, height } : { width }}
      hidden={hidden}
      aria-label="About this project"
    >
      <div className="run-panel-bubble">
        <div
          ref={tabsRef}
          className="run-tabs"
          role="tablist"
          aria-label="What to do with this project"
          onKeyDown={onKeyDown}
        >
          {TABS.map(([tab, label]) => (
            <button
              key={tab}
              id={`run-tab-${tab}`}
              type="button"
              role="tab"
              aria-selected={view === tab}
              aria-controls="run-tab-content"
              tabIndex={view === tab ? 0 : -1}
              onClick={() => setView(tab)}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          key={view}
          id="run-tab-content"
          className="run-panel-body"
          role="tabpanel"
          aria-labelledby={`run-tab-${view}`}
        >
          {children}
        </div>
      </div>
    </aside>
  );
}
