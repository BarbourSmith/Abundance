/**
 * The number beside a project's heart.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/like-score.test.jsx
 */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LikeScore } from "../src/components/secondary/ProjectCard.jsx";
import { likeScore } from "../src/js/likeScore.js";

afterEach(cleanup);

it("counts likes and copies the same", () => {
  expect(likeScore({ likes: 1, forks: 3 })).toBe(4);
  expect(likeScore({ forks: 2 })).toBe(2); // some records have no likes
  expect(likeScore(undefined)).toBe(0);
  const starter = { owner: "alzatin", repoName: "My-First-Project" };
  expect(likeScore({ ...starter, likes: 1, forks: 128 })).toBe(1);
});

it("shows it on a card, unless there's none", () => {
  const { rerender } = render(<LikeScore node={{ likes: 1, forks: 3 }} />);
  expect(screen.getByTitle("Likes").textContent).toContain("4");
  rerender(<LikeScore node={{ likes: 0, forks: 0 }} />);
  expect(screen.queryByTitle("Likes")).toBeNull();
});
