/**
 * The panel beside a project list, about the last project pointed at.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/project-preview.test.jsx
 */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ListWithPreview,
  useProjectPreview,
} from "../src/components/secondary/ProjectPreview.jsx";

const chair = {
  owner: "maker",
  repoName: "Garden_Chair",
  description: "Folds flat",
  topics: ["outdoor"],
  dateCreated: "2024-05-06T12:00:00Z",
};
const table = { owner: "maker", repoName: "Table", dateCreated: "" };
let listRenders;

function List() {
  listRenders++;
  const previewProps = useProjectPreview();
  return [chair, table].map((node) => (
    <a key={node.repoName} href="#x" {...previewProps(node)}>
      {node.repoName}
    </a>
  ));
}
const panel = () => screen.getByRole("complementary").textContent;
const wait = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  listRenders = 0;
  render(
    <ListWithPreview>
      <List />
    </ListWithPreview>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows the project pointed at, and keeps it after leaving", async () => {
  expect(panel()).toContain("Point at a project");
  fireEvent.mouseEnter(screen.getByText("Garden_Chair"));
  await wait(200);
  const details = ["Garden Chair", "maker", "Folds flat", "outdoor", "2024"];
  for (const text of details) expect(panel()).toContain(text);

  fireEvent.mouseLeave(screen.getByText("Garden_Chair"));
  await wait(1000);
  expect(panel()).toContain("Garden Chair");
  // Redrawing the list would reload every thumbnail
  expect(listRenders).toBe(1);
});

it("ignores projects only crossed on the way", async () => {
  fireEvent.mouseEnter(screen.getByText("Garden_Chair"));
  await wait(200);
  fireEvent.mouseEnter(screen.getByText("Table"));
  await wait(50);
  fireEvent.mouseLeave(screen.getByText("Table"));
  await wait(1000);
  expect(panel()).toContain("Garden Chair");
});

it("follows the keyboard, and copes with missing details", () => {
  fireEvent.focus(screen.getByText("Table"));
  expect(panel()).toContain("No description");
  expect(panel()).not.toContain("Invalid Date");
});
