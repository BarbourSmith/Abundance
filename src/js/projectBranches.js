/**
 * A project's branches: separate lines of versions in its GitHub repository.
 * Most projects only ever have the one they were created with, so nothing
 * here is needed until someone makes a second.
 */
import GlobalVariables from "./globalvariables.js";
import { NO_CACHE } from "./pullRequestSync.js";

const BRANCHES_PER_PAGE = 100;
// A project with more branches than this lists the first ones only
const MAX_BRANCH_PAGES = 3;

/** Branches that bug reports make to hold a snapshot (see bugReport.js). */
const SNAPSHOT_BRANCH = /^bug-report\//;

/**
 * @typedef {object} Branch
 * @property {string} name
 * @property {string} id - The SHA of its newest commit
 */

/**
 * A project's branches, the default one first and the rest by name.
 * @param {object} octokit
 * @param {object} project
 * @param {string} project.owner
 * @param {string} project.repo
 * @param {string} [project.defaultBranch] - Saves a request when it's known
 * @returns {Promise<{defaultBranch: string, branches: Branch[]}>}
 */
export async function listBranches(octokit, { owner, repo, defaultBranch }) {
  const askForDefault = async () =>
    (await octokit.request("GET /repos/{owner}/{repo}", { owner, repo })).data
      .default_branch;
  const askForBranches = async () => {
    const found = [];
    for (let page = 1; page <= MAX_BRANCH_PAGES; page++) {
      const { data } = await octokit.request(
        "GET /repos/{owner}/{repo}/branches",
        {
          owner,
          repo,
          per_page: BRANCHES_PER_PAGE,
          page,
          headers: NO_CACHE, // one made a moment ago must be listed
        },
      );
      found.push(...data.map(({ name, commit }) => ({ name, id: commit.sha })));
      if (data.length < BRANCHES_PER_PAGE) break;
    }
    return found;
  };
  const [mainName, found] = await Promise.all([
    defaultBranch ?? askForDefault(),
    askForBranches(),
  ]);
  const branches = found
    .filter(({ name }) => name === mainName || !SNAPSHOT_BRANCH.test(name))
    .sort((a, b) => {
      if (a.name === mainName) return -1;
      if (b.name === mainName) return 1;
      return a.name.localeCompare(b.name);
    });
  return { defaultBranch: mainName, branches };
}

/** What someone typed as a branch's name, with its spaces made dashes. */
export const toBranchName = (text) => text.trim().replace(/\s+/g, "-");

/**
 * Why `name` can't be a new branch's name, or null if it can. Stricter than
 * git, so that a name never needs explaining.
 * @param {string} name
 * @param {string[]} existing - The names of the project's branches
 * @returns {string|null}
 */
export function branchNameProblem(name, existing = []) {
  if (!name) return "Give the branch a name.";
  if (name.length > 100) return "That name is too long.";
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) {
    return "Use only letters, numbers, dashes, underscores, dots and slashes.";
  }
  if (
    /^[-./]/.test(name) ||
    /[./]$/.test(name) ||
    /\.\.|\/\/|\/\./.test(name) ||
    /\.lock(\/|$)/.test(name) ||
    name === "HEAD"
  ) {
    return "GitHub doesn't allow that name. Try a simpler one.";
  }
  if (SNAPSHOT_BRANCH.test(name)) {
    return 'Names that begin with "bug-report/" are kept for bug reports.';
  }
  const taken = existing.some(
    (other) => other.toLowerCase() === name.toLowerCase(),
  );
  return taken ? "This project already has a branch with that name." : null;
}

/**
 * Start a branch at a commit. The project's files are the same on both until
 * one of them is saved to.
 * @param {object} octokit - The owner's client
 * @param {object} options
 * @param {string} options.owner
 * @param {string} options.repo
 * @param {string} options.name
 * @param {string} options.from - The commit to start at
 * @returns {Promise<Branch>}
 */
export async function createBranch(octokit, { owner, repo, name, from }) {
  try {
    await octokit.request("POST /repos/{owner}/{repo}/git/refs", {
      owner,
      repo,
      ref: `refs/heads/${name}`,
      sha: from,
    });
  } catch (error) {
    if (error?.status === 422) {
      throw new Error(
        "GitHub wouldn't make a branch with that name. It may be taken already.",
      );
    }
    throw error;
  }
  return { name, id: from };
}

/** The newest commit on a branch. */
export async function branchTip(octokit, { owner, repo, branch }) {
  const { data } = await octokit.request(
    "GET /repos/{owner}/{repo}/git/ref/{ref}",
    { owner, repo, ref: `heads/${branch}`, headers: NO_CACHE },
  );
  return data.object.sha;
}

// ---------------------------------------------------------------------------
// The branch a project is being worked on
// ---------------------------------------------------------------------------

// Like a folder checked out with git, this browser remembers which branch of
// a project its owner switched to, and the editor opens the project there.
// Nothing is stored for the default branch.
const storageKey = (owner, repo) =>
  `abundance.branch:${owner}/${repo}`.toLowerCase();

/**
 * The branch this browser's user last switched a project to, or null for its
 * default branch.
 * @returns {string|null}
 */
export function rememberedBranch(owner, repo) {
  try {
    return localStorage.getItem(storageKey(owner, repo)) || null;
  } catch {
    return null; // storage is off
  }
}

/**
 * Remember which branch a project was switched to.
 * @param {string} owner
 * @param {string} repo
 * @param {string|null} branch - null for the default branch
 */
export function rememberBranch(owner, repo, branch) {
  try {
    if (branch) localStorage.setItem(storageKey(owner, repo), branch);
    else localStorage.removeItem(storageKey(owner, repo));
  } catch {
    // Without storage, the project opens on its default branch next time
  }
}

const OPEN_BRANCH_EVENT = "abundance-open-branch";

/**
 * Note which branch the project being opened is read from and saved to.
 * @param {string|null} branch - null for the default branch
 */
export function setOpenBranch(branch) {
  GlobalVariables.currentBranch = branch || null;
  window.dispatchEvent(new CustomEvent(OPEN_BRANCH_EVENT));
}

/** Calls `listener` whenever setOpenBranch is called; returns how to stop. */
export function onOpenBranchChange(listener) {
  window.addEventListener(OPEN_BRANCH_EVENT, listener);
  return () => window.removeEventListener(OPEN_BRANCH_EVENT, listener);
}

/**
 * For a request that reads a file of the project open in the editor: `ref`,
 * the branch it's open on, or nothing for the default branch.
 */
export const openBranchRef = () =>
  GlobalVariables.currentBranch ? { ref: GlobalVariables.currentBranch } : {};

/** The same for a request that writes one, which names it `branch`. */
export const openBranchTarget = () =>
  GlobalVariables.currentBranch
    ? { branch: GlobalVariables.currentBranch }
    : {};

/** The query string of a page about one branch of a project. */
export function branchQuery(branch, more = {}) {
  const params = new URLSearchParams(more);
  if (branch) params.set("branch", branch);
  const query = params.toString();
  return query ? `?${query}` : "";
}
