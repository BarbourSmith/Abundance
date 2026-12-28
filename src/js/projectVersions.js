/**
 * A project's earlier versions, which are the commits on GitHub that changed
 * its project file: listing them, loading one, and going back to one.
 */
import { fetchRawFileAt, isFileDescription } from "./githubFileUtils.js";
import { withGitHubToken } from "./indexApi.js";
import { decodeProjectContentFromGitHub } from "./projectContentCodec.js";
import { NO_CACHE } from "./pullRequestSync.js";
import { hasUserSetThumbnail } from "./userThumbnail.js";

const PROJECT_FILE = "project.abundance";

/** How many versions each page of the history has (GitHub's most). */
export const VERSIONS_PER_PAGE = 100;

// ---------------------------------------------------------------------------
// Listing versions
// ---------------------------------------------------------------------------

/**
 * @typedef {object} Version
 * @property {string} id - The commit's SHA
 * @property {string} date - When it was saved, as an ISO string
 * @property {string} message - The commit message
 * @property {string|null} author - GitHub login, or the name on the commit
 */

/**
 * A page of a project's versions, newest first.
 * @param {object} octokit
 * @param {object} options
 * @param {string} options.owner
 * @param {string} options.repo
 * @param {string} [options.branch] - Defaults to the project's default branch
 * @param {number} [options.page]
 * @returns {Promise<{versions: Version[], hasMore: boolean}>}
 */
export async function listVersions(octokit, { owner, repo, branch, page = 1 }) {
  const { data } = await octokit.request("GET /repos/{owner}/{repo}/commits", {
    owner,
    repo,
    ...(branch ? { sha: branch } : {}),
    path: PROJECT_FILE,
    per_page: VERSIONS_PER_PAGE,
    page,
    headers: NO_CACHE, // a version saved in the last minute must be listed
  });
  return {
    versions: data.map(({ sha, commit, author }) => ({
      id: sha,
      date: commit.committer?.date ?? commit.author?.date,
      message: commit.message,
      author: author?.login ?? commit.author?.name ?? null,
    })),
    hasMore: data.length === VERSIONS_PER_PAGE,
  };
}

/**
 * `versions` followed by the ones in `more` that it doesn't have yet. A
 * version saved since the last page was listed moves the rest along by one,
 * so the next page starts with what the last one ended with.
 * @param {Version[]} versions
 * @param {Version[]} more
 * @returns {Version[]}
 */
export function addVersions(versions, more) {
  const listed = new Set(versions.map(({ id }) => id));
  const added = more.filter(({ id }) => {
    if (listed.has(id)) return false;
    listed.add(id);
    return true;
  });
  return [...versions, ...added];
}

const revertMessage = ({ id, date }) =>
  `Revert to version ${id.slice(0, 7)} from ${date}`;
const REVERT_MESSAGE = /^Revert to version [0-9a-f]{7,40} from (\S+)$/;
const SAVED_BEFORE_REVERT = "Save before reverting";
/** The commit message of changes saved because their branch was being left. */
export const SAVED_BEFORE_SWITCHING = "Save before switching branches";

const NAMED_VERSION = /^Version: (.+)$/;
/** The commit message of a version the user named. */
export const namedVersionMessage = (name) => `Version: ${name}`;
export const isNamedVersion = (message) => NAMED_VERSION.test(message);

const PLAIN_TITLES = {
  "Auto Save": { kind: "auto", title: "Auto save" },
  "User Save": { kind: "save", title: "Saved" },
  "Settings Save": { kind: "save", title: "Saved from settings" },
  "Initialize repo": { kind: "created", title: "Project created" },
  [SAVED_BEFORE_REVERT]: { kind: "save", title: "Saved before reverting" },
  [SAVED_BEFORE_SWITCHING]: {
    kind: "save",
    title: "Saved before switching branches",
  },
};

/**
 * What to call a version, from its commit message.
 * @param {{message: string}} version
 * @returns {{kind: "auto"|"save"|"named"|"ai"|"created"|"revert"|"other", title: string}}
 */
export function describeVersion({ message }) {
  const firstLine = (message || "").split("\n")[0].trim();
  if (Object.hasOwn(PLAIN_TITLES, firstLine)) return PLAIN_TITLES[firstLine];
  const named = NAMED_VERSION.exec(firstLine);
  if (named) return { kind: "named", title: named[1] };
  const aiSave = /^AI Save: (.+)$/.exec(firstLine);
  if (aiSave) return { kind: "ai", title: aiSave[1] };
  const revert = REVERT_MESSAGE.exec(firstLine);
  if (revert) {
    return {
      kind: "revert",
      title: `Reverted to ${formatVersionDate(revert[1])}`,
    };
  }
  return { kind: "other", title: firstLine || "Saved" };
}

/** A version's date and time in the reader's own time zone. */
export function formatVersionDate(date, now = new Date()) {
  const when = new Date(date);
  return when.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(when.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** A short name for a version, for when its day isn't shown beside it. */
export const versionName = (version) =>
  version.unsaved ? "Unsaved changes" : formatVersionDate(version.date);

/** A heading for the day a version was saved. */
function dayHeading(date, now) {
  const daysAgo = (days) => {
    const day = new Date(now);
    day.setDate(day.getDate() - days);
    return day.toDateString();
  };
  if (date.toDateString() === daysAgo(0)) return "Today";
  if (date.toDateString() === daysAgo(1)) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/**
 * Arrange versions (newest first) for display: under a heading for each day,
 * with auto saves in a row folded into one entry, since they outnumber the
 * versions someone chose to save.
 * @param {Version[]} versions
 * @param {object} [options]
 * @param {string} [options.currentId] - A version to keep out of the folds
 * @param {Date} [options.now]
 * @returns {{heading: string, entries: ({version: Version} | {autoSaves: Version[]})[]}[]}
 */
export function groupVersions(versions, { currentId, now = new Date() } = {}) {
  const days = [];
  for (const version of versions) {
    const heading = dayHeading(new Date(version.date), now);
    let day = days.at(-1);
    if (day?.heading !== heading) {
      day = { heading, entries: [] };
      days.push(day);
    }
    const foldable =
      describeVersion(version).kind === "auto" && version.id !== currentId;
    const last = day.entries.at(-1);
    if (foldable && last?.autoSaves) last.autoSaves.push(version);
    else if (foldable) day.entries.push({ autoSaves: [version] });
    else day.entries.push({ version });
  }
  // One auto save on its own needs no folding
  for (const day of days) {
    day.entries = day.entries.map((entry) =>
      entry.autoSaves?.length === 1 ? { version: entry.autoSaves[0] } : entry,
    );
  }
  return days;
}

// ---------------------------------------------------------------------------
// Loading a version
// ---------------------------------------------------------------------------

/**
 * The text of the project file in one version.
 * @param {object|null} octokit - The signed-in user's client. Without one,
 *   the file comes from raw.githubusercontent.com, which only has public
 *   projects but doesn't use up GitHub's 60 signed-out requests an hour.
 */
export async function fetchVersion(octokit, { owner, repo, id }) {
  if (octokit) {
    const file = { owner, repo, path: PROJECT_FILE, ref: id };
    const text = await fetchRawFileAt(octokit, file).catch((error) => {
      if (error.status !== 404) throw error;
      throw new Error("GitHub has no project file for this version.");
    });
    return decodeProjectContentFromGitHub(text);
  }
  const response = await fetch(
    `https://raw.githubusercontent.com/${owner}/${repo}/${id}/${PROJECT_FILE}`,
  );
  if (!response.ok) {
    throw new Error(
      `GitHub couldn't provide this version (${response.status})`,
    );
  }
  return decodeProjectContentFromGitHub(await response.text());
}

/**
 * The project in the text of a version's file. Throws if the text is anything
 * else, so that it's never shown, or reverted to, as if it were the project.
 */
export function parseVersion(text) {
  let project;
  try {
    project = JSON.parse(text);
  } catch {
    throw new Error("This version's project file can't be read.");
  }
  const isProject =
    project !== null &&
    typeof project === "object" &&
    !isFileDescription(project) &&
    (Array.isArray(project.allAtoms) || project.atomType === "Molecule");
  if (!isProject) {
    throw new Error("GitHub didn't send this version's project file.");
  }
  return project;
}

/** Calls visit with every atom saved in a project, at any depth. */
function visitSavedAtoms(molecule, visit) {
  for (const atom of molecule?.allAtoms ?? []) {
    visit(atom);
    visitSavedAtoms(atom, visit);
  }
}

const sameText = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * Make a version's atoms load the files imported into the project as they
 * were in that version. Files imported back then may be gone by now.
 * @param {object} project - The parsed project file; changed in place
 */
export function pinImportedFiles(project, { owner, repo, id }) {
  visitSavedAtoms(project, (atom) => {
    if (
      atom.fileName &&
      !atom.gitRef &&
      sameText(atom.repoOwner, owner) &&
      sameText(atom.repoName, repo)
    ) {
      atom.gitRef = id;
    }
  });
  return project;
}

// ---------------------------------------------------------------------------
// Going back to a version
// ---------------------------------------------------------------------------

// Files every save writes from the model
const GENERATED_FILES = [
  "README.md",
  "BillOfMaterials.md",
  "project.png",
  "project.svg",
];

/**
 * The files to put back for a version: the model, what Abundance made from
 * it, and the files its atoms import, some of which may have been deleted
 * since. Anything else in the repository is the user's own and stays as it is.
 * @param {Map<string, object>} files - The version's files by path
 * @param {object} project - The version's parsed project file
 * @param {boolean} keepThumbnail - Leave project.png as it is
 * @returns {object[]} Entries for a git tree
 */
export function filesToRestore(files, project, keepThumbnail) {
  const paths = new Set([PROJECT_FILE, ...GENERATED_FILES]);
  for (const path of files.keys()) {
    if (/^readme.*\.svg$/.test(path)) paths.add(path);
  }
  visitSavedAtoms(project, ({ fileName }) => {
    if (fileName) paths.add(fileName);
  });
  if (keepThumbnail) paths.delete("project.png");
  return [...paths]
    .filter((path) => files.has(path))
    .map((path) => {
      const { mode, sha } = files.get(path);
      return { path, mode, type: "blob", sha };
    });
}

/** GitHub's Git Data API for one repository. */
function gitData(octokit, owner, repo) {
  const request = (method) => async (route, params) =>
    (
      await octokit.request(`${method} /repos/{owner}/{repo}${route}`, {
        owner,
        repo,
        ...params,
      })
    ).data;
  const get = request("GET");
  const post = request("POST");
  return {
    get,
    post,
    treeOf: async (commit) =>
      (await get("/git/commits/{commit_sha}", { commit_sha: commit })).tree.sha,
    /** The ref of a branch, or of the default branch when none is named. */
    refOf: async (branch) =>
      `heads/${branch || (await get("", {})).default_branch}`,
    blobOf: async (text) =>
      (await post("/git/blobs", { content: text, encoding: "utf-8" })).sha,
  };
}

/**
 * Add commits to the top of a branch, one after the other. A commit that
 * would change nothing is left out. If the branch moves in the meantime, they
 * are built again on what's there.
 * @param {object} octokit
 * @param {object} options
 * @param {string} options.owner
 * @param {string} options.repo
 * @param {string} options.ref - "heads/" and the branch's name
 * @param {{message: string, entries: object[]}[]} options.commits - What to
 *   commit: git tree entries that change the files before them
 * @returns {Promise<{committed: boolean, id: string}>} Whether anything had
 *   to change, and the branch's newest commit
 */
async function commitToBranch(octokit, { owner, repo, ref, commits }) {
  const { get, post, treeOf } = gitData(octokit, owner, repo);
  const maxAttempts = 3;
  for (let attempt = 1; ; attempt++) {
    const head = (await get("/git/ref/{ref}", { ref, headers: NO_CACHE }))
      .object.sha;
    let commit = head;
    let tree = await treeOf(head);
    for (const { message, entries } of commits) {
      const changed = await post("/git/trees", {
        base_tree: tree,
        tree: entries,
      });
      if (changed.sha === tree) continue; // these files are already like that
      commit = (
        await post("/git/commits", {
          message,
          tree: changed.sha,
          parents: [commit],
        })
      ).sha;
      tree = changed.sha;
    }
    if (commit === head) return { committed: false, id: head };

    try {
      await octokit.request("PATCH /repos/{owner}/{repo}/git/refs/{ref}", {
        owner,
        repo,
        ref,
        sha: commit,
        force: false,
      });
      return { committed: true, id: commit };
    } catch (error) {
      // Something else was committed since we looked: build on that instead
      const branchMoved = error?.status === 409 || error?.status === 422;
      if (!branchMoved || attempt === maxAttempts) throw error;
    }
  }
}

const projectFileEntry = (sha) => ({
  path: PROJECT_FILE,
  mode: "100644",
  type: "blob",
  sha,
});

/**
 * Save a project file as a new version, from a page that has no editor to
 * save with. The files Abundance makes from the model (its picture, read me
 * and bill of materials) catch up at the editor's next save.
 * @param {object} octokit - The owner's client
 * @param {object} options
 * @param {string} options.owner
 * @param {string} options.repo
 * @param {string} [options.branch] - Defaults to the project's default branch
 * @param {string} options.content - The project file's text
 * @param {string} options.message - The commit message
 * @returns {Promise<{committed: boolean, id: string}>}
 */
export async function saveProjectFile(
  octokit,
  { owner, repo, branch, content, message },
) {
  const { refOf, blobOf } = gitData(octokit, owner, repo);
  return commitToBranch(octokit, {
    owner,
    repo,
    ref: await refOf(branch),
    commits: [{ message, entries: [projectFileEntry(await blobOf(content))] }],
  });
}

/**
 * Make an earlier version the current one, as a new commit on top of the
 * history. Nothing is deleted, so a revert can itself be reverted.
 *
 * @param {object} octokit - The owner's client
 * @param {object} options
 * @param {string} options.owner
 * @param {string} options.repo
 * @param {string} [options.branch] - The branch to revert; defaults to the
 *   project's default branch
 * @param {Version} options.version - The version to go back to
 * @param {object} options.project - That version's parsed project file
 * @param {string} [options.unsavedProject] - Project file text with changes
 *   that aren't saved yet, committed first so they stay in the history
 * @returns {Promise<{committed: boolean, id: string}>} Whether anything had
 *   to change, and the project's newest commit
 */
export async function revertToVersion(
  octokit,
  { owner, repo, branch, version, project, unsavedProject },
) {
  const { get, treeOf, refOf, blobOf } = gitData(octokit, owner, repo);

  const ref = await refOf(branch);
  const oldTree = await get("/git/trees/{tree_sha}", {
    tree_sha: await treeOf(version.id),
    recursive: "true",
  });
  if (oldTree.truncated) {
    throw new Error("This project has too many files to revert here.");
  }
  const files = new Map(
    oldTree.tree
      .filter((entry) => entry.type === "blob")
      .map((entry) => [entry.path, entry]),
  );
  if (!files.has(PROJECT_FILE)) {
    throw new Error("This version has no project file.");
  }
  const restored = filesToRestore(
    files,
    project,
    await hasUserSetThumbnail(octokit, owner, repo),
  );
  const commits = [{ message: revertMessage(version), entries: restored }];
  if (unsavedProject !== undefined) {
    commits.unshift({
      message: SAVED_BEFORE_REVERT,
      entries: [projectFileEntry(await blobOf(unsavedProject))],
    });
  }
  return commitToBranch(octokit, { owner, repo, ref, commits });
}

/** What Abundance's project index lists about a project's contents. */
export function indexFields(project) {
  const githubMoleculesUsed = [];
  const findMolecules = (molecule) => {
    for (const atom of molecule?.allAtoms ?? []) {
      if (atom.atomType !== "GitHubMolecule") findMolecules(atom);
      else if (atom.parentRepo) {
        const { owner, repoName } = atom.parentRepo;
        githubMoleculesUsed.push({ owner, repoName });
      }
    }
  };
  findMolecules(project);
  return {
    githubMoleculesUsed,
    projectInputs: (project?.allAtoms ?? [])
      .filter((atom) => atom.atomType === "Input")
      .map(({ name, type }) => ({
        name: name || "Unnamed",
        type: type || "number",
      })),
  };
}

/** Bring Abundance's project index in line after a revert, as a save does. */
export async function updateIndexAfterRevert({ owner, repo, project }) {
  const response = await fetch(
    "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/update-item",
    {
      method: "POST",
      body: JSON.stringify(
        await withGitHubToken({
          owner,
          repoName: repo,
          attributeUpdates: indexFields(project),
        }),
      ),
      headers: { "Content-type": "application/json; charset=UTF-8" },
    },
  );
  if (!response.ok) {
    throw new Error(`The project index answered ${response.status}`);
  }
}

// ---------------------------------------------------------------------------
// Opening the project after a revert
// ---------------------------------------------------------------------------

// GitHub can take a few seconds to show a new commit on its branch, and the
// browser reuses its answers for a minute. The editor could then open the
// project as it was before the revert. So it's told to read the version the
// project went back to, which has the same files and has been there all along.
let nextLoad = null;
// By then GitHub answers with the latest, and there may be newer saves
const NEXT_LOAD_MS = 2 * 60 * 1000;

/** Make the next load of this project read it at `id` (a commit). */
export function loadNextAt(projectKey, id) {
  nextLoad = { projectKey, id, since: Date.now() };
}

/**
 * The commit a project about to load should be read at, or undefined for its
 * latest. Asking clears it, so later loads get the latest again.
 */
export function takeNextLoad(projectKey) {
  const load = nextLoad;
  nextLoad = null;
  return load &&
    sameText(load.projectKey, projectKey) &&
    Date.now() - load.since < NEXT_LOAD_MS
    ? load.id
    : undefined;
}

// Projects being changed on GitHub by something other than a save, such as
// getting the original's changes. Opened meanwhile, a project would be out of
// date, and saving it would undo the change.
const changing = new Map();

/** Have loads of this project wait until `work`, a promise, is done. */
export function holdLoads(projectKey, work) {
  const key = projectKey.toLowerCase();
  const held = Promise.allSettled([changing.get(key), work]).then(() => {
    if (changing.get(key) === held) changing.delete(key);
  });
  changing.set(key, held);
}

/** Resolves once this project can be loaded; undefined if it can be now. */
export const loadsHeld = (projectKey) => changing.get(projectKey.toLowerCase());
