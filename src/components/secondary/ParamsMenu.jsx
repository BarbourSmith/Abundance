import React from "react";
import { useState, useMemo } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel";
import ForkStatusLine from "./ForkStatusLine.jsx";
import ShownParts from "./ShownParts.jsx";
import { useControls } from "../../hooks/useControls";
import { useAppState } from "../../contexts/index.js";
import { useAuth } from "../../contexts/AuthContext";
import { unitsBadge } from "../../js/unitsBadge.js";
import GlobalVariables from "../../js/globalvariables.js";

/** An atom's controls when the project can be looked at but not changed. */
function readOnlyControls(params) {
  const controls = Object.entries(params).map(([key, control]) => [
    key,
    { ...control, disabled: key !== "Edit Code" && key !== "Close Editor" },
  ]);
  const readOnly = Object.fromEntries(controls);
  if (readOnly["Edit Code"]) readOnly["Edit Code"].label = "View Code";
  return readOnly;
}

/**
 * The selected atom's controls. For the project itself, also how it compares
 * with the one it was copied from, and which of its tags to show.
 * @prop {boolean} embedded - In an EditorPanel, which says whose they are
 * @prop {boolean} comparesWithOriginal - Whether Collaborate can be opened
 * @prop {object} [viewFilter] - From useViewFilter
 * @prop {boolean} suggestsAtoms - Whether to offer atoms to place after it
 * @prop {boolean} readOnly - The project can be looked at but not changed
 */
export default function ParamsMenu({
  position,
  id,
  contentCollapsed,
  setContentCollapsed,
  panelRef,
  closeMenu,
  initialCollapsed = false,
  collapsedOffset = [0, 0],
  readOnly = false,
  embedded = false,
  comparesWithOriginal = false,
  viewFilter,
  suggestsAtoms = true,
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
  const { authorizedUserOcto, userScopes } = useAuth();

  const [inputChanged, setInputChanged] = useState("");

  let inputParams = {};
  let predictedParams = {};

  if (activeAtom) {
    inputParams = activeAtom.createInputParams(
      setInputChanged,
      authorizedUserOcto,
      userScopes,
    );
    //inputParams = unusedDefault;
    if (activeAtom.topLevel && Object.keys(inputParams).length === 0) {
      inputParams.noInputs = {
        type: "note",
        value: "This project has no Input atoms to adjust.",
      };
    }
    if (readOnly) inputParams = readOnlyControls(inputParams);
    else if (suggestsAtoms)
      predictedParams = activeAtom.createPredictedParams();
    // Fabricate has no canvas to show an atom's message on
    if (activeAtom.parent?.isFabrication && activeAtom.alert?.message) {
      inputParams = {
        fabricationAlert: {
          type: "note",
          value: activeAtom.alert.message,
          warning: true,
        },
        ...inputParams,
      };
    }
  }

  const inputParamsConfig = useMemo(() => {
    return { ...inputParams, ...predictedParams };
  }, [inputParams, predictedParams]);

  const [
    values,
    setControlValue,
    { controls, registerControl, removeControl },
  ] = useControls(inputParamsConfig, [
    activeAtom,
    inputChanged,
    projectLoadCount,
  ]);

  const screenHeight = window.innerHeight;

  if (embedded) {
    return (
      <>
        {comparesWithOriginal &&
          activeAtom?.topLevel &&
          // The comparison is of the copy's default branch
          !GlobalVariables.currentBranch &&
          GlobalVariables.currentAWSnode?.parentRepo != null && (
            <ForkStatusLine />
          )}
        <SimpleControlPanel
          embedded
          id="atom-params"
          controls={controls}
          ref={panelRef}
        />
        {activeAtom?.topLevel && viewFilter && (
          <ShownParts viewFilter={viewFilter} />
        )}
      </>
    );
  }

  return (
    <div>
      <SimpleControlPanel
        controls={controls}
        id={id}
        position={position || { top: screenHeight / 2 - 10, left: 10 }}
        title={activeAtom?.name || "Controls"}
        minWidth={280}
        initialCollapsed={initialCollapsed}
        maxHeight={screenHeight / 2}
        contentCollapsed={contentCollapsed}
        setContentCollapsed={setContentCollapsed}
        ref={panelRef}
        closeMenu={closeMenu}
        collapsedOffset={collapsedOffset}
        collapsedIcon={AtomIcon}
        activeAtom={activeAtom}
        badge={unitsBadge(activeAtom)}
      />
      {/* <button onClick={handleAddControl} style={{ marginTop: 16 }}>
        Add Custom Control
      </button>
      <div style={{ marginTop: 40 }}>
        <strong>Current Values:</strong>
        <pre>{JSON.stringify(values, null, 2)}</pre>
      </div>*/}
    </div>
  );
}
