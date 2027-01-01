/**
 * What the Collaborate page does on GitHub.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/collaboration.test.js
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const sync = vi.hoisted(() => ({
  syncHeadWithBase: vi.fn(),
  openPullRequest: vi.fn(),
}));
const requests = vi.hoisted(() => ({
  fetchPullRequest: vi.fn(),
  mergePullRequest: vi.fn(),
}));
vi.mock("../src/js/pullRequestSync.js", async (original) => ({
  ...(await original()),
  ...sync,
}));
vi.mock("../src/js/pullRequests.js", () => requests);

import {
  acceptRequest,
  compareIncoming,
  getOriginalChanges,
  loadCollaboration,
  sendChanges,
  timeAgo,
  titleOf,
  waitingIn,
} from "../src/js/collaboration.js";

const fork = {
  owner: "me",
  repo: "lamp",
  branch: "main",
  parentOwner: "maker",
  parentRepo: "lamp",
  headSha: "mine",
};
const conflicts = [{ id: "c1", main: 1, head: 2 }];

beforeEach(() => {
  vi.resetAllMocks();
  sync.openPullRequest.mockResolvedValue({ status: "created" });
});

describe("getting the original's changes", () => {
  it("asks which to keep, then goes on with the answers", async () => {
    sync.syncHeadWithBase
      .mockResolvedValueOnce({ status: "conflicts", conflicts })
      .mockResolvedValueOnce({ status: "synced", headSha: "merged" });
    const ask = vi.fn(async () => ({ c1: "main" }));
    expect(await getOriginalChanges({}, fork, ask)).toBe("merged");
    expect(ask).toHaveBeenCalledWith(conflicts);
    expect(sync.syncHeadWithBase.mock.calls[1][1]).toMatchObject({
      resolutions: { c1: "main" },
      expectedHeadSha: "mine",
    });
  });

  it("changes nothing when the user cancels", async () => {
    sync.syncHeadWithBase.mockResolvedValue({ status: "conflicts", conflicts });
    expect(await getOriginalChanges({}, fork, async () => null)).toBeNull();
    expect(sync.syncHeadWithBase).toHaveBeenCalledTimes(1);
  });
});

it("shows the original's side of what both changed, and keeps the rest", async () => {
  const saved = (wide, tall) => ({
    atomType: "Molecule",
    uniqueID: 1,
    topLevel: true,
    allConnectors: [],
    allAtoms: [
      ["Wide", 2, wide],
      ["Tall", 3, tall],
    ].map(([name, uniqueID, value]) => ({
      atomType: "Circle",
      name,
      uniqueID,
      ioValues: [{ name: "diameter", ioValue: value }],
      x: 0.5,
      y: 0.5,
    })),
  });
  const { after, both, changes } = compareIncoming(
    { start: saved(1, 1), own: saved(2, 5), latest: saved(3, 1) },
    { owner: "me", repo: "lamp", id: "own" },
    { owner: "maker", repo: "lamp", id: "latest" },
  );
  expect(changes.map(({ name }) => name)).toEqual(["Wide"]);
  expect(both).toEqual(["Wide (Circle) › diameter"]);
  const { allAtoms } = await after.getProject();
  expect(allAtoms.map(({ ioValues }) => ioValues[0].ioValue)).toEqual([3, 5]);
});

describe("sending changes", () => {
  it("brings the copy up to date first", async () => {
    sync.syncHeadWithBase.mockResolvedValue({
      status: "synced",
      headSha: "merged",
    });
    expect(await sendChanges({}, fork, "Wider top. It fits.\n")).toEqual({
      headSha: "merged",
    });
    expect(sync.openPullRequest.mock.calls[0][1]).toMatchObject({
      baseOwner: "maker",
      headOwner: "me",
      title: "Wider top",
      description: "Wider top. It fits.",
    });
  });

  it("says so if the copy changed but nothing was sent", async () => {
    sync.syncHeadWithBase.mockResolvedValue({
      status: "synced",
      headSha: "merged",
    });
    sync.openPullRequest.mockRejectedValue(new Error("offline"));
    await expect(sendChanges({}, fork, "x")).rejects.toMatchObject({
      message: "offline",
      headSha: "merged",
    });
  });
});

describe("accepting", () => {
  const project = { owner: "maker", repo: "lamp", branch: "main" };
  const request = {
    number: 7,
    headOwner: "sam",
    headRepo: "lamp",
    headBranch: "main",
    headSha: "seen",
  };
  const pr = (sha) => ({
    number: 7,
    head: { sha, ref: "main", repo: { full_name: "sam/lamp" } },
  });

  it("merges exactly what was compared", async () => {
    requests.fetchPullRequest.mockResolvedValue({
      pr: pr("seen"),
      hasConflicts: false,
    });
    requests.mergePullRequest.mockResolvedValue("done");
    expect(await acceptRequest({}, project, request)).toEqual({
      sha: "done",
      headSha: "seen",
    });
    expect(requests.mergePullRequest.mock.calls[0][2]).toBe("seen");
    expect(sync.syncHeadWithBase).not.toHaveBeenCalled();
  });

  it("refuses changes nobody has looked at", async () => {
    requests.fetchPullRequest.mockResolvedValue({
      pr: pr("newer"),
      hasConflicts: false,
    });
    await expect(acceptRequest({}, project, request)).rejects.toThrow(
      /changed/,
    );
    expect(requests.mergePullRequest).not.toHaveBeenCalled();
  });

  it("asks about what both changed", async () => {
    requests.fetchPullRequest
      .mockResolvedValueOnce({ pr: pr("seen"), hasConflicts: true })
      .mockResolvedValueOnce({ pr: pr("solved"), hasConflicts: false });
    sync.syncHeadWithBase
      .mockResolvedValueOnce({ status: "conflicts", conflicts })
      .mockResolvedValueOnce({ status: "synced", headSha: "solved" });
    requests.mergePullRequest.mockResolvedValue("done");
    const ask = async () => ({ c1: "main" });
    expect(await acceptRequest({}, project, request, ask)).toEqual({
      sha: "done",
      headSha: "solved",
    });
    expect(requests.mergePullRequest.mock.calls[0][2]).toBe("solved");
  });
});

it("lists what people sent to a project that isn't a copy", async () => {
  const octo = {
    request: async (route) =>
      route.endsWith("/pulls")
        ? {
            data: [
              {
                number: 7,
                title: "Wider top",
                body: "Wider top.",
                created_at: "2026-12-01",
                user: { login: "sam" },
                // The copy was deleted
                head: { repo: null, ref: "main", sha: "a" },
              },
            ],
          }
        : {
            data: {
              owner: { login: "maker" },
              name: "lamp",
              default_branch: "main",
              forks_count: 3,
            },
          },
  };
  const project = await loadCollaboration(octo, {
    owner: "maker",
    repo: "lamp",
  });
  expect(project).toMatchObject({ copies: 3, fork: null });
  // Its title says it all
  expect(project.requests[0]).toMatchObject({ by: "sam", description: "" });
  expect(waitingIn(project)).toBe(1);
  expect(waitingIn({ requests: [], fork: { isBehind: true } })).toBe(1);
  const branch = { isBehind: true, isBranch: true };
  expect(waitingIn({ requests: [], fork: branch })).toBe(0);
});

describe("a copy whose original", () => {
  const saved = {
    atomType: "Molecule",
    topLevel: true,
    allAtoms: [],
    allConnectors: [],
  };
  const github = ({ canRead = true } = {}) => ({
    request: async (route, params) => {
      const isOriginal = params.owner === "maker";
      if (route.endsWith("/pulls")) {
        const sent = {
          number: 7,
          title: "Wider",
          user: { login: "sam" },
          head: { repo: null, ref: "main", sha: "a" },
        };
        return { data: isOriginal ? [] : [sent] };
      }
      if (route.includes("/git/ref/")) {
        const branch = isOriginal ? "master" : "main";
        if (params.ref !== `heads/${branch}`) throw new Error("Not Found");
        return { data: { object: { sha: `${params.owner}-sha` } } };
      }
      if (route.includes("/compare/")) {
        return {
          data: {
            ahead_by: 1,
            behind_by: 1,
            merge_base_commit: { sha: "start" },
          },
        };
      }
      if (route.includes("/contents/")) {
        if (isOriginal && !canRead) throw new Error("Not Found");
        return { data: JSON.stringify(saved) };
      }
      return {
        data: {
          owner: { login: "me" },
          name: "lamp",
          default_branch: "main",
          parent: {
            owner: { login: "maker" },
            name: "lamp",
            default_branch: "master",
          },
        },
      };
    },
  });
  const mine = { owner: "me", repo: "lamp" };

  it("calls its branch something else is compared with that", async () => {
    const { fork: copy } = await loadCollaboration(github(), mine);
    expect(copy).toMatchObject({ parentBranch: "master", isBehind: true });
    expect(copy.error).toBeUndefined();
    sync.syncHeadWithBase.mockResolvedValue({
      status: "synced",
      headSha: "merged",
    });
    await sendChanges({}, copy, "Wider");
    const branches = { branch: "main", baseBranch: "master" };
    expect(sync.syncHeadWithBase.mock.calls[0][1]).toMatchObject(branches);
    expect(sync.openPullRequest.mock.calls[0][1]).toMatchObject(branches);
  });

  it("can't be read still shows what people sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const project = await loadCollaboration(github({ canRead: false }), mine);
    expect(project.requests).toHaveLength(1);
    expect(project.fork.error).toBeTruthy();
    expect(waitingIn(project)).toBe(1);
  });
});

describe("a branch", () => {
  const saved = {
    atomType: "Molecule",
    topLevel: true,
    allAtoms: [],
    allConnectors: [],
  };
  const github = {
    request: async (route, params) => {
      if (route.endsWith("/pulls")) {
        const repo = { name: "Lamp", owner: { login: "Me" } };
        const head = { repo, ref: "taller", sha: "taller-sha" };
        const isOriginal = params.owner === "maker";
        return {
          data: isOriginal
            ? []
            : [{ number: 9, title: "Taller", state: "open", head }],
        };
      }
      if (route.includes("/git/ref/")) {
        if (params.ref === "heads/gone") {
          throw Object.assign(new Error("Not Found"), { status: 404 });
        }
        const name = params.ref.replace("heads/", "");
        return { data: { object: { sha: `${params.owner}-${name}` } } };
      }
      if (route.includes("/compare/")) {
        return {
          data: {
            ahead_by: 1,
            behind_by: 0,
            merge_base_commit: { sha: params.basehead },
          },
        };
      }
      if (route.includes("/contents/")) return { data: JSON.stringify(saved) };
      return {
        data: {
          owner: { login: "me" },
          name: "lamp",
          default_branch: "main",
          parent: {
            owner: { login: "maker" },
            name: "lamp",
            default_branch: "main",
          },
        },
      };
    },
  };
  const load = (more) =>
    loadCollaboration(github, { owner: "me", repo: "lamp", ...more });

  it("is compared with the main one, and can be proposed to it", async () => {
    const project = await load({ openBranch: "taller" });
    expect(project).toMatchObject({ branch: "main", openBranch: "taller" });
    expect(project.fork).toMatchObject({
      isBranch: true,
      branch: "taller",
      parentOwner: "me",
      parentBranch: "main",
      headSha: "me-taller",
      sent: { number: 9, state: "waiting" },
    });
    expect(project.requests[0].isFromBranch).toBe(true);
    sync.syncHeadWithBase.mockResolvedValue({
      status: "up-to-date",
      headSha: "me-taller",
    });
    await sendChanges({}, project.fork, "");
    expect(sync.openPullRequest.mock.calls[0][1]).toMatchObject({
      baseOwner: "me",
      headOwner: "me",
      branch: "taller",
      baseBranch: "main",
      title: "", // named after the branches
    });
  });

  it("of a copy can be compared with the original instead", async () => {
    const { fork: copy } = await load({
      openBranch: "taller",
      withOriginal: true,
    });
    expect(copy).toMatchObject({ branch: "taller", parentOwner: "maker" });
    expect(copy.isBranch).toBeUndefined();
  });

  it("that is gone, or the main one, leaves the project as it was", async () => {
    for (const openBranch of ["gone", "main", null]) {
      const project = await load({ openBranch });
      expect(project.openBranch).toBeNull();
      expect(project.fork).toMatchObject({
        branch: "main",
        parentOwner: "maker",
      });
    }
  });
});

it("makes a title from what the user wrote", () => {
  expect(titleOf("Wider top. It fits my patio.")).toBe("Wider top");
  expect(titleOf("  Two\nlines")).toBe("Two");
  const long = titleOf("word ".repeat(30));
  expect(long.length).toBeLessThanOrEqual(61);
  expect(long.endsWith("word…")).toBe(true);
});

it("says how long ago", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  expect(timeAgo("2026-12-21T11:59:40Z", now)).toBe("just now");
  expect(timeAgo("2026-12-21T09:00:00Z", now)).toBe("3 hours ago");
  expect(timeAgo("2026-12-20T11:00:00Z", now)).toBe("yesterday");
});
