import React, { useId, useState, useEffect } from "react";
import Globalvariables from "../../js/globalvariables.js";
import { refreshUnitScaling } from "../../js/units.js";
import CreatableSelect from "react-select/creatable";
import topics from "../../js/maslowTopics.js";
import { MAX_PROJECT_DESCRIPTION_LENGTH } from "../../agent/tools.js";
import AppWindow, { Row, tagSelectProps } from "./AppWindow.jsx";
import { DevSettingsPanel } from "./DevSettingsModal.jsx";
import {
  CAD_TIMEOUT_STORAGE_KEY,
  DEFAULT_CAD_TIMEOUT_SECONDS,
  savedCadTimeoutSeconds,
} from "../../worker/cadWorkerManager.js";

import "../../styles/SettingsPopUp.css";
export const DEVELOPER_TAB_INDEX = 4;

const SECTIONS = ["Info", "Canvas", "Project", "Render", "Advanced"];

/** A setting that's on or off. `onChange` gets the new value. */
function SwitchRow({ label, hint, checked, onChange }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id} hint={hint} hintId={`${id}-hint`}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
    </Row>
  );
}

function SliderRow({ label, unit, ...input }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <input id={id} type="range" {...input} />
      <output htmlFor={id}>
        {input.value}
        {unit}
      </output>
    </Row>
  );
}

const SettingsPopUp = ({
  setSettingsPopUp,
  initialTab = 0,
  shortCutsOn,
  setShortCuts,
  gridParam,
  axesParam,
  wireParam,
  solidParam,
  setGrid,
  setAxes,
  setWire,
  setSolid,
  saveProject,
  setSaveState,
  setSavePopUp,
  handleRenameProject,
  handleReauthenticate,
}) => {
  let repoTopics = [];
  if (Globalvariables.currentAWSnode.topics.length > 0) {
    Globalvariables.currentAWSnode.topics.forEach((topic) => {
      repoTopics.push({ value: topic, label: topic });
    });
  }
  // Controlled state for CreatableSelect
  const [selectedTopics, setSelectedTopics] = useState(repoTopics);
  const dateString = Globalvariables.currentAWSnode.dateCreated;
  const dateCreated = new Date(dateString);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSettingsPopUp(false);
    // Use controlled topics state
    const projectTopic = selectedTopics.map((topic) => topic.value);
    if (state.projectDescription !== null) {
      Globalvariables.currentAWSnode.description = state.projectDescription;
    }
    Globalvariables.currentAWSnode.topics = projectTopic;

    // Trigger a save to persist the description and topics changes
    // Use forceSave=true to bypass the "no changes" check since description/topics
    // are not part of the molecule serialization
    saveProject(setSaveState, "Settings Save", true, () => setSavePopUp(true));
  };
  const [value, setValue] = React.useState(initialTab);
  useEffect(() => {
    setValue(initialTab);
  }, [initialTab]);

  const [state, setState] = React.useState({
    shortcut: shortCutsOn,
    displaytheme: document.documentElement.classList.contains("dark-theme"),
    fontSize: parseInt(
      Globalvariables.canvasFont.replace("px Work Sans Bold", ""),
      10,
    ),
    atomSize: Math.round(Globalvariables.atomScale * 100),
    // null until it's edited, so saving leaves an unedited one alone
    projectDescription: null,
    autoSaveDisabled: localStorage.getItem("autoSaveDisabled") === "true",
    cadTimeoutSeconds: String(savedCadTimeoutSeconds()),
  });

  const handleValueChange = (event) => {
    setState({
      ...state,
      [event.target.name]: event.target.value,
    });
    if (event.target.name === "atomSize") {
      Globalvariables.setAtomScale(event.target.value / 100);
    }
    if (event.target.name === "fontSize") {
      Globalvariables.canvasFont = `${event.target.value}px Work Sans Bold`;
      localStorage.setItem(
        "canvasFont",
        `${event.target.value}px Work Sans Bold`,
      );
    }
  };

  const handleShortcutChange = (on) => {
    setState({ ...state, shortcut: on });
    setShortCuts(on);
  };

  const handleThemeChange = (dark) => {
    setState({ ...state, displaytheme: dark });
    document.documentElement.classList.toggle("dark-theme", dark);
    document.documentElement.classList.toggle("light-theme", !dark);
    localStorage.setItem("displayTheme", dark ? "dark-theme" : "light-theme");
  };

  const handleAutoSaveChange = (on) => {
    setState({ ...state, autoSaveDisabled: !on });
    localStorage.setItem("autoSaveDisabled", !on);
  };

  const handleTimeoutChange = (event) => {
    setState({ ...state, cadTimeoutSeconds: event.target.value });
    const seconds = Number(event.target.value);
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    localStorage.setItem(CAD_TIMEOUT_STORAGE_KEY, seconds);
    Globalvariables.cad?.setTimeoutMs(seconds * 1000);
  };

  const handleSelectChange = (event) => {
    setState({
      ...state,
      [event.target.name]: event.target.value,
    });
    Globalvariables.topLevelMolecule.unitsKey = event.target.value;
    refreshUnitScaling(Globalvariables.topLevelMolecule);
  };

  const ownsProject =
    Globalvariables.currentRepo?.owner?.login === Globalvariables.currentUser;

  const info = () => (
    <>
      <Row label="Project name">
        <span>{Globalvariables.currentAWSnode.repoName}</span>
        {handleRenameProject && ownsProject && (
          <button
            type="button"
            className="app-window-button"
            onClick={() => {
              setSettingsPopUp(false);
              handleRenameProject();
            }}
          >
            Rename
          </button>
        )}
      </Row>
      <Row label="Date created">{dateCreated.toDateString()}</Row>
      {handleReauthenticate && (
        <Row label="GitHub account">
          <span>{Globalvariables.currentUser}</span>
          <button
            type="button"
            className="app-window-button"
            onClick={handleReauthenticate}
          >
            Re-authenticate
          </button>
        </Row>
      )}
    </>
  );

  const canvas = () => (
    <>
      <SwitchRow
        label="Shortcut helper"
        checked={state.shortcut}
        onChange={handleShortcutChange}
      />
      <SwitchRow
        label="Dark theme"
        checked={state.displaytheme}
        onChange={handleThemeChange}
      />
      <SliderRow
        label="Font size"
        unit="px"
        name="fontSize"
        min={8}
        max={30}
        value={state.fontSize}
        onChange={handleValueChange}
      />
      <SliderRow
        label="Atom size"
        unit="%"
        name="atomSize"
        min={50}
        max={400}
        step={5}
        value={state.atomSize}
        onChange={handleValueChange}
      />
    </>
  );

  const project = () => (
    <>
      <Row
        label="Description"
        htmlFor="project-description"
        hint={`Up to ${MAX_PROJECT_DESCRIPTION_LENGTH} characters. Add a README atom for longer notes.`}
        hintId="project-description-hint"
      >
        <textarea
          id="project-description"
          name="projectDescription"
          value={
            state.projectDescription ??
            Globalvariables.currentAWSnode.description ??
            ""
          }
          onChange={handleValueChange}
          maxLength={MAX_PROJECT_DESCRIPTION_LENGTH}
          rows={4}
          aria-describedby="project-description-hint"
        />
      </Row>
      <Row label="Tags" htmlFor="project-tags">
        <CreatableSelect
          inputId="project-tags"
          value={selectedTopics}
          onChange={setSelectedTopics}
          isMulti
          name="Project Topics"
          options={topics}
          {...tagSelectProps}
        />
      </Row>
      <Row label="Units" htmlFor="measure-units">
        <select
          id="measure-units"
          name="measure-units"
          value={Globalvariables.topLevelMolecule.unitsKey}
          onChange={handleSelectChange}
        >
          <option value="MM">MM</option>
          <option value="Inches">Inches</option>
          <option value="Unitless">Unitless</option>
        </select>
      </Row>
    </>
  );

  const renderView = () => (
    <>
      <SwitchRow label="Grid" checked={gridParam} onChange={setGrid} />
      <SwitchRow label="Axes" checked={axesParam} onChange={setAxes} />
      <SwitchRow label="Output wire" checked={wireParam} onChange={setWire} />
      <SwitchRow label="Wireframe" checked={solidParam} onChange={setSolid} />
    </>
  );

  const advanced = () => (
    <>
      <SwitchRow
        label="Auto-save"
        hint="Applies immediately to all projects in this browser. Save your changes manually while auto-save is off."
        checked={!state.autoSaveDisabled}
        onChange={handleAutoSaveChange}
      />
      <Row
        label="CAD timeout"
        htmlFor="cadTimeoutSeconds"
        hint={`How long a CAD operation can go without reporting progress before it's stopped and the CAD worker restarts. Raise it if a slow boolean (a long Intersection or Cut) keeps timing out. Default ${DEFAULT_CAD_TIMEOUT_SECONDS}. Applies immediately in this browser.`}
        hintId="cadTimeoutSeconds-hint"
      >
        <input
          type="number"
          id="cadTimeoutSeconds"
          min={10}
          step={10}
          value={state.cadTimeoutSeconds}
          onChange={handleTimeoutChange}
          aria-describedby="cadTimeoutSeconds-hint"
        />
        <span className="app-window-unit">seconds</span>
      </Row>
      <DevSettingsPanel />
    </>
  );

  const section = [info, canvas, project, renderView, advanced][value]();

  return (
    <AppWindow
      id="settingsPopUp"
      title="Settings"
      onClose={() => setSettingsPopUp(false)}
    >
      <nav className="app-window-nav" aria-label="Settings sections">
        {SECTIONS.map((label, index) => (
          <button
            key={label}
            type="button"
            aria-current={value === index ? "true" : undefined}
            onClick={() => setValue(index)}
          >
            {label}
          </button>
        ))}
      </nav>
      {/* Advanced has no form: its settings apply as they change, and its
            buttons and Enter key mustn't save the project */}
      {value === DEVELOPER_TAB_INDEX ? (
        <div className="app-window-main">
          <div className="app-window-body">{section}</div>
        </div>
      ) : (
        <form className="app-window-main" onSubmit={handleSubmit}>
          <div className="app-window-body">{section}</div>
          <div className="app-window-foot">
            <button
              type="submit"
              className="app-window-button app-window-button-primary"
            >
              Save changes
            </button>
          </div>
        </form>
      )}
    </AppWindow>
  );
};

export default SettingsPopUp;
