import { useState } from "react";
import GlobalVariables from "../../js/globalvariables.js";
import { openDesign, openFabrication } from "../../molecules/fabrication.js";
import { useAppState } from "../../contexts/index.js";

import "../../styles/CanvasSwitch.css";

/** Whether the canvas on screen is in the project's Fabrication part. */
function inFabrication() {
  for (let m = GlobalVariables.currentMolecule; m; m = m.parent) {
    if (m.isFabrication) return true;
  }
  return false;
}

/**
 * Switches the editor between the design and the canvas where its parts are
 * prepared for cutting and printing.
 */
export default function CanvasSwitch({ setExpandedMenu }) {
  // Opening a molecule sets the active atom, which renders this again
  const { setActiveAtom } = useAppState();
  const [opening, setOpening] = useState(false);
  const fabrication = inFabrication();

  const show = async (open, menu) => {
    setOpening(true);
    try {
      const molecule = await open();
      if (molecule) {
        setActiveAtom(molecule);
        if (!GlobalVariables.isMobile()) setExpandedMenu(menu);
      }
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="canvas-switch" role="group" aria-label="Canvas">
      <button
        type="button"
        aria-pressed={!fabrication}
        disabled={opening}
        onClick={() => fabrication && show(openDesign, "params")}
      >
        Design
      </button>
      <button
        type="button"
        aria-pressed={fabrication}
        disabled={opening}
        onClick={() => !fabrication && show(openFabrication, "bom")}
      >
        Fabrication
      </button>
    </div>
  );
}
