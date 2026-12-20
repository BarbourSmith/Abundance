/**
 * The small windows the top bar's menus open: share link, project name
 * (rename and duplicate) and bug report.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/top-bar-dialogs.test.jsx
 */
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";

const submitBugReport = vi.hoisted(() => vi.fn());
vi.mock("../src/js/bugReport.js", () => ({ submitBugReport }));

import BugReportDialog from "../src/components/secondary/BugReportDialog.jsx";
import ProjectNameDialog from "../src/components/secondary/ProjectNameDialog.jsx";
import SaveVersionDialog from "../src/components/secondary/SaveVersionDialog.jsx";
import ShareDialog from "../src/components/secondary/ShareDialog.jsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  submitBugReport.mockReset();
});

const button = (name) => screen.getByRole("button", { name });
const submit = () => fireEvent.submit(document.querySelector("form"));

describe("the project name window", () => {
  function open() {
    const handlers = { onClose: vi.fn(), onConfirm: vi.fn() };
    render(
      <ProjectNameDialog
        title="Rename project"
        action="Rename"
        initialName="Box"
        {...handlers}
      />,
    );
    return { ...handlers, field: screen.getByLabelText("New project name") };
  }

  it("gives the name as GitHub will have it", () => {
    const { field, onConfirm } = open();
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "Big box" } });
    submit();
    expect(onConfirm).toHaveBeenCalledWith("Big_box");
  });

  it("explains a name GitHub won't take", () => {
    const { field, onConfirm } = open();
    fireEvent.change(field, { target: { value: "Box!" } });
    submit();
    expect(screen.getByRole("alert").textContent).toContain("can only contain");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("doesn't go ahead on Enter when Cancel has the focus", () => {
    const { onConfirm } = open();
    // Uncancelled, the browser presses the focused button
    expect(fireEvent.keyDown(button("Cancel"), { key: "Enter" })).toBe(true);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("keeps what's typed from the editor's shortcuts", () => {
    const { field, onClose } = open();
    const editor = vi.fn();
    window.addEventListener("keydown", editor);
    fireEvent.keyDown(field, { key: "a" });
    fireEvent.keyDown(field, { key: "Escape" });
    window.removeEventListener("keydown", editor);
    expect(editor).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("the save version window", () => {
  it("needs a name, and gives it without stray spaces", () => {
    const onSave = vi.fn();
    render(<SaveVersionDialog onClose={() => {}} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText("Version name"), {
      target: { value: "  " },
    });
    submit();
    expect(screen.getByRole("alert").textContent).toContain("name");
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Version name"), {
      target: { value: " First prototype " },
    });
    submit();
    expect(onSave).toHaveBeenCalledWith("First prototype");
  });
});

describe("the share window", () => {
  function open() {
    GlobalVariables.currentRepo = { name: "Box", owner: { login: "tester" } };
    render(<ShareDialog onClose={() => {}} />);
    return `${window.location.origin}/run/tester/Box`;
  }

  it("copies the link", async () => {
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const url = open();
    fireEvent.click(button("Copy link"));
    await waitFor(() => button("Copied"));
    expect(write).toHaveBeenCalledWith(url);
  });

  it("selects the link when the clipboard isn't allowed", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error());
    const url = open();
    fireEvent.click(button("Copy link"));
    const field = screen.getByLabelText("Link");
    await waitFor(() => expect(field.selectionEnd).toBe(url.length));
    expect(screen.queryByText("Copied")).toBeNull();
  });
});

describe("the bug report window", () => {
  it("needs a title, then links to the report", async () => {
    let finish;
    submitBugReport.mockReturnValue(new Promise((done) => (finish = done)));
    render(<BugReportDialog onClose={() => {}} octokit="octokit" />);
    submit();
    expect(screen.getByRole("alert").textContent).toContain("title");
    expect(submitBugReport).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "It broke" },
    });
    button("Submit report").focus();
    submit();
    // The button is disabled now, but Escape still has to reach the window
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    finish("https://example.com/issues/1");
    const link = await screen.findByRole("link");
    expect(link.href).toBe("https://example.com/issues/1");
    expect(submitBugReport.mock.calls[0][1].title).toBe("It broke");
  });
});
