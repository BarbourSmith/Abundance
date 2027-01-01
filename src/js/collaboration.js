/**
 * What the Collaborate page knows about a project (see CollaborateMode.jsx):
 * how a copy differs from its original, and the changes people sent to it.
 *
 * On GitHub a copy is a fork, and changes are sent as a pull request. A branch
 * is handled as a copy of the project's default branch.
 */
import { compareProjects } from "./atomChanges.js";
import { getRepo } from "./forkStatus.js";
import { mergeProjects } from "./projectMerge.js";
import {
  fetchVersion,
  parseVersion,
  pinImportedFiles,
} from "./projectVersions.js";
import { branchTip } from "./projectBranches.js";
import { fetchPullRequest, mergePullRequest } from "./pullRequests.js";
import {
  compareBranches,
  NO_CACHE,
  openPullRequest,
  pullRequestDescription,
  pullRequestHeadMismatch,
  sameRepo,
  syncHeadWithBase,
} from "./pullRequestSync.js";

/** Sent to the window to open the page. */
export const OPEN_COLLABORATE_EVENT = "abundance-open-collaborate";

const LONGEST_TITLE = 60;

/**
 * @typedef {object} Side - One of two versions being compared
 * @property {string} id - Names it for VersionSession
 * @property {string} name - For messages
 * @property {() => Promise<object>} getProject - A fresh copy of its file
 */

/**
 * @typedef {object} Comparison
 * @property {Side} before
 * @property {Side} after
 * @property {import("./atomChanges.js").AtomChange[]} changes
 * @property {Map<string, import("./atomChanges.js").MoleculeChanges>} molecules
 */

const readProject = async (octo, version) =>
  parseVersion(await fetchVersion(octo, version));

/** A side that is exactly one saved version, with the files it had then. */
const savedSide = (name, project, version) => ({
  id: `${version.owner}/${version.repo}@${version.id}`,
  name,
  // Atoms keep and change parts of what they load
  getProject: async () => pinImportedFiles(structuredClone(project), version),
});

/** A sent pull request, as the panel shows it. */
function asRequest(pr) {
  const description = pullRequestDescription(pr.body);
  return {
    number: pr.number,
    url: pr.html_url,
    by: pr.user?.login ?? "Someone",
    title: pr.title,
    // Sent from the page, its title is how the description starts
    description: description.replace(/\.$/, "") === pr.title ? "" : description,
    date: pr.created_at,
    headOwner: pr.head.repo?.owner?.login,
    headRepo: pr.head.repo?.name,
    headBranch: pr.head.ref,
    headSha: pr.head.sha,
  };
}

/** Whether a pull request is from another branch of the project itself. */
const isFromBranch = ({ owner, repo }, { headOwner, headRepo }) =>
  sameRepo({ baseOwner: owner, baseRepo: repo, headOwner, headRepo });

/** The changes people sent to a project, newest first. */
async function listRequests(octo, { owner, repo, branch }) {
  const { data } = await octo.request("GET /repos/{owner}/{repo}/pulls", {
    owner,
    repo,
    state: "open",
    base: branch,
    per_page: 100,
    headers: NO_CACHE,
  });
  return data.map(asRequest).map((request) => ({
    ...request,
    isFromBranch: isFromBranch({ owner, repo }, request),
  }));
}

/** What messages call the two sides of a comparison. */
const sideNames = ({ isBranch, branch, parentBranch }) =>
  isBranch
    ? {
        original: `The ${parentBranch} branch`,
        own: `The ${branch} branch`,
        updated: `The ${branch} branch with what's new on ${parentBranch}`,
      }
    : {
        original: "The original",
        own: "Your copy",
        updated: "Your copy with their changes",
      };

/** The last pull request from a copy to its original, or null. */
async function lastSent(octo, fork) {
  const { data } = await octo.request("GET /repos/{owner}/{repo}/pulls", {
    owner: fork.parentOwner,
    repo: fork.parentRepo,
    state: "all",
    head: `${fork.owner}:${fork.branch}`,
    base: fork.parentBranch,
    sort: "created",
    direction: "desc",
    per_page: 1,
    headers: NO_CACHE,
  });
  if (!data[0]) return null;
  const state =
    data[0].state === "open"
      ? "waiting"
      : data[0].merged_at
        ? "accepted"
        : "closed";
  return { ...asRequest(data[0]), state };
}

/**
 * What the user's copy would become with what changed in the original since,
 * compared with what it is now. Of what both changed, it has the original's,
 * so that it can be seen; the user chooses when getting the changes.
 * @returns {Comparison & {both: string[]}} `both` names what both changed
 */
export function compareIncoming(
  { start, own, latest },
  ownVersion,
  latestVersion,
  names = sideNames({}),
) {
  let { merged, conflicts } = mergeProjects(start, latest, own);
  if (conflicts.length > 0) {
    const resolutions = Object.fromEntries(
      conflicts.map(({ id }) => [id, "main"]),
    );
    ({ merged } = mergeProjects(start, latest, own, resolutions));
  }
  return {
    before: savedSide(names.own, own, ownVersion),
    after: {
      id: `incoming@${latestVersion.id}+${ownVersion.id}`,
      name: names.updated,
      getProject: async () =>
        [ownVersion, latestVersion].reduce(
          pinImportedFiles,
          structuredClone(merged),
        ),
    },
    both: [...new Set(conflicts.map(({ label }) => label || "the project"))],
    ...compareProjects(own, merged),
  };
}

/** How a copy and its original differ from where the copy was made. */
async function compareWithOriginal(octo, fork) {
  const original = { owner: fork.parentOwner, repo: fork.parentRepo };
  const [{ baseSha, headSha, compare }, sent] = await Promise.all([
    compareBranches(octo, {
      baseOwner: fork.parentOwner,
      baseRepo: fork.parentRepo,
      headOwner: fork.owner,
      headRepo: fork.repo,
      branch: fork.branch,
      baseBranch: fork.parentBranch,
    }),
    lastSent(octo, fork),
  ]);
  const startVersion = { ...original, id: compare.merge_base_commit.sha };
  const ownVersion = { owner: fork.owner, repo: fork.repo, id: headSha };
  const latestVersion = { ...original, id: baseSha };
  const isBehind = compare.behind_by > 0;
  const names = sideNames(fork);
  const [start, own, latest] = await Promise.all([
    readProject(octo, startVersion),
    readProject(octo, ownVersion),
    isBehind ? readProject(octo, latestVersion) : null,
  ]);
  return {
    ...fork,
    headSha,
    isAhead: compare.ahead_by > 0,
    isBehind,
    mine: {
      before: savedSide(names.original, start, startVersion),
      after: savedSide(names.own, own, ownVersion),
      ...compareProjects(start, own),
    },
    theirs: isBehind
      ? compareIncoming(
          { start, own, latest },
          ownVersion,
          latestVersion,
          names,
        )
      : null,
    sent,
  };
}

/** A copy compared with its original, or with the error that prevented it. */
async function loadFork(octo, fork) {
  try {
    return await compareWithOriginal(octo, fork);
  } catch (error) {
    // What people sent can still be looked at
    console.error("Couldn't compare the copy with its original:", error);
    return { ...fork, error: error.message, isAhead: false, isBehind: false };
  }
}

/** Whether a project still has a branch. */
async function hasBranch(octo, project) {
  try {
    await branchTip(octo, project);
    return true;
  } catch (error) {
    if (error?.status === 404) return false;
    throw error;
  }
}

/**
 * @param {object} octo - Authorized Octokit instance
 * @param {object} project - One of the user's own
 * @param {string} project.owner
 * @param {string} project.repo
 * @param {string|null} [project.openBranch] - The branch to look at, if not
 *   the default one. It's compared with that.
 * @param {boolean} [project.withOriginal] - Compare the branch of a copy with
 *   the copy's original instead
 * @returns {Promise<object>} `branch` is the default one, and `openBranch`
 *   null if it's that or is gone. `fork.error` replaces a comparison if the
 *   other side couldn't be read.
 */
export async function loadCollaboration(
  octo,
  { owner, repo, openBranch = null, withOriginal = false },
) {
  const { data } = await octo.request("GET /repos/{owner}/{repo}", {
    owner,
    repo,
    headers: NO_CACHE,
  });
  const branch = data.default_branch || "main";
  const project = { owner: data.owner.login, repo: data.name, branch };
  const isOnBranch =
    !!openBranch &&
    openBranch !== branch &&
    (await hasBranch(octo, { owner, repo, branch: openBranch }));
  const shownBranch = isOnBranch ? openBranch : branch;
  const own = { ...project, branch: shownBranch };
  let fork = null;
  if (isOnBranch && !(withOriginal && data.parent)) {
    fork = {
      ...own,
      isBranch: true,
      parentOwner: project.owner,
      parentRepo: project.repo,
      parentBranch: branch,
    };
  } else if (data.parent) {
    fork = {
      ...own,
      parentOwner: data.parent.owner.login,
      parentRepo: data.parent.name,
      parentBranch: data.parent.default_branch || branch,
    };
  }
  const [requests, compared] = await Promise.all([
    listRequests(octo, project),
    fork && loadFork(octo, fork),
  ]);
  return {
    ...project,
    openBranch: isOnBranch ? openBranch : null,
    isCopy: !!data.parent,
    copies: data.forks_count ?? 0,
    requests,
    fork: compared,
    // As it is now, for when it isn't open in the editor
    current: {
      getProject: () => readProject(octo, { owner, repo, id: shownBranch }),
    },
  };
}

/** How many things wait for the user: changes sent, and a newer original. */
export const waitingIn = ({ requests, fork }) =>
  requests.length + (fork?.isBehind && !fork.isBranch ? 1 : 0);

/**
 * The same count and the changes people sent, without loading the projects.
 * @returns {Promise<{count: number, requests: object[]}>}
 */
export async function findWaiting(octo, { owner, repo }) {
  const data = await getRepo(octo, owner, repo);
  const branch = data.default_branch || "main";
  const countBehind = async () => {
    const { compare } = await compareBranches(octo, {
      baseOwner: data.parent.owner.login,
      baseRepo: data.parent.name,
      headOwner: owner,
      headRepo: repo,
      branch,
      baseBranch: data.parent.default_branch || branch,
    });
    return compare.behind_by > 0 ? 1 : 0;
  };
  const [requests, behind] = await Promise.all([
    listRequests(octo, { owner, repo, branch }),
    // An original that can't be read has nothing to get
    data.parent ? countBehind().catch(() => 0) : 0,
  ]);
  return { count: requests.length + behind, requests };
}

/**
 * What a project would become with the changes someone sent, compared with
 * what it is now.
 * @returns {Promise<Comparison>}
 */
export async function compareRequest(octo, { owner, repo, branch }, request) {
  const { headOwner, headRepo, headBranch } = request;
  if (!headRepo) {
    throw new Error("The copy these changes were made in has been deleted.");
  }
  const { baseSha, headSha, compare } = await compareBranches(octo, {
    baseOwner: owner,
    baseRepo: repo,
    headOwner,
    headRepo,
    branch,
    headBranch,
  });
  if (headSha !== request.headSha) {
    throw new Error(`${request.by} just changed it. Reload the page.`);
  }
  const startSha = compare.merge_base_commit.sha;
  const nowVersion = { owner, repo, id: baseSha };
  const [now, theirs, start] = await Promise.all([
    readProject(octo, nowVersion),
    readProject(octo, { owner: headOwner, repo: headRepo, id: headSha }),
    startSha === baseSha
      ? null
      : readProject(octo, { owner, repo, id: startSha }),
  ]);
  // On top of what the project is now, or everything changed in it since the
  // copy was made would look undone
  const result = start ? mergeProjects(start, now, theirs).merged : theirs;
  return {
    before: savedSide("Your project", now, nowVersion),
    after: {
      id: `request-${request.number}@${headSha}+${baseSha}`,
      name: "The changed project",
      getProject: async () => structuredClone(result),
    },
    ...compareProjects(now, result),
  };
}

/**
 * Brings the base's changes into the head. Asks about what both changed.
 * @param {object} options - As for syncHeadWithBase
 * @param {(conflicts: object[]) => Promise<object|null>} askWhichToKeep -
 *   Resolves to "main" or "head" by conflict id, or null to stop
 * @returns {Promise<string|null>} The head's commit afterwards, or null if the
 *   user stopped it
 */
async function syncAsking(octo, options, askWhichToKeep) {
  let result = await syncHeadWithBase(octo, options);
  if (result.status === "conflicts") {
    const resolutions = await askWhichToKeep(result.conflicts);
    if (!resolutions) return null;
    result = await syncHeadWithBase(octo, { ...options, resolutions });
    if (result.status === "conflicts") {
      throw new Error(
        `${options.baseOwner} changed the project in the meantime. Try again.`,
      );
    }
  }
  return result.headSha;
}

const ownSync = (fork) => ({
  baseOwner: fork.parentOwner,
  baseRepo: fork.parentRepo,
  headOwner: fork.owner,
  headRepo: fork.repo,
  branch: fork.branch,
  baseBranch: fork.parentBranch,
  // Nothing saved elsewhere since the tab opened gets merged unseen
  expectedHeadSha: fork.headSha,
});

/** Brings the original's changes into the user's copy. See syncAsking. */
export const getOriginalChanges = (octo, fork, askWhichToKeep) =>
  syncAsking(octo, ownSync(fork), askWhichToKeep);

/** A title for changes, from what the user wrote about them. */
export function titleOf(text) {
  const [first] = text.trim().split(/\n|(?<=[.!?])\s/);
  const title = first.replace(/\.$/, "");
  if (title.length <= LONGEST_TITLE) return title;
  const cut = title.slice(0, LONGEST_TITLE);
  return `${cut.slice(0, cut.lastIndexOf(" ") + 1 || undefined).trim()}…`;
}

async function openPullRequestFor(octo, fork, text) {
  const result = await openPullRequest(octo, {
    baseOwner: fork.parentOwner,
    baseRepo: fork.parentRepo,
    headOwner: fork.owner,
    headRepo: fork.repo,
    branch: fork.branch,
    baseBranch: fork.parentBranch,
    title: titleOf(text),
    description: text.trim(),
  });
  if (result.status === "no-changes") {
    throw new Error(
      fork.isBranch
        ? `There's nothing on ${fork.branch} that ${fork.parentBranch} lacks.`
        : "There's nothing in your copy that the original lacks.",
    );
  }
  if (result.status === "behind") {
    throw new Error(
      `${sideNames(fork).original} changed in the meantime. Try again.`,
    );
  }
}

/**
 * Sends a copy's changes to the original, after bringing it up to date.
 * @returns {Promise<{headSha: string}|null>} null if the user stopped it. An
 *   error has the copy's commit as `headSha` if the copy changed regardless.
 */
export async function sendChanges(octo, fork, text, askWhichToKeep) {
  const headSha = await getOriginalChanges(octo, fork, askWhichToKeep);
  if (!headSha) return null;
  try {
    await openPullRequestFor(octo, fork, text);
  } catch (error) {
    // The copy did get their changes
    if (headSha !== fork.headSha) error.headSha = headSha;
    throw error;
  }
  return { headSha };
}

/**
 * Makes the changes someone sent part of the project: exactly the ones that
 * were compared, or nothing.
 * @returns {Promise<{sha: string, headSha: string}|null>} The commits the
 *   project and the branch the changes came from are at afterwards, or null if
 *   the user stopped it
 */
export async function acceptRequest(octo, project, request, askWhichToKeep) {
  const ref = {
    baseOwner: project.owner,
    baseRepo: project.repo,
    headOwner: request.headOwner,
    headRepo: request.headRepo,
    baseBranch: project.branch,
    headBranch: request.headBranch,
    number: request.number,
  };
  const { pr, hasConflicts } = await fetchPullRequest(octo, ref);
  const mismatch = pullRequestHeadMismatch(pr, {
    ...ref,
    branch: request.headBranch,
    headSha: request.headSha,
  });
  if (mismatch) throw new Error(mismatch);

  let { headSha } = request;
  if (hasConflicts) {
    headSha = await syncAsking(
      octo,
      {
        ...ref,
        expectedHeadSha: request.headSha,
      },
      askWhichToKeep,
    );
    if (!headSha) return null;
    const updated = await fetchPullRequest(octo, ref, headSha);
    if (updated.hasConflicts) {
      throw new Error("These changes have to be accepted on GitHub.");
    }
  }
  return { sha: await mergePullRequest(octo, ref, headSha), headSha };
}

const UNITS = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "2 days ago", "yesterday", "just now". */
export function timeAgo(date, now = Date.now()) {
  const seconds = Math.max(0, (now - new Date(date)) / 1000);
  const [unit, size] = UNITS.find(([, length]) => seconds >= length) ?? [];
  if (!unit) return "just now";
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(
    -Math.floor(seconds / size),
    unit,
  );
}
