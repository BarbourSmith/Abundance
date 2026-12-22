import React from "react";
import { useState, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { SimpleControlPanel } from "./SimpleControlPanel";
import SyncForkConfirmDialog from "./SyncForkConfirmDialog.jsx";
import { useControls } from "../../hooks/useControls";
import { useAppState } from "../../contexts/index.js";
import { useAuth } from "../../contexts/AuthContext";
import { unitAbbreviation } from "../../js/units.js";
import GlobalVariables from "../../js/globalvariables.js";
import { useForkStatus } from "../../hooks/useForkStatus.js";
import { OPEN_COLLABORATE_EVENT } from "../../js/collaboration.js";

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
  const { activeAtom } = useAppState();
  const { authorizedUserOcto, userScopes } = useAuth();

  const [inputChanged, setInputChanged] = useState("");
  const navigate = useNavigate();

  // A forked project's top molecule shows how it compares with its parent
  // (not on a read-only page such as the version history)
  const showsForkStatus = Boolean(
    !readOnly &&
    activeAtom?.topLevel &&
    GlobalVariables.currentAWSnode?.parentRepo != null,
  );
  const fork = useForkStatus(authorizedUserOcto, showsForkStatus);
  // Which fork update the user is being asked to confirm: "sync" or "reset"
  const [confirming, setConfirming] = useState(null);
  const closeForkDialog = useCallback(() => setConfirming(null), []);
  const confirmForkUpdate = useCallback(() => {
    const action = confirming;
    setConfirming(null);
    if (action === "sync") fork.sync();
    else if (action === "reset") fork.reset();
  }, [confirming, fork.sync, fork.reset]);
  const forkPanel =
    showsForkStatus && authorizedUserOcto
      ? {
          status: fork.status,
          error: fork.error,
          busy: fork.busy,
          refresh: fork.refresh,
          onSync: () => setConfirming("sync"),
          onReset: () => setConfirming("reset"),
          onOpenPullRequest: () => {
            const { parentOwner, parentRepo, owner, repo } = fork.status;
            if (owner === GlobalVariables.currentUser) {
              window.dispatchEvent(new Event(OPEN_COLLABORATE_EVENT));
              return;
            }
            // Compares a fork (head) with its parent (base)
            navigate(`/pull/${parentOwner}/${parentRepo}/${owner}/${repo}`);
          },
        }
      : undefined;

  let inputParams = {};
  let predictedParams = {};

  if (activeAtom) {
    inputParams = activeAtom.createInputParams(
      setInputChanged,
      authorizedUserOcto,
      userScopes,
      forkPanel,
    );
    //inputParams = unusedDefault;
    if (activeAtom.topLevel && Object.keys(inputParams).length === 0) {
      inputParams.noInputs = {
        type: "note",
        value: "This project has no Input atoms to adjust.",
      };
    }
    if (readOnly) inputParams = readOnlyControls(inputParams);
    else predictedParams = activeAtom.createPredictedParams();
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
    fork.status,
    fork.error,
    fork.busy,
  ]);

  const screenHeight = window.innerHeight;

  // Flag GitHub molecules made in other units than the project
  let unitsBadge;
  if (
    activeAtom?.atomType === "GitHubMolecule" &&
    activeAtom.hasUnitMismatch()
  ) {
    const source = activeAtom.unitsKey;
    const host = activeAtom.getHostUnits();
    unitsBadge = {
      label: unitAbbreviation(source),
      title: activeAtom.scaleToProjectUnits
        ? `This molecule takes inputs in ${source}. Its output is scaled to ${host}.`
        : `This molecule takes inputs in ${source}. Its output is not scaled to ${host}.`,
    };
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
        badge={unitsBadge}
      />
      <SyncForkConfirmDialog
        isOpen={confirming !== null && Boolean(fork.status)}
        mode={confirming}
        onClose={closeForkDialog}
        onConfirm={confirmForkUpdate}
        parentName={
          fork.status
            ? `${fork.status.parentOwner}/${fork.status.parentRepo}`
            : ""
        }
        behindBy={fork.status?.behindBy ?? 0}
        aheadBy={fork.status?.aheadBy ?? 0}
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
