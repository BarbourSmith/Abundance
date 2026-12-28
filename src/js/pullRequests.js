/** Checking, accepting and closing pull requests between projects. */
import { withGitHubToken } from "./indexApi.js";
import { NO_CACHE, sameRepo } from "./pullRequestSync.js";

const UPDATE_ITEM_URL =
  "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/update-item";
const CHECKS = 10;
const CHECK_EVERY_MS = 2000;

/**
 * @typedef {object} PullRequestRef
 * @property {string} baseOwner
 * @property {string} baseRepo
 * @property {number|string} number
 */

/**
 * Fetches a pull request, waiting while GitHub computes whether it can merge.
 * Pass the head commit after a push: until GitHub has caught up, it reports
 * the mergeability of the previous commit.
 * @param {object} octo - Authorized Octokit instance
 * @param {PullRequestRef} ref
 * @param {string} [expectedHeadSha]
 * @returns {Promise<{pr: object, hasConflicts: boolean}>}
 */
export async function fetchPullRequest(
  octo,
  { baseOwner, baseRepo, number },
  expectedHeadSha,
) {
  let pr;
  for (let check = 0; check < CHECKS; check++) {
    if (check > 0) {
      await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS));
    }
    ({ data: pr } = await octo.request(
      "GET /repos/{owner}/{repo}/pulls/{pull_number}",
      {
        owner: baseOwner,
        repo: baseRepo,
        pull_number: number,
        headers: NO_CACHE,
      },
    ));
    const headCaughtUp = !expectedHeadSha || pr.head.sha === expectedHeadSha;
    if (headCaughtUp && pr.mergeable !== null && pr.mergeable !== undefined) {
      break;
    }
  }
  return {
    pr,
    hasConflicts: pr.mergeable === false || pr.mergeable_state === "dirty",
  };
}

/** Takes a merged pull request off the list the projects page shows. */
async function updateListedPullRequests(octo, { baseOwner, baseRepo, number }) {
  const { data: open } = await octo.request("GET /repos/{owner}/{repo}/pulls", {
    owner: baseOwner,
    repo: baseRepo,
    state: "open",
    per_page: 100,
  });
  const pullRequests = open
    .map((pr) => ({
      owner: pr.head.repo?.owner?.login,
      repo: pr.head.repo?.name,
      branch: pr.head.ref,
      pullRequestNumber: pr.number,
      url: pr.html_url,
    }))
    .filter((pr) => pr.pullRequestNumber !== Number(number));
  await fetch(UPDATE_ITEM_URL, {
    method: "POST",
    body: JSON.stringify(
      await withGitHubToken({
        owner: baseOwner,
        repoName: baseRepo,
        attributeUpdates: { pullRequests },
      }),
    ),
  });
}

/**
 * Merges a pull request.
 * @param {object} octo - Authorized Octokit instance
 * @param {PullRequestRef & {headOwner: string, headRepo: string,
 *   baseBranch: string, headBranch: string}} ref
 * @param {string} headSha - The commit to merge: GitHub refuses if the pull
 *   request has moved past it, so nothing is merged unseen
 * @returns {Promise<string>} The base's commit afterwards
 */
export async function mergePullRequest(octo, ref, headSha) {
  const { data } = await octo.request(
    "PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge",
    {
      owner: ref.baseOwner,
      repo: ref.baseRepo,
      pull_number: ref.number,
      sha: headSha,
      commit_title: sameRepo(ref)
        ? `Merge ${ref.headBranch} into ${ref.baseBranch}`
        : `Merge pull request from ${ref.headOwner}/${ref.headRepo}`,
      headers: { "X-GitHub-Api-Version": "2026-03-10" },
    },
  );
  // It's merged, whether or not the list can be updated
  await updateListedPullRequests(octo, ref).catch((error) =>
    console.error("Error updating project PR list:", error),
  );
  return data.sha;
}

/**
 * Closes a pull request without merging it.
 * @param {object} octo - Authorized Octokit instance
 * @param {PullRequestRef} ref
 * @param {string} [comment] - Left on the pull request
 */
export async function closePullRequest(
  octo,
  { baseOwner, baseRepo, number },
  comment = "",
) {
  await octo.request("PATCH /repos/{owner}/{repo}/pulls/{pull_number}", {
    owner: baseOwner,
    repo: baseRepo,
    pull_number: number,
    state: "closed",
  });
  if (!comment.trim()) return;
  await octo.request(
    "POST /repos/{owner}/{repo}/issues/{issue_number}/comments",
    {
      owner: baseOwner,
      repo: baseRepo,
      issue_number: number,
      body: comment,
    },
  );
}
