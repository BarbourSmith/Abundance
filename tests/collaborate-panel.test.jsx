/**
 * The Collaborate tab's panel and the switch that opens it.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/collaborate-panel.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { page } from "@vitest/browser/context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../src/js/globalvariables.js";
import CollaboratePanel, {
  ComparisonKey,
} from "../src/components/secondary/CollaboratePanel.jsx";
import { CanvasTabs } from "../src/components/secondary/CanvasSwitch.jsx";

const change = {
  id: 4,
  name: "Top",
  state: "changed",
  detail: "Diameter 749, now 900",
  parts: [],
};
const request = {
  number: 7,
  by: "sam",
  title: "Wider top",
  description: "It fits my patio.",
  date: new Date().toISOString(),
};
const fork = {
  parentOwner: "maker",
  parentRepo: "Lamp",
  isAhead: true,
  isBehind: true,
  mine: { changes: [change] },
  theirs: { changes: [{ ...change, name: "Sides" }], both: ["Height"] },
  sent: null,
  headSha: "a",
};
const project = (over) => ({ copies: 2, requests: [], fork: null, ...over });
const actions = {
  getTheirs: vi.fn(),
  send: vi.fn(),
  takeBack: vi.fn(),
  accept: vi.fn(),
  decline: vi.fn(),
};
const onCompareWith = vi.fn();
const show = (props) =>
  render(
    <CollaboratePanel
      project={null}
      request={null}
      comparison={null}
      busy={null}
      question={null}
      note={null}
      status={null}
      shareUrl="https://example.com/run/me/Lamp"
      onPoint={vi.fn()}
      onOpen={vi.fn()}
      actions={actions}
      onCompareWith={onCompareWith}
      {...props}
    />,
  );
const button = (name) => screen.queryByRole("button", { name });

// Narrow bars hide the pressed tab
beforeEach(() => page.viewport(1200, 760));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("compares a copy with its original, and sends the changes", () => {
  show({ project: project({ fork }) });
  expect(screen.getByText("maker changed 1 thing since")).toBeTruthy();
  expect(screen.getByText("You changed 1 thing")).toBeTruthy();
  fireEvent.click(button("Get them"));
  expect(actions.getTheirs).toHaveBeenCalled();

  fireEvent.click(button("Send my changes"));
  expect(button("Send").disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("What did you change, and why?"), {
    target: { value: "Wider top" },
  });
  fireEvent.click(button("Send"));
  expect(actions.send).toHaveBeenCalledWith("Wider top");
  // Closing the form again must not break the page
  fireEvent.click(button("Cancel"));
  expect(button("Send my changes")).toBeTruthy();
});

it("shows the original's changes before they are taken", () => {
  const onOpen = vi.fn();
  show({ project: project({ fork }), onOpen });
  fireEvent.click(button("See them"));
  expect(onOpen).toHaveBeenCalledWith("theirs");
  cleanup();
  show({ project: project({ fork }), onOpen, seesTheirs: true });
  expect(screen.getByText("What maker changed")).toBeTruthy();
  expect(screen.getByText("Sides")).toBeTruthy();
  expect(screen.getByText(/You also changed Height/)).toBeTruthy();
  fireEvent.click(button("Get their changes"));
  expect(actions.getTheirs).toHaveBeenCalled();
  fireEvent.click(button("‹ Your changes"));
  expect(onOpen).toHaveBeenLastCalledWith(null);
});

it("shows what became of changes that were sent", () => {
  const sent = { ...request, headSha: "a", url: "https://github.com/pr/7" };
  const withSent = (state, over) =>
    project({ fork: { ...fork, sent: { ...sent, state }, ...over } });
  show({ project: withSent("waiting") });
  expect(button("Send my changes")).toBeNull();
  fireEvent.click(button("Take it back"));
  expect(actions.takeBack).toHaveBeenCalled();
  cleanup();
  show({ project: withSent("closed") });
  expect(screen.getByText(/didn't take the changes/)).toBeTruthy();
  expect(button("Send my changes")).toBeTruthy();
  cleanup();
  show({ project: withSent("accepted", { isAhead: false }) });
  expect(screen.getByText(/accepted the changes/)).toBeTruthy();
});

it("doesn't open the form again when changes are taken back", () => {
  const panel = (sent) => (
    <CollaboratePanel
      project={project({ fork: { ...fork, sent } })}
      actions={actions}
    />
  );
  const { rerender } = render(panel(null));
  fireEvent.click(button("Send my changes"));
  rerender(panel({ ...request, state: "waiting" }));
  rerender(panel({ ...request, state: "closed" }));
  expect(button("Send my changes")).toBeTruthy();
});

it("asks about each thing both sides changed", () => {
  const answer = vi.fn();
  const conflict = (id) => ({
    id,
    label: `Circle ${id}`,
    main: "10",
    head: "20",
  });
  show({
    project: project({ fork }),
    question: {
      conflicts: [conflict("a"), conflict("b")],
      mine: "head",
      answer,
    },
  });
  fireEvent.click(button(/^Mine: .*20/));
  expect(answer).not.toHaveBeenCalled();
  fireEvent.click(button(/^maker: .*10/));
  expect(answer).toHaveBeenCalledWith({ a: "head", b: "main" });
});

it("accepts or declines a request once it can be seen", () => {
  const onPoint = vi.fn();
  const props = { project: project({ requests: [request] }), request, onPoint };
  show(props);
  expect(button("Accept").disabled).toBe(true);
  cleanup();
  show({ ...props, comparison: { changes: [change] } });
  fireEvent.pointerEnter(screen.getByText("Top").closest("[tabindex]"), {
    pointerType: "mouse",
  });
  expect(onPoint).toHaveBeenLastCalledWith(change);
  fireEvent.click(button("Accept"));
  expect(actions.accept).toHaveBeenCalled();
  fireEvent.click(button("Decline"));
  fireEvent.change(screen.getByLabelText("Tell sam why (optional)"), {
    target: { value: "Too wide" },
  });
  fireEvent.click(button("Decline"));
  expect(actions.decline).toHaveBeenCalledWith("Too wide");
});

it("compares a branch with the main one, and merges it", () => {
  const onOpen = vi.fn();
  const branch = {
    ...fork,
    isBranch: true,
    branch: "taller",
    parentBranch: "main",
  };
  const onBranch = (over) =>
    project({ branch: "main", openBranch: "taller", fork: branch, ...over });
  show({ project: onBranch() });
  expect(screen.getByText("Compared with main")).toBeTruthy();
  expect(screen.getByText("main changed 1 thing since")).toBeTruthy();
  expect(button(/^Compare with/)).toBeNull(); // not a copy
  fireEvent.click(button("Open a pull request into main"));
  fireEvent.click(button("Open"));
  expect(actions.send).toHaveBeenCalledWith("");
  cleanup();

  // Once it's open, it's shown there and not also in the list
  const own = { ...request, isFromBranch: true, headBranch: "taller" };
  show({
    project: onBranch({
      isCopy: true,
      requests: [own],
      fork: { ...branch, sent: { ...own, state: "waiting" } },
    }),
    onOpen,
  });
  expect(screen.queryByText("From your branches")).toBeNull();
  fireEvent.click(button("Compare with the original instead"));
  expect(onCompareWith).toHaveBeenCalledWith(true);
  fireEvent.click(button("Merge…"));
  expect(onOpen).toHaveBeenCalledWith(7);
  cleanup();

  const opened = {
    project: onBranch({ requests: [own] }),
    request: own,
    comparison: { changes: [change] },
  };
  show(opened);
  fireEvent.click(button("Merge into main"));
  expect(actions.accept).toHaveBeenCalled();
  fireEvent.click(button("Close it"));
  expect(actions.decline).toHaveBeenCalledWith("");
  cleanup();

  const answer = vi.fn();
  const conflicts = [{ id: "a", label: "Top", main: "10", head: "20" }];
  show({ ...opened, question: { conflicts, mine: "main", answer } });
  expect(screen.getByText("Both branches changed Top")).toBeTruthy();
  fireEvent.click(button(/^taller: .*20/));
  expect(answer).toHaveBeenCalledWith({ a: "head" });
});

it("lists what people sent apart from the user's own branches", () => {
  const own = {
    ...request,
    number: 8,
    title: "Taller",
    isFromBranch: true,
    headBranch: "taller",
  };
  show({ project: project({ requests: [request, own] }) });
  expect(screen.getByText("1 person sent you changes")).toBeTruthy();
  expect(screen.getByText("From your branches")).toBeTruthy();
  cleanup();
  show({ project: project({ requests: [own] }) });
  expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
    "From your branches",
  );
});

it("offers to share a project nobody has worked on", () => {
  show({ project: project({ copies: 0 }) });
  expect(screen.getByText("Build it with others")).toBeTruthy();
  expect(screen.getByText("Nobody has made a copy yet.")).toBeTruthy();
  expect(screen.getByLabelText("Link to your project").value).toBe(
    "https://example.com/run/me/Lamp",
  );
});

it("counts what is waiting on the switch", () => {
  const onSelect = vi.fn();
  render(<CanvasTabs selected="design" waiting={2} onSelect={onSelect} />);
  fireEvent.click(button(/Collaborate/));
  fireEvent.click(button("Design")); // open already
  expect(onSelect.mock.calls).toEqual([["collaborate"]]);
  expect(screen.getByLabelText("2 waiting")).toBeTruthy();
  cleanup();
  render(
    <CanvasTabs selected="design" canCollaborate={false} onSelect={onSelect} />,
  );
  expect(button(/Collaborate/)).toBeNull();
});

it("offers the way back while the model shows a clicked atom", () => {
  const onBack = vi.fn();
  render(<ComparisonKey shown={{}} onShownChange={vi.fn()} onBack={onBack} />);
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  fireEvent.click(button("Back to the comparison"));
  expect(onBack).toHaveBeenCalled();
});
