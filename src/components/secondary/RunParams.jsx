import React, { useState } from "react";
import { SimpleControlPanel } from "./SimpleControlPanel.jsx";
import { useControls } from "../../hooks/useControls";
import { useAppState } from "../../contexts/index.js";
import GlobalVariables from "../../js/globalvariables.js";
import { inputsChanged, restoreInputs } from "../../js/savedInputs.js";

/**
 * Run mode's "Change it": the project's parameters, and one button to put them
 * all back.
 * @prop {object} [saved] - What they were when the project opened (saveInputs)
 */
export default function RunParams({ id, saved }) {
  const { activeAtom, projectLoadCount } = useAppState();
  const [inputChanged, setInputChanged] = useState("");
  // Shows whether there's something to reset after each change
  const [, noteChange] = useState(0);

  // The panel lists its rows in key order (the `order` field isn't used)
  let params = {};
  let hasInputs = false;

  if (activeAtom) {
    /* Exclude certain parameters from the run molecule's input params */
    const inputParams = Object.fromEntries(
      Object.entries(activeAtom.createInputParams(setInputChanged)).filter(
        ([, param]) =>
          param.label !== "Molecule Name" &&
          param.label !== "Molecule BOM" &&
          param.label !== "Reload from Github",
      ),
    );
    hasInputs = Object.keys(inputParams).length > 0;
    for (const param of Object.values(inputParams)) {
      const { onChange } = param;
      if (!onChange) continue;
      param.onChange = (...args) => {
        onChange(...args);
        noteChange((count) => count + 1);
      };
    }
    params = hasInputs
      ? {
          // An import that needs a file asks here
          ...inputParams,
          // The units the inputs' numbers are in
          ["molecule name" + activeAtom.uniqueID + "units"]: {
            type: "label",
            value: GlobalVariables.topLevelMolecule?.unitsKey || "MM",
            label: "Project Units",
          },
        }
      : {
          nothing: {
            type: "note",
            value: "This project has nothing to change.",
          },
        };
  }

  const [, , { controls }] = useControls(params, [
    activeAtom,
    inputChanged,
    projectLoadCount,
  ]);

  const reset = () => {
    restoreInputs(params, saved);
    setInputChanged(String(Date.now()));
  };

  return (
    <>
      <SimpleControlPanel embedded controls={controls} id={id} />
      {hasInputs && saved && (
        <button
          type="button"
          className="run-reset"
          disabled={!inputsChanged(params, saved)}
          onClick={reset}
        >
          Reset
        </button>
      )}
    </>
  );
}
