/**
 * The top bar's Collaborate menu.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/collaborate-menu.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CollaborateMenu from "../src/components/secondary/CollaborateMenu.jsx";
import GlobalVariables from "../src/js/globalvariables.js";

const NOTHING = { count: 0, requests: [] };
const request = (number) => ({ number, by: "ann", title: "Wider legs" });

function open(waiting) {
  const onOpen = vi.fn();
  const onOpenBranches = vi.fn();
  render(<CollaborateMenu {...{ waiting, onOpen, onOpenBranches }} />);
  fireEvent.click(screen.getByRole("button", { name: /^Collaborate/ }));
  return { onOpen, onOpenBranches };
}
const labels = () =>
  screen.getAllByRole("menuitem").map((item) => item.textContent);

beforeEach(() => {
  GlobalVariables.currentRepo = { name: "Box" };
});
afterEach(() => {
  cleanup();
  GlobalVariables.currentRepo = null;
  GlobalVariables.currentBranch = null;
});

it.each([
  ["Changes from others", false, null],
  ["Compare with the original", true, null],
  ["Compare with the main branch", true, "wider"],
])("starts with %s", (label, fork, branch) => {
  GlobalVariables.currentRepo = { name: "Box", fork };
  GlobalVariables.currentBranch = branch;
  const { onOpen, onOpenBranches } = open(NOTHING);
  expect(labels()).toEqual([label, "Branches and versions"]);
  fireEvent.click(screen.getByText(label));
  expect(onOpen).toHaveBeenCalledWith();
  fireEvent.click(screen.getByRole("button", { name: "Collaborate" }));
  fireEvent.click(screen.getByText("Branches and versions"));
  expect(onOpenBranches).toHaveBeenCalledOnce();
});

it("counts and lists what is waiting, and opens the one picked", () => {
  // Two with the same title, and a newer original
  const { onOpen } = open({ count: 3, requests: [request(4), request(7)] });
  const button = screen.getByRole("button", { name: /^Collaborate/ });
  expect(button.getAttribute("aria-label")).toBe("Collaborate (3 waiting)");
  expect(button.textContent).toBe("3");
  expect(labels().slice(2)).toEqual([
    "The original was updated",
    "Wider legs (ann)",
    "Wider legs (ann)",
  ]);
  fireEvent.click(screen.getAllByText("Wider legs (ann)")[1]);
  expect(onOpen).toHaveBeenCalledWith(7);
});

it("waits for the project's repository", () => {
  GlobalVariables.currentRepo = null;
  open(NOTHING);
  expect(
    screen.getByText("Changes from others").closest("button").disabled,
  ).toBe(true);
});
