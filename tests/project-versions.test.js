/**
 * A project's version history on GitHub: listing and naming versions,
 * loading one as it was, and reverting to one without losing anything.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/project-versions.test.js
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";
import {
  VERSIONS_PER_PAGE,
  addVersions,
  describeVersion,
  fetchVersion,
  filesToRestore,
  formatVersionDate,
  groupVersions,
  indexFields,
  listVersions,
  loadNextAt,
  parseVersion,
  pinImportedFiles,
  revertToVersion,
  saveProjectFile,
  takeNextLoad,
  versionName,
} from "../src/js/projectVersions.js";
import { uncachedFetch } from "../src/js/githubFileUtils.js";

const version = (id, message, date) => ({ id, message, date, author: "me" });

describe("naming versions", () => {
  it.each([
    ["Auto Save", "auto", "Auto save"],
    ["User Save", "save", "Saved"],
    ["Settings Save", "save", "Saved from settings"],
    ["Initialize repo", "created", "Project created"],
    ["AI Save: Add a brace", "ai", "Add a brace"],
    ["Version: First prototype", "named", "First prototype"],
    ["Version: Auto Save", "named", "Auto Save"],
    ["Save before reverting", "save", "Saved before reverting"],
    ["Merge latest changes from a/b", "other", "Merge latest changes from a/b"],
    ["Update README\n\nwith details", "other", "Update README"],
    ["constructor", "other", "constructor"],
    ["", "other", "Saved"],
  ])("calls %j %s: %s", (message, kind, title) => {
    expect(describeVersion({ message })).toEqual({ kind, title });
  });

  it("gives a revert the date it went back to, in the reader's words", () => {
    const date = "2026-03-01T12:00:00Z";
    expect(
      describeVersion({ message: `Revert to version 1a2b3c4 from ${date}` }),
    ).toEqual({
      kind: "revert",
      title: `Reverted to ${formatVersionDate(date)}`,
    });
  });

  it("calls a version by when it was saved, if it was", () => {
    const date = "2026-03-01T12:00:00Z";
    expect(versionName(version("a", "User Save", date))).toBe(
      formatVersionDate(date),
    );
    expect(versionName({ id: "unsaved", unsaved: true })).toBe(
      "Unsaved changes",
    );
  });
});

describe("grouping versions", () => {
  const now = new Date(2026, 11, 17, 15, 0);
  const at = (year, month, day, hour) =>
    new Date(year, month, day, hour).toISOString();
  const labels = (days) =>
    days.map(({ heading, entries }) => [
      heading,
      entries.map((entry) =>
        entry.version
          ? entry.version.id
          : entry.autoSaves.map(({ id }) => id).join("+"),
      ),
    ]);

  it("puts them under days and folds auto saves in a row", () => {
    const versions = [
      version("a", "Auto Save", at(2026, 11, 17, 14)),
      version("b", "Auto Save", at(2026, 11, 17, 13)),
      version("c", "Auto Save", at(2026, 11, 17, 12)),
      version("d", "User Save", at(2026, 11, 17, 11)),
      version("e", "Auto Save", at(2026, 11, 17, 10)),
      version("f", "Auto Save", at(2026, 11, 16, 23)),
      version("g", "Auto Save", at(2026, 11, 16, 22)),
      version("h", "User Save", at(2026, 5, 2, 9)),
      version("i", "Initialize repo", at(2025, 5, 2, 9)),
    ];
    const days = groupVersions(versions, { currentId: "a", now });
    const [june, juneBefore] = [2026, 2025].map((year) =>
      new Date(year, 5, 2).toLocaleDateString(undefined, {
        month: "long",
        day: "numeric",
        ...(year === 2025 ? { year: "numeric" } : {}),
      }),
    );
    expect(labels(days)).toEqual([
      // The current version stays in view, and one auto save needs no fold
      ["Today", ["a", "b+c", "d", "e"]],
      ["Yesterday", ["f+g"]],
      [june, ["h"]],
      [juneBefore, ["i"]],
    ]);
  });
});

describe("listing versions", () => {
  it("asks for the commits that changed the project file", async () => {
    const commit = (n) => ({
      sha: `sha${n}`,
      commit: {
        message: "User Save",
        author: { name: "Someone", date: "2026-01-01T00:00:00Z" },
        committer: { date: "2026-01-02T00:00:00Z" },
      },
      author: n === 0 ? null : { login: "someone" },
    });
    const request = vi.fn().mockResolvedValueOnce({
      data: Array.from({ length: VERSIONS_PER_PAGE }, (_, n) => commit(n)),
    });
    const first = await listVersions({ request }, { owner: "me", repo: "Box" });
    expect(request.mock.calls[0][0]).toBe("GET /repos/{owner}/{repo}/commits");
    expect(request.mock.calls[0][1]).toMatchObject({
      owner: "me",
      repo: "Box",
      path: "project.abundance",
      page: 1,
    });
    expect(first.hasMore).toBe(true);
    expect(first.versions.slice(0, 2)).toEqual([
      // A commit whose author has no GitHub account still has a name
      {
        id: "sha0",
        date: "2026-01-02T00:00:00Z",
        message: "User Save",
        author: "Someone",
      },
      {
        id: "sha1",
        date: "2026-01-02T00:00:00Z",
        message: "User Save",
        author: "someone",
      },
    ]);

    request.mockResolvedValueOnce({ data: [commit(1)] });
    const last = await listVersions(
      { request },
      { owner: "me", repo: "Box", page: 2 },
    );
    expect(last.hasMore).toBe(false);
    // No branch is named, so GitHub lists the default one
    expect(request.mock.calls[1][1]).not.toHaveProperty("sha");
  });

  it("lists the versions of a branch when one is named", async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: [] });
    await listVersions(
      { request },
      { owner: "me", repo: "Box", branch: "idea" },
    );
    expect(request.mock.calls[0][1]).toMatchObject({
      sha: "idea",
      path: "project.abundance",
    });
  });

  it("adds a page without the versions that are listed already", () => {
    const [a, b, c, d] = ["a", "b", "c", "d"].map((id) =>
      version(id, "User Save", "2026-01-01T00:00:00Z"),
    );
    // A save since the last page was listed moved b onto this one
    expect(addVersions([a, b], [b, c, d])).toEqual([a, b, c, d]);
    expect(addVersions([], [a, a])).toEqual([a]);
    const listed = [a];
    expect(addVersions(listed, [])).toEqual([a]);
    expect(addVersions(listed, [b])).not.toBe(listed);
    expect(listed).toEqual([a]);
  });
});

describe("loading a version", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the file at that commit, signed in or not", async () => {
    const request = vi.fn().mockResolvedValue({ data: '{"name":"Box"}' });
    const where = { owner: "me", repo: "Box", id: "abc" };
    expect(await fetchVersion({ request }, where)).toBe('{"name":"Box"}');
    // Its contents, in one request that the browser's cache can't answer
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]).toMatchObject({
      owner: "me",
      repo: "Box",
      path: "project.abundance",
      ref: "abc",
      mediaType: { format: "raw" },
    });
    expect(request.mock.calls[0][1].request.fetch).toBe(uncachedFetch);

    const get = vi.fn().mockResolvedValue(new Response('{"name":"Old"}'));
    vi.stubGlobal("fetch", get);
    expect(await fetchVersion(null, where)).toBe('{"name":"Old"}');
    expect(get).toHaveBeenCalledWith(
      "https://raw.githubusercontent.com/me/Box/abc/project.abundance",
    );

    get.mockResolvedValue(new Response("", { status: 404 }));
    await expect(fetchVersion(null, where)).rejects.toThrow("404");

    const missing = Object.assign(new Error("Not Found - https://docs"), {
      status: 404,
    });
    request.mockRejectedValueOnce(missing);
    await expect(fetchVersion({ request }, where)).rejects.toThrow(
      "GitHub has no project file for this version.",
    );
    const limited = Object.assign(new Error("rate limit"), { status: 403 });
    request.mockRejectedValueOnce(limited);
    await expect(fetchVersion({ request }, where)).rejects.toBe(limited);
  });

  it("takes nothing but a project for the project", async () => {
    // What GitHub says about a file, which a request for a large file's
    // contents got back from the browser's cache
    const description = {
      type: "file",
      name: "project.abundance",
      path: "project.abundance",
      sha: "b10b",
      size: 10939526,
      content: "",
      encoding: "none",
      git_url: "https://api.github.com/repos/me/Box/git/blobs/b10b",
    };
    await expect(
      fetchVersion(
        { request: async () => ({ data: description }) },
        { owner: "me", repo: "Box", id: "abc" },
      ),
    ).rejects.toThrow("description of the file");

    const project = { atomType: "Molecule", name: "Box", allAtoms: [] };
    expect(parseVersion(JSON.stringify(project))).toEqual(project);
    expect(parseVersion('{"atomType":"Molecule"}')).toEqual({
      atomType: "Molecule",
    });
    for (const other of [description, { name: "Box" }, [], null, "text", 5]) {
      expect(() => parseVersion(JSON.stringify(other))).toThrow(
        "didn't send this version's project file",
      );
    }
    expect(() => parseVersion("<html>Not Found</html>")).toThrow(
      "can't be read",
    );
  });

  it("loads the project's own imported files as they were then", () => {
    const project = {
      allAtoms: [
        {
          atomType: "Import",
          fileName: "a.svg",
          repoOwner: "Me",
          repoName: "box",
        },
        {
          atomType: "Molecule",
          allAtoms: [
            {
              atomType: "Input",
              fileName: "b.stl",
              repoOwner: "me",
              repoName: "Box",
            },
            {
              atomType: "Import",
              fileName: "c.step",
              repoOwner: "other",
              repoName: "Lib",
            },
            {
              atomType: "Import",
              fileName: "d.png",
              repoOwner: "me",
              repoName: "Box",
              gitRef: "v1",
            },
            { atomType: "Circle" },
          ],
        },
      ],
    };
    pinImportedFiles(project, { owner: "me", repo: "Box", id: "abc" });
    const [a, { allAtoms: inner }] = project.allAtoms;
    expect([a, ...inner].map((atom) => atom.gitRef)).toEqual([
      "abc",
      "abc",
      undefined, // another repository's file
      "v1", // already tied to a version
      undefined,
    ]);
  });
});

describe("reverting", () => {
  /** GitHub's git endpoints over commits, trees and blobs kept in memory. */
  class FakeRepo {
    constructor() {
      this.trees = new Map();
      this.commits = new Map();
      this.blobs = new Set();
      this.writes = [];
      this.onRefUpdate = () => {};
      this.rest = {
        repos: {
          listCommits: async () => ({
            data: [{ commit: { message: this.lastPictureCommit } }],
          }),
        },
      };
      this.lastPictureCommit = "User Save";
      // The branch the commits are on, and whether its name was asked for
      this.ref = "heads/trunk";
      this.askedForDefaultBranch = false;
    }
    tree(files) {
      const sha = `tree:${JSON.stringify(Object.entries(files).sort())}`;
      this.trees.set(sha, files);
      Object.values(files).forEach((blob) => this.blobs.add(blob));
      return sha;
    }
    commit(message, files, parents = this.head ? [this.head] : []) {
      const sha = `c${this.commits.size + 1}`;
      this.commits.set(sha, { message, tree: this.tree(files), parents });
      return sha;
    }
    push(message, files) {
      this.head = this.commit(message, files);
      return this.head;
    }
    files(commit) {
      return this.trees.get(this.commits.get(commit).tree);
    }
    log() {
      const entries = [];
      for (let sha = this.head; sha; sha = this.commits.get(sha).parents[0]) {
        entries.push(this.commits.get(sha).message);
      }
      return entries;
    }
    request = async (route, params) => {
      const [method, path] = route.split(" /repos/{owner}/{repo}");
      if (method !== "GET") this.writes.push(route);
      switch (`${method} ${path}`) {
        case "GET ":
          this.askedForDefaultBranch = true;
          return { data: { default_branch: "trunk" } };
        case "GET /git/ref/{ref}":
          expect(params.ref).toBe(this.ref);
          return { data: { object: { sha: this.head } } };
        case "GET /git/commits/{commit_sha}":
          return {
            data: { tree: { sha: this.commits.get(params.commit_sha).tree } },
          };
        case "GET /git/trees/{tree_sha}":
          return {
            data: {
              truncated: false,
              tree: Object.entries(this.trees.get(params.tree_sha)).map(
                ([path, sha]) => ({ path, sha, mode: "100644", type: "blob" }),
              ),
            },
          };
        case "POST /git/blobs": {
          const sha = `blob of ${params.content}`;
          this.blobs.add(sha);
          return { data: { sha } };
        }
        case "POST /git/trees": {
          const files = { ...this.trees.get(params.base_tree) };
          for (const { path, sha } of params.tree) {
            expect(this.blobs.has(sha)).toBe(true);
            files[path] = sha;
          }
          return { data: { sha: this.tree(files) } };
        }
        case "POST /git/commits":
          return {
            data: {
              sha: this.commit(
                params.message,
                this.trees.get(params.tree),
                params.parents,
              ),
            },
          };
        case "PATCH /git/refs/{ref}":
          expect(params.ref).toBe(this.ref);
          expect(params.force).toBe(false);
          this.onRefUpdate();
          if (this.commits.get(params.sha).parents[0] !== this.head) {
            const parent = this.commits.get(
              this.commits.get(params.sha).parents[0],
            );
            if (parent?.parents[0] !== this.head) {
              throw Object.assign(new Error("not a fast forward"), {
                status: 422,
              });
            }
          }
          this.head = params.sha;
          return { data: {} };
        default:
          throw new Error(`Unexpected ${route}`);
      }
    };
  }

  const oldProject = {
    allAtoms: [
      {
        atomType: "Molecule",
        allAtoms: [{ atomType: "Import", fileName: "logo.svg" }],
      },
    ],
  };
  let repo;
  let old;
  const target = () => ({
    owner: "me",
    repo: "Box",
    version: version(old, "User Save", "2026-03-01T12:00:00Z"),
    project: oldProject,
  });

  beforeEach(() => {
    GlobalVariables.currentAWSnode = { owner: "me", repoName: "Box" };
    repo = new FakeRepo();
    repo.push("Initialize repo", { "project.abundance": "p0" });
    old = repo.push("User Save", {
      "project.abundance": "p1",
      "README.md": "r1",
      "BillOfMaterials.md": "b1",
      "project.png": "pic1",
      "readmeid-4.svg": "svg1",
      "logo.svg": "logo",
      "data.csv": "d1",
    });
    repo.push("User Save", {
      "project.abundance": "p2",
      "README.md": "r2",
      "BillOfMaterials.md": "b2",
      "project.png": "pic2",
      "data.csv": "d2",
      "notes.md": "n2",
    });
  });

  it("puts the model's files back as a new version and leaves the rest", async () => {
    const result = await revertToVersion(repo, target());
    expect(result).toEqual({ committed: true, id: repo.head });
    expect(repo.files(repo.head)).toEqual({
      "project.abundance": "p1",
      "README.md": "r1",
      "BillOfMaterials.md": "b1",
      "project.png": "pic1",
      "readmeid-4.svg": "svg1",
      "logo.svg": "logo", // deleted since, but an atom loads it
      "data.csv": "d2", // the user's own files aren't part of the model
      "notes.md": "n2",
    });
    expect(repo.log()).toEqual([
      `Revert to version ${old} from 2026-03-01T12:00:00Z`,
      "User Save",
      "User Save",
      "Initialize repo",
    ]);
    // Nothing is uploaded: the old files are still on GitHub
    expect(repo.writes.filter((route) => route.includes("blobs"))).toEqual([]);
  });

  it("saves changes that weren't saved yet as a version first", async () => {
    await revertToVersion(repo, { ...target(), unsavedProject: "p3" });
    expect(repo.log().slice(0, 3)).toEqual([
      `Revert to version ${old} from 2026-03-01T12:00:00Z`,
      "Save before reverting",
      "User Save",
    ]);
    const [saved] = repo.commits.get(repo.head).parents;
    expect(repo.files(saved)["project.abundance"]).toBe("blob of p3");
    expect(repo.files(repo.head)["project.abundance"]).toBe("p1");
  });

  it("can go back to the last saved version, dropping unsaved changes", async () => {
    const last = repo.head;
    await revertToVersion(repo, {
      ...target(),
      version: version(last, "User Save", "2026-03-02T12:00:00Z"),
      project: { allAtoms: [] },
      unsavedProject: "p3",
    });
    expect(repo.files(repo.head)).toEqual(repo.files(last));
    expect(repo.log()[1]).toBe("Save before reverting");
  });

  it("reverts the branch it's told to", async () => {
    repo.ref = "heads/idea";
    await revertToVersion(repo, { ...target(), branch: "idea" });
    expect(repo.files(repo.head)["project.abundance"]).toBe("p1");
    expect(repo.askedForDefaultBranch).toBe(false);
  });

  it("saves a project file as a version of its own", async () => {
    const saving = {
      owner: "me",
      repo: "Box",
      content: "p3",
      message: "Save before switching branches",
    };
    const result = await saveProjectFile(repo, saving);
    expect(result).toEqual({ committed: true, id: repo.head });
    expect(repo.files(repo.head)).toMatchObject({
      "project.abundance": "blob of p3",
      "README.md": "r2", // made again at the editor's next save
    });
    expect(repo.log()[0]).toBe("Save before switching branches");

    // Nothing to save: no empty version
    const again = await saveProjectFile(repo, saving);
    expect(again).toEqual({ committed: false, id: repo.head });
    expect(repo.log()).toHaveLength(4);

    repo.ref = "heads/idea";
    repo.askedForDefaultBranch = false;
    await saveProjectFile(repo, { ...saving, content: "p4", branch: "idea" });
    expect(repo.askedForDefaultBranch).toBe(false);
  });

  it("makes no commit when nothing would change", async () => {
    await revertToVersion(repo, target());
    const head = repo.head;
    expect(await revertToVersion(repo, target())).toEqual({
      committed: false,
      id: head,
    });
    expect(repo.head).toBe(head);
  });

  it("keeps a thumbnail the user chose", async () => {
    repo.lastPictureCommit = "Update project thumbnail";
    await revertToVersion(repo, target());
    expect(repo.files(repo.head)["project.png"]).toBe("pic2");
    expect(repo.files(repo.head)["project.abundance"]).toBe("p1");
  });

  it("builds on a save that got in first, and gives up if they keep coming", async () => {
    let saves = 1;
    repo.onRefUpdate = () => {
      if (saves-- > 0) {
        repo.push("Auto Save", { ...repo.files(repo.head), "notes.md": "n3" });
      }
    };
    await revertToVersion(repo, target());
    expect(repo.log().slice(0, 2)).toEqual([
      `Revert to version ${old} from 2026-03-01T12:00:00Z`,
      "Auto Save",
    ]);
    expect(repo.files(repo.head)["notes.md"]).toBe("n3");

    saves = Infinity;
    await expect(
      revertToVersion(repo, { ...target(), unsavedProject: "p4" }),
    ).rejects.toThrow("fast forward");
  });

  it("refuses a version without a project file", async () => {
    const bare = repo.commit("Delete everything", { "README.md": "r" });
    await expect(
      revertToVersion(repo, { ...target(), version: version(bare, "", "") }),
    ).rejects.toThrow("no project file");
    expect(repo.writes).toEqual([]);
  });

  it("restores nothing that wasn't in the version", () => {
    const files = new Map([
      ["project.abundance", { mode: "100644", sha: "p" }],
    ]);
    expect(filesToRestore(files, oldProject, false)).toEqual([
      { path: "project.abundance", mode: "100644", type: "blob", sha: "p" },
    ]);
  });
});

describe("the project index", () => {
  it("lists the inputs and GitHub molecules of the project", () => {
    const library = (repoName) => ({
      atomType: "GitHubMolecule",
      parentRepo: { owner: "lib", repoName, description: "left out" },
      allAtoms: [
        {
          atomType: "GitHubMolecule",
          parentRepo: { owner: "lib", repoName: "inside" },
        },
      ],
    });
    expect(
      indexFields({
        allAtoms: [
          { atomType: "Input", name: "Width", type: "number" },
          { atomType: "Input", name: "Depth" },
          {
            atomType: "Molecule",
            allAtoms: [library("bolt"), { atomType: "Input", name: "No" }],
          },
          library("nut"),
          { atomType: "GitHubMolecule" },
        ],
      }),
    ).toEqual({
      projectInputs: [
        { name: "Width", type: "number" },
        { name: "Depth", type: "number" },
      ],
      githubMoleculesUsed: [
        { owner: "lib", repoName: "bolt" },
        { owner: "lib", repoName: "nut" },
      ],
    });
  });
});

describe("opening the project after a revert", () => {
  it("is done at the commit it's given, once", () => {
    loadNextAt("Me/Box", "abc");
    expect(takeNextLoad("me/box")).toBe("abc");
    expect(takeNextLoad("me/box")).toBeUndefined();
  });

  it("doesn't affect another project", () => {
    loadNextAt("me/Box", "abc");
    expect(takeNextLoad("me/Other")).toBeUndefined();
    expect(takeNextLoad("me/Box")).toBeUndefined();
  });

  it("is forgotten after a while, when there may be newer saves", () => {
    vi.useFakeTimers();
    loadNextAt("me/Box", "abc");
    vi.advanceTimersByTime(3 * 60 * 1000);
    expect(takeNextLoad("me/Box")).toBeUndefined();
    vi.useRealTimers();
  });
});
