import React from "react";
import { useRendering } from "../../contexts/index.js";
import MenuIcon from "../icons/MenuIcons.jsx";

/** An icon button over the 3D view, with its name as a tooltip. */
export function ViewButton({ icon, label, className = "", ...props }) {
  return (
    <button
      type="button"
      className={`run-view-button ${className}`}
      aria-label={label}
      data-tip={label}
      {...props}
    >
      <MenuIcon name={icon} size={20} />
    </button>
  );
}

/** What a 3D view shows, then any more buttons for it. */
export function ViewOptions({ children }) {
  const { gridParam, setGrid, axesParam, setAxes, solidParam, setSolid } =
    useRendering();
  return (
    <div className="run-view-options">
      <ViewButton
        icon="gridLines"
        label="Grid"
        aria-pressed={gridParam}
        onClick={() => setGrid(!gridParam)}
      />
      <ViewButton
        icon="axes"
        label="Axes"
        aria-pressed={axesParam}
        onClick={() => setAxes(!axesParam)}
      />
      {/* What the context calls solid is the wireframe */}
      <ViewButton
        icon="cube"
        label="Solid"
        aria-pressed={!solidParam}
        onClick={() => setSolid(!solidParam)}
      />
      {children}
    </div>
  );
}

/**
 * The buttons over run mode's 3D view: what it shows, hiding the panel, and
 * going back from a cut file to the model.
 * @prop {boolean} stacked - The panel is under the view, not beside it
 * @prop {boolean} panelShown
 * @prop {function} onTogglePanel
 * @prop {function} [onBackToModel] - When the view shows something else
 */
export default function RunViewButtons({
  stacked,
  panelShown,
  onTogglePanel,
  onBackToModel,
}) {
  return (
    <div
      className={stacked ? "run-view-buttons is-stacked" : "run-view-buttons"}
    >
      <ViewOptions />
      <ViewButton
        className="run-panel-toggle"
        icon={panelShown ? "panelClose" : "panelOpen"}
        label={panelShown ? "Hide panel" : "Show panel"}
        aria-expanded={panelShown}
        onClick={onTogglePanel}
      />
      {onBackToModel && (
        <button type="button" className="run-back" onClick={onBackToModel}>
          <MenuIcon name="back" size={16} />
          Back to the model
        </button>
      )}
    </div>
  );
}
