/**
 * The settings window: saving keeps the project's description whichever
 * section is open, and a slider stays the same element while it's dragged.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/settings-popup.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/components/secondary/DevSettingsModal.jsx", () => ({
  DevSettingsPanel: () => null,
}));

import SettingsPopUp from "../src/components/secondary/SettingsPopUp.jsx";
import GlobalVariables from "../src/js/globalvariables.js";

const before = {
  currentAWSnode: GlobalVariables.currentAWSnode,
  topLevelMolecule: GlobalVariables.topLevelMolecule,
  canvasFont: GlobalVariables.canvasFont,
};

const props = {
  setSettingsPopUp: vi.fn(),
  saveProject: vi.fn(),
  setSaveState() {},
  setSavePopUp() {},
  setShortCuts() {},
};

beforeEach(() => {
  GlobalVariables.currentAWSnode = {
    repoName: "Test",
    description: "A wall anchor",
    topics: ["cnc"],
    dateCreated: "2024-01-01",
  };
  GlobalVariables.topLevelMolecule = { unitsKey: "MM", disable() {} };
});

afterEach(() => {
  cleanup();
  Object.assign(GlobalVariables, before);
  localStorage.removeItem("canvasFont");
  vi.clearAllMocks();
});

const submit = () => fireEvent.submit(document.querySelector("form"));

describe("the settings window", () => {
  it("keeps the description when saving from another section", () => {
    render(<SettingsPopUp {...props} initialTab={1} />);
    submit();
    expect(props.saveProject).toHaveBeenCalledOnce();
    expect(GlobalVariables.currentAWSnode.description).toBe("A wall anchor");
    expect(GlobalVariables.currentAWSnode.topics).toEqual(["cnc"]);
  });

  it("saves an edited description, and drops it when closed instead", () => {
    const { unmount } = render(<SettingsPopUp {...props} initialTab={2} />);
    const edit = () =>
      fireEvent.change(document.querySelector("#project-description"), {
        target: { value: "Edited" },
      });
    edit();
    unmount();
    expect(GlobalVariables.currentAWSnode.description).toBe("A wall anchor");

    render(<SettingsPopUp {...props} initialTab={2} />);
    edit();
    submit();
    expect(GlobalVariables.currentAWSnode.description).toBe("Edited");
  });

  it("keeps the slider in place while it changes", () => {
    render(<SettingsPopUp {...props} initialTab={1} />);
    const slider = document.querySelector("input[name=fontSize]");
    fireEvent.change(slider, { target: { value: "20" } });
    expect(document.querySelector("input[name=fontSize]")).toBe(slider);
    expect(GlobalVariables.canvasFont).toContain("20px");
  });
});
