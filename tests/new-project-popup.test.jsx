/**
 * The new project form: it creates a project from what was entered, and
 * explains a bad name instead of creating one.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/new-project-popup.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const createProject = vi.hoisted(() => vi.fn(() => new Promise(() => {})));
vi.mock("../src/contexts/index.js", () => ({
  useProject: () => ({ createProject }),
}));

import NewProjectPopUp from "../src/components/secondary/NewProjectPopUp.jsx";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function open(props) {
  const setExportPopUp = vi.fn();
  render(
    <MemoryRouter>
      <NewProjectPopUp {...{ setExportPopUp, exporting: false, ...props }} />
    </MemoryRouter>,
  );
  return { setExportPopUp };
}

const fill = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.submit(document.querySelector("form"));

describe("the new project window", () => {
  it("creates a project from the fields", () => {
    open();
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    fill("Name", "Wall anchor");
    fill("Description", "Holds things up");
    fill("Units", "Inches");
    submit();

    const [, [name, , description, license, units], , exporting] =
      createProject.mock.calls[0];
    expect([name, description, units]).toEqual([
      "Wall_anchor",
      "Holds things up",
      "Inches",
    ]);
    expect(license).toBe(screen.getByLabelText("License").value);
    expect(exporting).toBe(false);
    expect(screen.getByRole("button", { name: /Creating/ }).disabled).toBe(
      true,
    );
  });

  it("adds a typed tag on Enter, without submitting", () => {
    open();
    fill("Name", "anchor");
    const tags = screen.getByLabelText("Tags");
    const enter = () => fireEvent.keyDown(tags, { key: "Enter" });
    fill("Tags", "shelf");
    // Uncancelled, Enter would submit the form
    expect(enter()).toBe(false);
    expect(enter()).toBe(false);
    // A tag that's already there has nothing to add
    fill("Tags", "shelf");
    expect(enter()).toBe(false);
    expect(createProject).not.toHaveBeenCalled();

    fill("Tags", "");
    submit();
    expect(createProject.mock.calls[0][1][1]).toEqual(["shelf"]);
  });

  it("explains a bad name and creates nothing", () => {
    open();
    fill("Name", "wall anchor!");
    submit();
    expect(screen.getByRole("alert").textContent).toContain("can only contain");
    expect(createProject).not.toHaveBeenCalled();
  });

  it("says it's exporting, and closes on Escape", () => {
    const { setExportPopUp } = open({ exporting: true });
    expect(
      screen.getByRole("dialog", { name: "Export molecule to GitHub" }),
    ).not.toBeNull();
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
    expect(setExportPopUp).toHaveBeenCalledWith(false);
  });
});
