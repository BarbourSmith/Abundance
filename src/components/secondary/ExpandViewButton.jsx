import React from "react";
import {
  setViewExpanded,
  useViewExpanded,
} from "../../hooks/useViewExpanded.js";
import "../../styles/ExpandViewButton.css";

const OUT = "M9 3H3v6M15 3h6v6M9 21H3v-6M15 21h6v-6";
const IN = "M3 9h6V3M21 9h-6V3M3 15h6v6M21 15h-6v6";

/** At the right of the 3D view: covers the flow canvas with it, and back. */
export default function ExpandViewButton() {
  const expanded = useViewExpanded();
  const label = expanded ? "Show the canvas" : "Expand 3D view";
  return (
    <button
      type="button"
      className="expand-view-button"
      title={label}
      aria-label={label}
      // Leave the focus on the canvas, where its keyboard shortcuts work
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => setViewExpanded(!expanded)}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={expanded ? IN : OUT} />
      </svg>
    </button>
  );
}
