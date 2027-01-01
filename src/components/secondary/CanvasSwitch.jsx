import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  fabricationIsOpen,
  openDesign,
  openFabrication,
  projectHasLoaded,
} from "../../molecules/fabrication.js";
import { useAppState } from "../../contexts/index.js";

import "../../styles/CanvasSwitch.css";

const POLL_MS = 100;

/**
 * The switch itself.
 * @prop {"design"|"fabricate"|null} selected - Null where neither is open
 * @prop {(tab: string) => void} onSelect
 * @prop {boolean} disabled
 */
export function CanvasTabs({ selected, onSelect, disabled }) {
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
    </div>
  );
}

/**
 * Switches the editor between the design and its parts to cut and print.
 * Collaborate, a page of its own, says which of them to open on the way back,
 * in the address's state.
 */
export default function CanvasSwitch({ setExpandedMenu }) {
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

  const show = async (open) => {
    setOpening(true);
    try {
      while (!projectHasLoaded()) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (hasLeft.current) return;
      }
      const molecule = await open();
      if (molecule) {
        setActiveAtom(molecule);
        setExpandedMenu("params");
      }
    } finally {
      setOpening(false);
    }
  };

  const select = (tab) =>
    show(tab === "fabricate" ? openFabrication : openDesign);

  const asked = useRef(location.state?.canvas);
  useEffect(() => {
    const canvas = asked.current;
    asked.current = null;
    if (!canvas) return;
    // Not again when the page is reloaded
    navigate(location.pathname, { replace: true, state: null });
    if ((canvas === "fabricate") !== fabricationIsOpen()) select(canvas);
  }, []);

  return (
    <CanvasTabs
      selected={fabricationIsOpen() ? "fabricate" : "design"}
      onSelect={select}
      disabled={opening}
    />
  );
}
