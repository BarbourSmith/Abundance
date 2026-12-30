/**
 * Brings a pull request's head branch up to date with its base branch by
 * committing a merge on the head branch through the GitHub API. The head is
 * a fork's branch, or another branch of the base's own repository.
 *
 * GitHub can't merge the files Abundance regenerates on every save (project.png
 * is binary) or line-merge project.abundance reliably, so a fork that has
 * fallen behind its base shows conflicts. This resolves them the way Abundance
 * understands the files:
 * - project.abundance is merged structurally (see projectMerge.js)
 * - any other file changed on both sides takes the head's version; generated
 *   files are rebuilt on the next save anyway
 *
 * The merge commit is written to the head repo, which works for the fork owner
 * and for base maintainers when the PR allows edits from maintainers.
 */
import { mergeProjects } from "./projectMerge.js";
import { decodeProjectContentFromGitHub } from "./projectContentCodec.js";

const PROJECT_FILE = "project.abundance";

/**
 * Request headers that make the browser ask GitHub again instead of reusing a
 * cached response (GitHub API responses are cacheable for 60 seconds, so
 * branch tips and PR status would otherwise lag behind a recent push).
 */
export const NO_CACHE = { "If-None-Match": "" };

function decodeBase64Utf8(base64) {
  const binary = atob(base64.replace(/\n/g, ""));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function getTreeEntries(octo, owner, repo, treeSha) {
  const { data } = await octo.request(
    "GET /repos/{owner}/{repo}/git/trees/{tree_sha}",
    { owner, repo, tree_sha: treeSha, recursive: "true" },
  );
  if (data.truncated) {
    throw new Error(`The ${owner}/${repo} file list is too large to merge`);
  }
  return new Map(
    data.tree
      .filter((entry) => entry.type === "blob")
      .map((entry) => [entry.path, entry]),
  );
}

async function readProject(octo, owner, repo, entry) {
  if (!entry) return undefined;
  const { data } = await octo.request(
    "GET /repos/{owner}/{repo}/git/blobs/{file_sha}",
    { owner, repo, file_sha: entry.sha },
  );
  return JSON.parse(
    decodeProjectContentFromGitHub(decodeBase64Utf8(data.content)),
  );
}

const sameEntry = (a, b) => a?.sha === b?.sha && a?.mode === b?.mode;

/** Whether a pull request's two sides are branches of one repository. */
export const sameRepo = ({ baseOwner, baseRepo, headOwner, headRepo }) =>
  `${baseOwner}/${baseRepo}`.toLowerCase() ===
  `${headOwner}/${headRepo}`.toLowerCase();

/**
 * Compares the head branch against the base branch, by their current commits.
 * @param {object} octo - Authorized Octokit instance
 * @param {object} options - baseOwner, baseRepo, headOwner, headRepo, branch,
 *   and baseBranch or headBranch if one isn't called the same
 */
export async function compareBranches(
  octo,
  {
    baseOwner,
    baseRepo,
    headOwner,
    headRepo,
    branch,
    baseBranch = branch,
    headBranch = branch,
  },
) {
  // Compare exact commits: comparing branch names can return stale results
  // for a few seconds after a push
  const getBranchSha = async (owner, repo, name) =>
    (
      await octo.request("GET /repos/{owner}/{repo}/git/ref/{ref}", {
        owner,
        repo,
        ref: `heads/${name}`,
        headers: NO_CACHE,
      })
    ).data.object.sha;
  const [baseSha, headSha] = await Promise.all([
    getBranchSha(baseOwner, baseRepo, baseBranch),
    getBranchSha(headOwner, headRepo, headBranch),
  ]);

  const { data: compare } = await octo.request(
    "GET /repos/{owner}/{repo}/compare/{basehead}",
    {
      owner: baseOwner,
      repo: baseRepo,
      basehead: `${baseSha}...${headOwner}:${headSha}`,
    },
  );
  return { baseSha, headSha, compare };
}

/**
 * Why a pull request can't be merged from a page that previewed `headSha` of
 * `headOwner/headRepo`'s `branch`, or null if the pull request's head is
 * exactly that commit. Merging is only safe when it merges what was shown.
 *
 * @param {object} pr - The pull request, as GitHub's API returns it
 * @param {object} previewed
 * @param {string} previewed.headOwner
 * @param {string} previewed.headRepo
 * @param {string} [previewed.branch] - Branch the preview was loaded from
 * @param {string} [previewed.headSha] - Commit the preview was loaded from
 * @returns {string | null}
 */
export function pullRequestHeadMismatch(
  pr,
  { headOwner, headRepo, branch, headSha },
) {
  if (!headSha || !branch) {
    return "This page couldn't load the exact version of the changes, so they can't be merged from here. Reload the page to try again, or merge on GitHub.";
  }
  const shown = `${headOwner}/${headRepo}`;
  const prRepo = pr?.head?.repo?.full_name;
  if (!prRepo || prRepo.toLowerCase() !== shown.toLowerCase()) {
    return `This pull request comes from ${prRepo ?? "a repository that no longer exists"}, but this page shows ${shown}. Open the pull request from its own link to review it.`;
  }
  if (pr.head.ref !== branch) {
    return `This pull request comes from the "${pr.head.ref}" branch of ${shown}, but this page shows its "${branch}" branch. Review it on GitHub instead.`;
  }
  if (pr.head.sha !== headSha) {
    return `${shown} has changed since this page loaded. Reload the page to review the latest changes before merging.`;
  }
  return null;
}

/**
 * @param {object} octo - Authorized Octokit instance
 * @param {object} options
 * @param {string} options.baseOwner
 * @param {string} options.baseRepo
 * @param {string} options.headOwner
 * @param {string} options.headRepo
 * @param {string} [options.branch] - Branch name on both sides
 * @param {string} [options.baseBranch] - The base's branch, if not `branch`
 * @param {string} [options.headBranch] - The head's branch, if not `branch`
 * @param {object} [options.resolutions] - Conflict id -> "main" | "head", from a previous "conflicts" result
 * @param {string} [options.expectedHeadSha] - Refuse (throw) unless the head
 *   branch is still at this commit, so nothing newer is merged unseen
 * @returns {Promise<{status: "up-to-date" | "synced" | "conflicts", headSha?: string, conflicts?: Array}>}
 *   headSha is the head branch's commit afterwards.
 *   "conflicts" means nothing was written: ask the user which value to keep
 *   for each conflict and call again with resolutions.
 */
export async function syncHeadWithBase(
  octo,
  {
    baseOwner,
    baseRepo,
    headOwner,
    headRepo,
    branch = "main",
    baseBranch = branch,
    headBranch = branch,
    resolutions,
    expectedHeadSha,
  },
) {
  const { baseSha, headSha, compare } = await compareBranches(octo, {
    baseOwner,
    baseRepo,
    headOwner,
    headRepo,
    baseBranch,
    headBranch,
  });
  if (expectedHeadSha && headSha !== expectedHeadSha) {
    throw new Error(
      `${headOwner}/${headRepo} has changed since this page loaded. Reload the page to review the latest changes before merging.`,
    );
  }
  if (compare.behind_by === 0) return { status: "up-to-date", headSha };

  const updateHeadRef = (sha) =>
    octo.request("PATCH /repos/{owner}/{repo}/git/refs/{ref}", {
      owner: headOwner,
      repo: headRepo,
      ref: `heads/${headBranch}`,
      sha,
      force: false,
    });

  // Head has nothing of its own yet: just fast-forward it
  if (compare.ahead_by === 0) {
    await updateHeadRef(baseSha);
    return { status: "synced", headSha: baseSha };
  }

  const { data: headCommit } = await octo.request(
    "GET /repos/{owner}/{repo}/git/commits/{commit_sha}",
    { owner: headOwner, repo: headRepo, commit_sha: headSha },
  );
  const [ancestorFiles, baseFiles, headFiles] = await Promise.all([
    getTreeEntries(
      octo,
      baseOwner,
      baseRepo,
      compare.merge_base_commit.commit.tree.sha,
    ),
    getTreeEntries(
      octo,
      baseOwner,
      baseRepo,
      compare.base_commit.commit.tree.sha,
    ),
    getTreeEntries(octo, headOwner, headRepo, headCommit.tree.sha),
  ]);

  // Start from the head's files and bring in what changed only on the base
  const treeChanges = [];
  const paths = new Set([
    ...ancestorFiles.keys(),
    ...baseFiles.keys(),
    ...headFiles.keys(),
  ]);
  for (const path of paths) {
    const ancestor = ancestorFiles.get(path);
    const base = baseFiles.get(path);
    const head = headFiles.get(path);
    if (sameEntry(base, head) || sameEntry(ancestor, base)) continue;

    if (sameEntry(ancestor, head)) {
      treeChanges.push(
        base
          ? { path, mode: base.mode, type: "blob", sha: base.sha }
          : { path, mode: head.mode, type: "blob", sha: null },
      );
      continue;
    }

    // Changed on both sides
    if (path === PROJECT_FILE && base && head) {
      const [ancestorProject, baseProject, headProject] = await Promise.all([
        readProject(octo, baseOwner, baseRepo, ancestor),
        readProject(octo, baseOwner, baseRepo, base),
        readProject(octo, headOwner, headRepo, head),
      ]);
      const { merged, conflicts } = mergeProjects(
        ancestorProject,
        baseProject,
        headProject,
        resolutions,
      );
      const unresolved = conflicts.filter(
        (conflict) => !resolutions?.[conflict.id],
      );
      if (unresolved.length > 0) return { status: "conflicts", conflicts };

      const { data: blob } = await octo.request(
        "POST /repos/{owner}/{repo}/git/blobs",
        {
          owner: headOwner,
          repo: headRepo,
          content: JSON.stringify(merged, null, 2),
          encoding: "utf-8",
        },
      );
      treeChanges.push({ path, mode: head.mode, type: "blob", sha: blob.sha });
    }
    // Any other file changed on both sides keeps the head's version
  }

  let treeSha = headCommit.tree.sha;
  if (treeChanges.length > 0) {
    const { data: tree } = await octo.request(
      "POST /repos/{owner}/{repo}/git/trees",
      {
        owner: headOwner,
        repo: headRepo,
        base_tree: headCommit.tree.sha,
        tree: treeChanges,
      },
    );
    treeSha = tree.sha;
  }

  const { data: mergeCommit } = await octo.request(
    "POST /repos/{owner}/{repo}/git/commits",
    {
      owner: headOwner,
      repo: headRepo,
      message: `Merge latest changes from ${
        sameRepo({ baseOwner, baseRepo, headOwner, headRepo })
          ? baseBranch
          : `${baseOwner}/${baseRepo}`
      }`,
      tree: treeSha,
      parents: [headSha, baseSha],
    },
  );
  await updateHeadRef(mergeCommit.sha);
  return { status: "synced", headSha: mergeCommit.sha };
}

const DESCRIPTION_HEADING = "Description:\n";
const COMPARISON_HEADING = "## Comparison";

/** What the sender wrote, from the body of a pull request. */
export function pullRequestDescription(body) {
  const text = (body ?? "").replace(/\r\n/g, "\n").split(COMPARISON_HEADING)[0];
  if (text.includes(DESCRIPTION_HEADING)) {
    return text.split(DESCRIPTION_HEADING).slice(1).join("").trim();
  }
  return /^This pull request (compares|merges) (the )?changes /.test(text)
    ? ""
    : text.trim();
}

/**
 * The body of a pull request from a fork, or between two branches of one
 * project, with before and after pictures.
 */
export function pullRequestBody({
  baseOwner,
  baseRepo,
  headOwner,
  headRepo,
  baseBranch = "master",
  headBranch = "master",
  description,
}) {
  const svgPath = (owner, repo, branch) =>
    `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/project.svg?sanitize=true`;
  const summary = sameRepo({ baseOwner, baseRepo, headOwner, headRepo })
    ? `This pull request merges the changes on the ${headBranch} branch into ${baseBranch}.`
    : `This pull request compares changes from ${headOwner}/${headRepo} to ${baseOwner}/${baseRepo}.`;
  return `${summary}${description ? `\n\n${DESCRIPTION_HEADING}${description}` : ""}

${COMPARISON_HEADING}

| Adding | Removing |
|--------|----------|
| ![Adding](${svgPath(headOwner, headRepo, headBranch)}) | ![Removing](${svgPath(baseOwner, baseRepo, baseBranch)}) |
`;
}

/** What a new pull request is called unless someone names it. */
export function pullRequestTitle({
  baseOwner,
  baseRepo,
  headOwner,
  headRepo,
  baseBranch,
  headBranch,
}) {
  return sameRepo({ baseOwner, baseRepo, headOwner, headRepo })
    ? `Merge ${headBranch} into ${baseBranch}`
    : `Compare ${headRepo} changes`;
}

/**
 * Opens a pull request from the head (a fork, or a branch of the base's own
 * repository) to its base, or finds the one already open. Unlike the Pull Request page, it doesn't merge the base's
 * newer changes into the head: that commits to the head behind the open
 * editor's back, and its next save would undo them.
 *
 * @param {object} octo - Authorized Octokit instance
 * @param {object} options - baseOwner, baseRepo, headOwner, headRepo, and
 *   optionally title, description, and branch (the branch on both sides) or
 *   baseBranch and headBranch
 * @returns {Promise<{status: "created" | "existing" | "behind" | "no-changes", pr?: object, behindBy?: number}>}
 *   "behind" means the base has changes the head doesn't; nothing was opened.
 */
export async function openPullRequest(
  octo,
  {
    baseOwner,
    baseRepo,
    headOwner,
    headRepo,
    title,
    description,
    branch = "main",
    baseBranch = branch,
    headBranch = branch,
  },
) {
  const sides = {
    baseOwner,
    baseRepo,
    headOwner,
    headRepo,
    baseBranch,
    headBranch,
  };
  const { data: open } = await octo.request("GET /repos/{owner}/{repo}/pulls", {
    owner: baseOwner,
    repo: baseRepo,
    state: "open",
    head: `${headOwner}:${headBranch}`,
    base: baseBranch,
    headers: NO_CACHE,
  });
  if (open.length > 0) return { status: "existing", pr: open[0] };

  const { compare } = await compareBranches(octo, sides);
  if (compare.behind_by > 0) {
    return { status: "behind", behindBy: compare.behind_by };
  }
  if (compare.ahead_by === 0) return { status: "no-changes" };

  const { data: pr } = await octo.request("POST /repos/{owner}/{repo}/pulls", {
    owner: baseOwner,
    repo: baseRepo,
    title: title || pullRequestTitle(sides),
    body: pullRequestBody({ ...sides, description }),
    head: `${headOwner}:${headBranch}`,
    base: baseBranch,
  });
  return { status: "created", pr };
}
