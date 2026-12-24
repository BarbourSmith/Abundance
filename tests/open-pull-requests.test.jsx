/**
 * Open pull requests on the projects page and in the editor's top bar.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/open-pull-requests.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ProjectCard from "../src/components/secondary/ProjectCard.jsx";
import PRNotificationIcon from "../src/components/secondary/PRNotificationIcon.jsx";
import PullRequestNotice from "../src/components/secondary/PullRequestNotice.jsx";
import {
  listOpenPullRequests,
  withOpenPullRequests,
} from "../src/js/openPullRequests.js";

beforeEach(() => localStorage.removeItem("abundance-dismissed-pull-requests"));
afterEach(cleanup);

const found = (repo, number) => ({
  repository_url: `https://api.github.com/repos/Ada/${repo}`,
  number,
  title: `Change ${number}`,
  user: { login: "bo" },
  created_at: "2026-12-20T10:00:00Z",
  html_url: `https://github.com/Ada/${repo}/pull/${number}`,
});

it("puts GitHub's open pull requests on the projects, over the index's", async () => {
  const octo = {
    request: vi.fn(async () => ({
      data: { items: [found("Lamp", 4), found("Lamp", 3)] },
    })),
  };
  const open = await listOpenPullRequests(octo, "Ada");
  expect(octo.request.mock.calls[0][1].q).toContain("user:Ada");

  const answer = {
    repos: [
      { owner: "ada", repoName: "lamp" },
      { owner: "ada", repoName: "sofa", pullRequests: [{ repo: "old" }] },
      { owner: "ada", repoName: "table" },
    ],
  };
  const { repos } = withOpenPullRequests(answer, open);
  expect(repos[0].pullRequests.map((pr) => pr.pullRequestNumber)).toEqual([
    4, 3,
  ]);
  expect(repos[1].pullRequests).toEqual([]); // closed since
  expect(repos[2]).toBe(answer.repos[2]);
  // Until GitHub answers, the index's stay
  expect(withOpenPullRequests(answer, undefined)).toBe(answer);
});

it("marks a project's card, only when it has any", () => {
  const { rerender } = render(<ProjectCard name="Lamp" openRequests={2} />);
  expect(screen.getByTitle("2 open pull requests")).toBeTruthy();
  rerender(<ProjectCard name="Lamp" openRequests={0} />);
  expect(screen.queryByTitle(/open pull request/)).toBeNull();
});

it("tells about a pull request until dismissed, and again about a new one", () => {
  const onReview = vi.fn();
  const request = (number) => ({ number, by: "bo", title: "Wider" });
  const show = (requests, project = "ada/lamp") => (
    <PullRequestNotice {...{ project, requests, onReview }} />
  );
  const { rerender, unmount } = render(show([request(3)]));
  expect(screen.getByRole("status").textContent).toContain(
    "bo sent a pull request",
  );
  fireEvent.click(screen.getByText("Review"));
  expect(onReview).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByLabelText("Dismiss"));
  expect(screen.queryByRole("status")).toBeNull();
  rerender(show([request(3)], "ada/sofa"));
  expect(screen.getByRole("status")).toBeTruthy(); // another project's

  unmount();
  const again = render(show([request(3)])); // the project is opened again
  expect(screen.queryByRole("status")).toBeNull();
  again.rerender(show([request(3), request(5)]));
  expect(screen.getByRole("status")).toBeTruthy();
});

it("refreshes the bell's list, and says when it couldn't", async () => {
  const onRefresh = vi
    .fn()
    .mockResolvedValueOnce({ isError: true })
    .mockResolvedValue({ isError: false });
  render(
    <MemoryRouter>
      <PRNotificationIcon onRefresh={onRefresh} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByTitle("0 pull requests"));
  const refresh = screen.getByLabelText("Refresh pull requests");
  fireEvent.click(refresh);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Couldn't reach GitHub",
  );
  await vi.waitFor(() => expect(refresh.disabled).toBe(false));
  fireEvent.click(refresh);
  await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
