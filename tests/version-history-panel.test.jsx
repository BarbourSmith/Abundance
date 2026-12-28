/**
 * The version history's list: picking a version to look at or two to compare.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/version-history-panel.test.jsx
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import VersionHistoryPanel from "../src/components/secondary/VersionHistoryPanel.jsx";

const hoursAgo = (hours) =>
  new Date(Date.now() - hours * 3600000).toISOString();
const version = (id, message, hours) => ({
  id,
  message,
  date: hoursAgo(hours),
  author: "maker",
});
// Ten days back, so that they share a day whatever time it is now
const versions = [
  version("now", "Auto Save", 240.1),
  version("auto2", "Auto Save", 240.2),
  version("auto1", "Auto Save", 240.3),
  version("named", "AI Save: Add a brace", 240.4),
  version("first", "Initialize repo", 480),
];

let props;
const show = (changes = {}) =>
  render(<VersionHistoryPanel {...props} {...changes} />);
const rows = (role = "button") =>
  screen
    .getAllByRole(role)
    .filter((row) => row.classList.contains("version-row"));
const footer = () => within(screen.getByRole("contentinfo"));

beforeEach(() => {
  props = {
    versions,
    mode: "view",
    onModeChange: vi.fn(),
    selectedIds: ["now"],
    onPick: vi.fn(),
    status: null,
    shown: { added: true, removed: true, unchanged: true },
    onShownChange: vi.fn(),
    onRevert: vi.fn(),
    listing: "ready",
    listError: null,
    hasMore: false,
    onLoadMore: vi.fn(),
    backLabel: "Back to Editor",
    onBack: vi.fn(),
  };
});
afterEach(cleanup);

describe("looking at versions", () => {
  it("marks the current version and folds the other auto saves", () => {
    show();
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Auto save.*Current$/),
      expect.stringMatching(/^Add a brace.*AI$/),
      expect.stringMatching(/^Project created/),
    ]);
    const fold = screen.getByRole("button", { name: "2 auto saves" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold);
    expect(rows()).toHaveLength(5);
    fireEvent.click(fold);
    expect(rows()).toHaveLength(3);
  });

  it("shows the one that's selected, opening its fold", () => {
    const { rerender } = show();
    expect(rows()[0].getAttribute("aria-current")).toBe("true");
    rerender(<VersionHistoryPanel {...props} selectedIds={["auto1"]} />);
    const selected = rows().filter((row) => row.hasAttribute("aria-current"));
    expect(selected).toHaveLength(1);
    expect(rows().indexOf(selected[0])).toBe(2);
    fireEvent.click(rows()[3]);
    expect(props.onPick).toHaveBeenCalledWith("named");
  });

  it("offers to revert to any version but the current one", () => {
    const { rerender } = show();
    expect(footer().queryByRole("button")).toBeNull();
    expect(footer().getByText("This is the current version.")).toBeTruthy();
    rerender(<VersionHistoryPanel {...props} selectedIds={["named"]} />);
    expect(footer().getByText("By maker's AI agent")).toBeTruthy();
    fireEvent.click(footer().getByRole("button", { name: /Revert/ }));
    expect(props.onRevert).toHaveBeenCalledWith(versions[3]);
  });

  it("doesn't offer it to someone who can't change the project", () => {
    show({ selectedIds: ["named"], onRevert: undefined });
    expect(footer().queryByRole("button")).toBeNull();
  });

  it("lists unsaved changes first, which makes the last save one to go back to", () => {
    const withUnsaved = [{ id: "unsaved", unsaved: true }, ...versions];
    const { rerender } = show({
      versions: withUnsaved,
      selectedIds: ["unsaved"],
    });
    expect(rows()[0].textContent).toMatch(/^Unsaved changes/);
    expect(screen.queryByText("Current")).toBeNull();
    expect(footer().getByText(/haven't been saved yet/)).toBeTruthy();
    expect(footer().queryByRole("button")).toBeNull();
    rerender(
      <VersionHistoryPanel
        {...props}
        versions={withUnsaved}
        selectedIds={["now"]}
      />,
    );
    expect(footer().getByRole("button", { name: /Revert/ })).toBeTruthy();
  });
});

describe("comparing versions", () => {
  it("checks versions off, and says which is older", () => {
    show({ mode: "compare", selectedIds: ["first", "named"] });
    const boxes = rows("checkbox");
    expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "true",
    ]);
    expect(boxes[1].textContent).toMatch(/Newer$/);
    expect(boxes[2].textContent).toMatch(/Older$/);
    fireEvent.click(boxes[0]);
    expect(props.onPick).toHaveBeenCalledWith("now");
    expect(footer().queryByRole("button", { name: /Revert/ })).toBeNull();
  });

  it("asks for a second version when there's only one", () => {
    show({ mode: "compare", selectedIds: ["first"] });
    expect(footer().getByText(/Check two versions/)).toBeTruthy();
    expect(footer().queryByLabelText("Added")).toBeNull();
  });

  it("turns parts of the comparison on and off", () => {
    show({
      mode: "compare",
      selectedIds: ["first", "named"],
      shown: { added: true, removed: false, unchanged: true },
    });
    expect(footer().getByLabelText("Added").checked).toBe(true);
    expect(footer().getByLabelText("Removed").checked).toBe(false);
    fireEvent.click(footer().getByLabelText("Unchanged"));
    expect(props.onShownChange).toHaveBeenCalledWith({
      added: true,
      removed: false,
      unchanged: false,
    });
  });

  it("needs two versions", () => {
    show({ versions: versions.slice(0, 1) });
    const compare = screen.getByRole("button", { name: "Compare" });
    expect(compare.disabled).toBe(true);
    expect(compare.title).toMatch(/only one version/);
  });
});

describe("the list itself", () => {
  it("loads older versions on request", () => {
    const { rerender } = show({ hasMore: true });
    fireEvent.click(
      screen.getByRole("button", { name: "Show Older Versions" }),
    );
    expect(props.onLoadMore).toHaveBeenCalled();
    rerender(<VersionHistoryPanel {...props} hasMore listing="loading" />);
    expect(screen.getByText("Loading versions…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Older Versions/ })).toBeNull();
  });

  it("says when versions can't be loaded, and lets the user try again", () => {
    show({
      versions: [],
      listing: "failed",
      listError: "offline",
      hasMore: true,
    });
    expect(
      screen.getByText("Couldn't load the versions: offline"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(props.onLoadMore).toHaveBeenCalled();
  });

  it("says what's going on", () => {
    const { rerender } = show({ status: { text: "Loading this version…" } });
    expect(screen.getByRole("status").textContent).toBe(
      "Loading this version…",
    );
    rerender(
      <VersionHistoryPanel
        {...props}
        status={{ text: "Oh no", isError: true }}
      />,
    );
    expect(screen.getByRole("status").className).toContain("is-error");
  });
});

describe("branches", () => {
  const branchMenu = () => ({
    name: "main",
    busy: null,
    items: () => [
      { heading: "Switch to" },
      { label: "main", icon: "check", onClick: vi.fn() },
      { label: "idea", icon: "branch", onClick: props.onSwitch },
    ],
  });

  it("aren't mentioned unless the page has some to offer", () => {
    show({ mode: "compare", selectedIds: ["now", "first"] });
    expect(screen.queryByRole("button", { name: /Branch/ })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("names the one that's shown, and opens a menu of the others", () => {
    props.onSwitch = vi.fn();
    show({ branchMenu: branchMenu() });
    fireEvent.click(screen.getByRole("button", { name: "Branch: main" }));
    const menu = within(screen.getByRole("menu"));
    expect(
      menu.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["main", "idea"]);
    fireEvent.click(menu.getByRole("menuitem", { name: "idea" }));
    expect(props.onSwitch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("offers another branch to compare with, only when comparing", () => {
    const more = { otherBranches: ["idea"], onOtherBranchChange: vi.fn() };
    const { unmount } = show(more);
    expect(screen.queryByRole("combobox")).toBeNull();
    unmount();

    show({ ...more, mode: "compare", selectedIds: ["now", "first"] });
    const choice = screen.getByRole("combobox");
    expect(choice.value).toBe("");
    expect(rows("checkbox")).toHaveLength(3);
    fireEvent.change(choice, { target: { value: "idea" } });
    expect(more.onOtherBranchChange).toHaveBeenCalledWith("idea");
    fireEvent.change(choice, { target: { value: "" } });
    expect(more.onOtherBranchChange).toHaveBeenLastCalledWith(null);
  });

  it("shows what two branches differ in, in place of the versions", () => {
    const onPullRequest = vi.fn();
    show({
      mode: "compare",
      selectedIds: [],
      otherBranches: ["idea"],
      otherBranch: "idea",
      branchSides: { base: "main", head: "idea" },
      onPullRequest,
    });
    expect(screen.queryAllByRole("checkbox", { name: /Save/ })).toEqual([]);
    expect(document.querySelectorAll(".version-row")).toHaveLength(0);
    expect(footer().getByText("main").tagName).toBe("STRONG");
    expect(footer().getByText("idea").tagName).toBe("STRONG");
    expect(footer().getAllByRole("checkbox")).toHaveLength(3); // the parts
    fireEvent.click(
      footer().getByRole("button", { name: "Open Pull Request" }),
    );
    expect(onPullRequest).toHaveBeenCalledTimes(1);
  });

  it("leaves pull requests to those who can open one", () => {
    show({
      mode: "compare",
      selectedIds: [],
      otherBranches: ["idea"],
      otherBranch: "idea",
      branchSides: { base: "main", head: "idea" },
    });
    expect(screen.queryByRole("button", { name: /Pull Request/ })).toBeNull();
  });

  it("can compare with a branch though there's only one version here", () => {
    show({ versions: versions.slice(0, 1), otherBranches: ["idea"] });
    expect(screen.getByRole("button", { name: "Compare" }).disabled).toBe(
      false,
    );
  });
});
