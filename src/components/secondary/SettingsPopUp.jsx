import React, { useState, useRef, useEffect } from "react";
import Globalvariables from "../../js/globalvariables.js";
import { refreshUnitScaling } from "../../js/units.js";
import CreatableSelect from "react-select/creatable";
import topics from "../../js/maslowTopics.js";
import { MAX_PROJECT_DESCRIPTION_LENGTH } from "../../agent/tools.js";
import Switch from "@mui/material/Switch";
import { DevSettingsPanel } from "./DevSettingsModal.jsx";
import {
  CAD_TIMEOUT_STORAGE_KEY,
  DEFAULT_CAD_TIMEOUT_SECONDS,
  savedCadTimeoutSeconds,
} from "../../worker/cadWorkerManager.js";

import "../../styles/SettingsPopUp.css";
export const DEVELOPER_TAB_INDEX = 4;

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
}) => {
  let repoTopics = [];
  if (Globalvariables.currentAWSnode.topics.length > 0) {
    Globalvariables.currentAWSnode.topics.forEach((topic) => {
      repoTopics.push({ value: topic, label: topic });
    });
  }
  // Controlled state for CreatableSelect
  const [selectedTopics, setSelectedTopics] = useState(repoTopics);
  const projectDescriptionRef = useRef(
    Globalvariables.currentAWSnode.description,
  );
  const dateString = Globalvariables.currentAWSnode.dateCreated;
  const dateCreated = new Date(dateString);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSettingsPopUp(false);
    // Use controlled topics state
    const projectTopic = selectedTopics.map((topic) => topic.value);
    Globalvariables.currentAWSnode.description =
      projectDescriptionRef.current.value;
    setState({
      ...state,
      projectDescription: projectDescriptionRef.current.value,
    });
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

  // Custom Tabs implementation
  const tabLabels = [
    "INFO",
    "CANVAS SETTINGS",
    "PROJECT SETTINGS",
    "RENDER PREFERENCES",
    "ADVANCED",
  ];
  function CustomTabPanel({ children, value, index }) {
    return value === index ? (
      <div className="settings-panel-content">{children}</div>
    ) : null;
  }
  const handleChange = (newValue) => {
    setValue(newValue);
  };

  const [state, setState] = React.useState({
    shortcut: shortCutsOn,
    displaytheme: document.documentElement.classList.contains("dark-theme"),
    fontSize: parseInt(
      Globalvariables.canvasFont.replace("px Work Sans Bold", ""),
      10,
    ),
    atomSize: Globalvariables.atomSize * 1000,
    projectDescription: Globalvariables.currentAWSnode.description,
    autoSaveDisabled: localStorage.getItem("autoSaveDisabled") === "true",
    cadTimeoutSeconds: String(savedCadTimeoutSeconds()),
  });

  const handleValueChange = (event) => {
    setState({
      ...state,
      [event.target.name]: event.target.value,
    });
    if (event.target.name === "atomSize") {
      Globalvariables.atomSize = event.target.value / 1000;
      localStorage.setItem("atomSize", event.target.value / 1000);
    }
    if (event.target.name === "projectDescription") {
      Globalvariables.currentAWSnode.description = event.target.value;
    }
    if (event.target.name === "fontSize") {
      Globalvariables.canvasFont = `${event.target.value}px Work Sans Bold`;
      localStorage.setItem(
        "canvasFont",
        `${event.target.value}px Work Sans Bold`,
      );
    }
  };

  const handleCheckChange = (event) => {
    setState({
      ...state,
      [event.target.name]: event.target.checked,
    });
    if (event.target.name === "shortcut") {
      setShortCuts(event.target.checked);
    }
    if (event.target.name === "displaytheme") {
      const dark = event.target.checked;
      document.documentElement.classList.toggle("dark-theme", dark);
      document.documentElement.classList.toggle("light-theme", !dark);
      localStorage.setItem("displayTheme", dark ? "dark-theme" : "light-theme");
    }
  };

  const handleSelectChange = (event) => {
    setState({
      ...state,
      [event.target.name]: event.target.value,
    });
    Globalvariables.topLevelMolecule.unitsKey = event.target.value;
    refreshUnitScaling(Globalvariables.topLevelMolecule);
  };

  return (
    <div className="settings-div">
      <div className="settings-panel" id="settingsPopUp">
        <a
          onClick={() => {
            setSettingsPopUp(false);
          }}
          className="close-button"
        >
          {"\u00D7"}
        </a>
        <form
          onSubmit={(e) => {
            handleSubmit(e);
          }}
        >
          {/* Custom Tabs */}
          <div className="settings-panel-tabs">
            {tabLabels.map((label, idx) => (
              <button
                key={label}
                type="button"
                onClick={() => handleChange(idx)}
                className={`settings-panel-tab${
                  value === idx ? " active" : ""
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {/* Tab Panels */}
          <CustomTabPanel value={value} index={0}>
            <div className="project-info">
              <div id="project-info-name">
                <label className="info-label-highlight">Project Name</label>
                <div className="settings-name-row">
                  <p>{Globalvariables.currentAWSnode.repoName}</p>
                  {handleRenameProject &&
                    Globalvariables.currentRepo?.owner?.login ===
                      Globalvariables.currentUser && (
                      <button
                        type="button"
                        onClick={() => {
                          setSettingsPopUp(false);
                          handleRenameProject();
                        }}
                        className="abundance-button abundance-button-primary settings-inline-button"
                      >
                        Rename
                      </button>
                    )}
                </div>
              </div>
              <div id="project-info-date">
                <label className="info-label-highlight">Date Created</label>
                <p>{dateCreated.toDateString()}</p>
              </div>
            </div>
          </CustomTabPanel>
          <CustomTabPanel value={value} index={1}>
            <div className="settings-stack">
              <label className="settings-toggle">
                <Switch
                  checked={state.shortcut}
                  onChange={handleCheckChange}
                  name="shortcut"
                  slotProps={{ input: { role: "switch" } }}
                />
                Shortcut Helper
                <span>{state.shortcut ? "On" : "Off"}</span>
              </label>
              <label className="settings-toggle">
                <Switch
                  checked={state.displaytheme}
                  onChange={handleCheckChange}
                  name="displaytheme"
                  slotProps={{ input: { role: "switch" } }}
                />
                Display Theme
                <span>{state.displaytheme ? "Dark" : "Light"}</span>
              </label>
              <div className="settings-divider" />
              <div className="settings-slider-row">
                <label className="settings-labels">Font Size</label>
                <input
                  type="range"
                  min={8}
                  max={30}
                  value={state.fontSize}
                  onChange={handleValueChange}
                  name="fontSize"
                  className="settings-sliders"
                />
                <span className="settings-slider-value">
                  {state.fontSize}px
                </span>
              </div>
              <div className="settings-slider-row">
                <label className="settings-labels">Atom Size</label>
                <input
                  type="range"
                  min={10}
                  max={60}
                  value={state.atomSize}
                  onChange={handleValueChange}
                  name="atomSize"
                  className="settings-sliders"
                />
                <span className="settings-slider-value">{state.atomSize}</span>
              </div>
            </div>
          </CustomTabPanel>
          <CustomTabPanel value={value} index={2}>
            <div className="settings-stack">
              <div className="settings-field">
                <label htmlFor="project-description">Project Description</label>
                <textarea
                  id="project-description"
                  defaultValue={Globalvariables.currentAWSnode.description}
                  ref={projectDescriptionRef}
                  name="projectDescription"
                  maxLength={MAX_PROJECT_DESCRIPTION_LENGTH}
                  rows={3}
                  className="settings-textarea"
                />
                <small className="settings-hint">
                  A short summary, up to {MAX_PROJECT_DESCRIPTION_LENGTH}{" "}
                  characters. Add a README atom for longer notes.
                </small>
              </div>
              <div className="settings-field">
                <label htmlFor="Project Topics">Project Tags</label>
                <CreatableSelect
                  value={selectedTopics}
                  onChange={setSelectedTopics}
                  isMulti
                  name="Project Topics"
                  options={topics}
                  className="basic-multi-select"
                  classNamePrefix="select"
                />
              </div>
              <div className="settings-field">
                <label htmlFor="measure-units">Project Units</label>
                <select
                  id="measure-units"
                  name="measure-units"
                  value={Globalvariables.topLevelMolecule.unitsKey}
                  onChange={handleSelectChange}
                  className="basic-multi-select custom-select"
                >
                  <option value="MM">MM</option>
                  <option value="Inches">Inches</option>
                  <option value="Unitless">Unitless</option>
                </select>
              </div>
            </div>
          </CustomTabPanel>
          <CustomTabPanel value={value} index={3}>
            <div className="settings-stack settings-stack--tight">
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={gridParam}
                  onChange={(event) => setGrid(event.target.checked)}
                  name="grid"
                />
                Grid
              </label>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={axesParam}
                  onChange={(event) => setAxes(event.target.checked)}
                  name="axes"
                />
                Axes
              </label>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={wireParam}
                  onChange={(event) => setWire(event.target.checked)}
                  name="wire"
                />
                Output Wire
              </label>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={solidParam}
                  onChange={(event) => setSolid(event.target.checked)}
                  name="wireframe"
                />
                Wireframe
              </label>
            </div>
          </CustomTabPanel>
          {value !== DEVELOPER_TAB_INDEX && (
            <div className="settings-panel-button-row">
              <button className="settings-panel-button" type="submit">
                Save Changes
              </button>
            </div>
          )}
        </form>
        {/* Outside the form so its buttons and Enter key don't submit and close Settings */}
        {value === DEVELOPER_TAB_INDEX && (
          <div className="settings-panel-content">
            <div className="dev-setting-item">
              <div className="dev-setting-checkbox">
                <Switch
                  id="autoSaveEnabled"
                  checked={!state.autoSaveDisabled}
                  onChange={(event) => {
                    const disabled = !event.target.checked;
                    setState({ ...state, autoSaveDisabled: disabled });
                    localStorage.setItem("autoSaveDisabled", disabled);
                  }}
                  slotProps={{
                    input: {
                      role: "switch",
                      "aria-describedby": "autoSaveDisabled-description",
                    },
                  }}
                />
                <label htmlFor="autoSaveEnabled">Auto-Save</label>
                <span>{state.autoSaveDisabled ? "Off" : "On"}</span>
              </div>
              <p
                id="autoSaveDisabled-description"
                className="dev-setting-description"
              >
                Applies immediately to all projects in this browser. Save your
                changes manually while auto-save is disabled.
              </p>
            </div>
            <div className="dev-setting-item">
              <div className="dev-setting-checkbox">
                <label htmlFor="cadTimeoutSeconds">CAD Timeout</label>
                <input
                  type="number"
                  id="cadTimeoutSeconds"
                  min={10}
                  step={10}
                  value={state.cadTimeoutSeconds}
                  onChange={(event) => {
                    setState({
                      ...state,
                      cadTimeoutSeconds: event.target.value,
                    });
                    const seconds = Number(event.target.value);
                    if (!Number.isFinite(seconds) || seconds <= 0) return;
                    localStorage.setItem(CAD_TIMEOUT_STORAGE_KEY, seconds);
                    Globalvariables.cad?.setTimeoutMs(seconds * 1000);
                  }}
                  aria-describedby="cadTimeoutSeconds-description"
                  className="dev-setting-number"
                />
                <span>seconds</span>
              </div>
              <p
                id="cadTimeoutSeconds-description"
                className="dev-setting-description"
              >
                How long a CAD operation can go without reporting progress
                before it's stopped and the CAD worker restarts. Raise it if a
                slow boolean (a long Intersection or Cut) keeps timing out.
                Default {DEFAULT_CAD_TIMEOUT_SECONDS}. Applies immediately in
                this browser.
              </p>
            </div>
            <DevSettingsPanel />
          </div>
        )}
      </div>
    </div>
  );
};

export default SettingsPopUp;
