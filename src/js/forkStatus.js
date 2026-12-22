/**
 * How a forked project compares with the repository it was forked from, and
 * bringing the parent's changes into the fork.
 */
import GlobalVariables from "./globalvariables.js";
import { NO_CACHE, syncHeadWithBase } from "./pullRequestSync.js";

/**
 * The fork's repository data from GitHub. The project index's parentRepo field
 * can be written by anyone, so the parent always comes from GitHub itself.
 * Reuses the data the project load already fetched when it is for this repo.
 */
export async function getRepo(octo, owner, repo) {
  const loaded = GlobalVariables.currentRepo;
  if (
    loaded?.parent &&
    // Only fetched with the user's token does it say whether they can push
    loaded.permissions &&
    loaded.owner?.login?.toLowerCase() === owner.toLowerCase() &&
    loaded.name?.toLowerCase() === repo.toLowerCase()
  ) {
    return loaded;
  }
  const { data } = await octo.request("GET /repos/{owner}/{repo}", {
    owner,
    repo,
  });
  return data;
}

/**
 * Counts the commits a fork is ahead of and behind its parent.
 *
 * @param {object} octo - Authorized Octokit instance
 * @param {{owner: string, repo: string}} fork
 * @returns {Promise<null | {aheadBy: number, behindBy: number, parentOwner: string,
 *   parentRepo: string, owner: string, repo: string, branch: string, canPush: boolean}>}
 *   null when GitHub doesn't list the repo as a fork.
 */
export async function fetchForkStatus(octo, { owner, repo }) {
  const repoData = await getRepo(octo, owner, repo);
  const parent = repoData.parent;
  if (!parent) return null;
  const branch = repoData.default_branch || "main";
  // Values go in params, not the route: Octokit would read ":branch" in
  // "owner:branch" as a placeholder.
  const { data: compare } = await octo.request(
    "GET /repos/{owner}/{repo}/compare/{basehead}",
    {
      owner: parent.owner.login,
      repo: parent.name,
      basehead: `${parent.default_branch || branch}...${repoData.owner.login}:${branch}`,
      // Only the counts are needed, not the commit list or file diffs
      per_page: 1,
      headers: NO_CACHE,
    },
  );
  return {
    aheadBy: compare.ahead_by,
    behindBy: compare.behind_by,
    parentOwner: parent.owner.login,
    parentRepo: parent.name,
    owner: repoData.owner.login,
    repo: repoData.name,
    branch,
    parentBranch: parent.default_branch || branch,
    canPush: Boolean(repoData.permissions?.push),
  };
}

/**
 * Brings the parent's changes into the fork with the same merge the Pull
 * Request page uses. Where the fork and its parent changed the same value, the
 * parent's value wins: the user has already agreed that fork-only changes may
 * be lost.
 *
 * @param {object} octo - Authorized Octokit instance
 * @param {object} status - A result of fetchForkStatus
 * @returns {Promise<string>} The fork branch's commit afterwards
 */
export async function syncForkWithParent(octo, status) {
  const options = {
    baseOwner: status.parentOwner,
    baseRepo: status.parentRepo,
    headOwner: status.owner,
    headRepo: status.repo,
    branch: status.branch,
  };
  let result = await syncHeadWithBase(octo, options);
  if (result.status === "conflicts") {
    const resolutions = Object.fromEntries(
      result.conflicts.map((conflict) => [conflict.id, "main"]),
    );
    result = await syncHeadWithBase(octo, { ...options, resolutions });
    if (result.status === "conflicts") {
      throw new Error(
        `${status.parentOwner}/${status.parentRepo} changed while syncing. Please try again.`,
      );
    }
  }
  return result.headSha;
}

/**
 * Makes the fork's branch point at its parent's latest commit, as GitHub's
 * "Discard commits" does: the fork ends up identical to its parent, and its
 * own commits are no longer on the branch. Only call this once the user has
 * agreed to lose them.
 *
 * @param {object} octo - Authorized Octokit instance
 * @param {object} status - A result of fetchForkStatus
 * @returns {Promise<string>} The fork branch's commit afterwards
 */
export async function resetForkToParent(octo, status) {
  const { data: parentRef } = await octo.request(
    "GET /repos/{owner}/{repo}/git/ref/{ref}",
    {
      owner: status.parentOwner,
      repo: status.parentRepo,
      ref: `heads/${status.parentBranch || status.branch}`,
      headers: NO_CACHE,
    },
  );
  const sha = parentRef.object.sha;
  await octo.request("PATCH /repos/{owner}/{repo}/git/refs/{ref}", {
    owner: status.owner,
    repo: status.repo,
    ref: `heads/${status.branch}`,
    sha,
    force: true,
  });
  return sha;
}
