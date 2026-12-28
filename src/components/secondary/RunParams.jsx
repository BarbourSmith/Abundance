import { useState } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel.jsx";
import { useControls } from "../../hooks/useControls";
import { useAppState } from "../../contexts/index.js";
import GlobalVariables from "../../js/globalvariables.js";

export default function RunParams({
  position,
  id,
  contentCollapsed,
  setContentCollapsed,
  panelRef,
  closeMenu,
  initialCollapsed = false,
  collapsedOffset = [0, 0],
}) {
  // Molecule icon: large circle with a smaller center circle
  const AtomIcon = ({ size = 20 }) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* Outer molecule circle */}
      <circle
        cx="10"
        cy="10"
        r="8"
        stroke="var(--control-text-muted)"
        strokeWidth="2"
        fill="var(--panel-background)"
      />
      {/* Center dot */}
      <circle
        cx="10"
        cy="10"
        r="3.2"
        fill="#949294"
        stroke="#949294"
        strokeWidth="1"
      />
    </svg>
  );
  const { activeAtom, projectLoadCount } = useAppState();

  const [inputChanged, setInputChanged] = useState("");

  // The panel lists its rows in key order (the `order` field isn't used)
  let panelParams = {};

  if (activeAtom) {
    /* Exclude certain parameters from the run molecule's input params */
    const inputParams = Object.fromEntries(
      Object.entries(activeAtom.createInputParams(setInputChanged)).filter(
        ([key, param]) =>
          param.label !== "Molecule Name" &&
          param.label !== "Molecule BOM" &&
          param.label !== "Reload from Github",
      ),
    );
    panelParams = {
      // The project's inputs first, right under the title: they're what a
      // visitor came to change, and an import that needs a file asks here
      ...inputParams,
      // The units the inputs' numbers are in
      ["molecule name" + activeAtom.uniqueID + "units"]: {
        type: "label",
        value: GlobalVariables.topLevelMolecule?.unitsKey || "MM",
        label: "Project Units",
      },
      // Export buttons and G-code downloads
      ...activeAtom.createExportMenuInputs(setInputChanged),
      // The description last: it's the tallest row and would push the others
      // out of view
      moleculeDescription: {
        type: "markdown",
        label: "Description",
        value: GlobalVariables.currentAWSnode.description || "",
        disabled: true,
      },
    };
  }

  const [
    values,
    setControlValue,
    { controls, registerControl, removeControl },
  ] = useControls(panelParams, [
    activeAtom,
    inputChanged,
    projectLoadCount,
  ]);

  const screenHeight = window.innerHeight;

  return (
    <div>
      <SimpleControlPanel
        controls={controls}
        id={id}
        position={position || { top: screenHeight / 2 - 10, left: 30 }}
        title={activeAtom?.name || "Controls"}
        minWidth={300}
        initialCollapsed={initialCollapsed}
        maxHeight={screenHeight / 1.5}
        contentCollapsed={contentCollapsed}
        setContentCollapsed={setContentCollapsed}
        ref={panelRef}
        closeMenu={closeMenu}
        collapsedOffset={collapsedOffset}
        collapsedIcon={AtomIcon}
      />
    </div>
  );
}
