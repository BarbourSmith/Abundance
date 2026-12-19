import React, { useRef } from "react";
import useMoreBelow from "../../hooks/useMoreBelow.js";
import { CaretDownIcon, PanelDockContext } from "./SimpleControlPanel.jsx";
import "../../styles/PanelDock.css";

/**
 * Holds the editor's side menus. On an upright phone they stack under the 3D
 * view as sections that open and close, and scroll together. Elsewhere they
 * float over the 3D view, where their position says.
 * @param {number} height - Of the place under the 3D view, 0 if there's none
 */
export default function PanelDock({ height, children }) {
  const listRef = useRef(null);
  const [moreBelow, scrollDown] = useMoreBelow(listRef);
  const docked = height > 0;

  // The same elements either way, so turning the phone keeps the menus' state
  return (
    <PanelDockContext.Provider value={docked}>
      <div
        className={docked ? "panel-dock" : undefined}
        style={docked ? { height } : undefined}
      >
        <div ref={listRef} className={docked ? "panel-dock-list" : undefined}>
          {children}
        </div>
        {docked && moreBelow && (
          <button
            type="button"
            className="panel-dock-more"
            onClick={scrollDown}
            aria-label="Scroll down for more"
            title="Scroll down for more"
            tabIndex={-1}
          >
            <CaretDownIcon size={28} />
          </button>
        )}
      </div>
    </PanelDockContext.Provider>
  );
}
