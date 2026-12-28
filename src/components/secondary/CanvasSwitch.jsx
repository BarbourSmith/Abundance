import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import GlobalVariables from "../../js/globalvariables.js";
import {
  openDesign,
  openFabrication,
  projectHasLoaded,
} from "../../molecules/fabrication.js";
import { useAppState } from "../../contexts/index.js";
import MenuIcon from "../icons/MenuIcons.jsx";

import "../../styles/CanvasSwitch.css";

const POLL_MS = 100;

/** Whether the canvas on screen is in the project's Fabrication part. */
function inFabrication() {
  for (let m = GlobalVariables.currentMolecule; m; m = m.parent) {
    if (m.isFabrication) return true;
  }
  return false;
}

/**
 * The switch itself.
 * @prop {"design"|"fabricate"|"collaborate"} selected
 * @prop {(tab: string) => void} onSelect
 * @prop {boolean} canCollaborate - Whether to have that tab
 * @prop {number} waiting - How many things wait in Collaborate
 * @prop {boolean} isSaving - Whether the project is being saved to open
 *   Collaborate
 * @prop {boolean} disabled
 */
export function CanvasTabs({
  selected,
  onSelect,
  canCollaborate = true,
  waiting = 0,
  isSaving = false,
  disabled,
}) {
  const tab = (id, label) => (
    <button
      type="button"
      aria-pressed={selected === id}
      disabled={disabled}
      onClick={() => selected !== id && onSelect(id)}
    >
      {label}
    </button>
  );
  return (
    <div className="canvas-switch" role="group" aria-label="Canvas">
      {tab("design", "Design")}
      {tab("fabricate", "Fabricate")}
      {canCollaborate &&
        tab(
          "collaborate",
          <>
            {!isSaving && <MenuIcon name="users" size={16} />}
            <span className="canvas-switch-label">Collaborate</span>
            {isSaving && (
              <span
                className="canvas-switch-spinner"
                role="status"
                aria-label="Saving first"
                title="Saving your changes, then opening Collaborate"
              />
            )}
            {!isSaving && waiting > 0 && (
              <span
                className="canvas-switch-count"
                aria-label={`${waiting} waiting`}
              >
                {waiting}
              </span>
            )}
          </>,
        )}
    </div>
  );
}

/**
 * Switches the editor between the design, the canvas where its parts are
 * prepared for cutting and printing, and working on it with others, which is
 * a page of its own. That one says which canvas to open on the way back, in
 * the address's state. Without `onCollaborate`, only the canvases are there.
 */
export default function CanvasSwitch({
  setExpandedMenu,
  onCollaborate,
  waiting,
  isSaving,
}) {
  // Opening a molecule sets the active atom, which renders this again
  const { setActiveAtom } = useAppState();
  const [opening, setOpening] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  const hasLeft = useRef(false);
  useEffect(() => {
    hasLeft.current = false;
    return () => {
      hasLeft.current = true;
    };
  }, []);

  const show = async (open, menu) => {
    setOpening(true);
    try {
      while (!projectHasLoaded()) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (hasLeft.current) return;
      }
      const molecule = await open();
      if (molecule) {
        setActiveAtom(molecule);
        setExpandedMenu(menu);
      }
    } finally {
      setOpening(false);
    }
  };

  const select = (tab) => {
    if (tab === "collaborate") return onCollaborate();
    return tab === "fabricate"
      ? show(openFabrication, "bom")
      : show(openDesign, "params");
  };

  const asked = useRef(location.state?.canvas);
  useEffect(() => {
    const canvas = asked.current;
    asked.current = null;
    if (!canvas) return;
    // Not again when the page is reloaded
    navigate(location.pathname, { replace: true, state: null });
    if ((canvas === "fabricate") !== inFabrication()) select(canvas);
  }, []);

  return (
    <CanvasTabs
      selected={inFabrication() ? "fabricate" : "design"}
      onSelect={select}
      canCollaborate={!!onCollaborate}
      waiting={waiting}
      isSaving={isSaving}
      disabled={opening}
    />
  );
}
