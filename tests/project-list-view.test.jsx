/**
 * The projects page's list: a row for each project, and headings that sort.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/project-list-view.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ProjectList,
  ProjectRow,
} from "../src/components/secondary/ProjectList.jsx";
import { shortIndexDate } from "../src/js/projectNameUtils.js";

afterEach(cleanup);

const LAMP = {
  owner: "ada",
  repoName: "Table_Lamp",
  parentRepo: "grace/Lamp",
  topics: ["abundance-tool", "light"],
  dateCreated: "03/04/2020",
  dateModified: "12/09/2020",
  likes: 1,
  forks: 3,
};

it("says what a project is, where it came from and what waits", () => {
  render(<ProjectRow node={LAMP} openRequests={2} orderType="byName" />);
  for (const text of ["Table Lamp", "Copied from grace", "light"]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  expect(screen.getByText("Dec 9, 2020")).toBeTruthy();
  expect(screen.getByTitle("Likes").textContent).toContain("4");
  expect(screen.getByText("2")).toBeTruthy();
  expect(screen.queryByText("abundance-tool")).toBeNull();
  expect(screen.queryByText("ada")).toBeNull(); // in your own list, it's you
});

it("shows the creator, and the date it's sorted by", () => {
  render(<ProjectRow node={LAMP} showCreator orderType="byDateCreated" />);
  expect(screen.getByText("ada")).toBeTruthy();
  expect(screen.getByText("Mar 4, 2020")).toBeTruthy();
});

it("sorts by the heading clicked, and marks it", () => {
  const onSort = vi.fn();
  render(<ProjectList orderType="byLikes" onSort={onSort} />);
  const heading = (name) => screen.getByRole("button", { name });
  expect(heading("Likes").getAttribute("aria-pressed")).toBe("true");
  expect(heading("Edited").getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(heading("Name"));
  expect(onSort).toHaveBeenCalledWith("byName");
  expect(screen.queryByRole("button", { name: "Made by" })).toBeNull();
});

it("writes dates short, and leaves out ones it can't read", () => {
  const thisYear = new Date().getFullYear();
  expect(shortIndexDate(`06/15/${thisYear}`)).toBe("Jun 15");
  expect(shortIndexDate(undefined)).toBe("");
});
