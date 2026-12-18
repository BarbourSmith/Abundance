import { describe, it, expect, beforeEach } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";
import {
  fetchForkStatus,
  resetForkToParent,
  syncForkWithParent,
} from "../src/js/forkStatus.js";

const FORK_REPO = {
  name: "chair",
  owner: { login: "me" },
  default_branch: "main",
  permissions: { push: true },
  parent: { name: "chair", owner: { login: "maker" }, default_branch: "main" },
};

/** A fake Octokit answering the requests fetchForkStatus makes. */
function fakeOcto({ repo = FORK_REPO, aheadBy = 0, behindBy = 0 } = {}) {
  const requests = [];
  const octo = {
    request: async (route, params) => {
      requests.push({ route, params });
      switch (route) {
        case "GET /repos/{owner}/{repo}":
          return { data: repo };
        case "GET /repos/{owner}/{repo}/compare/{basehead}":
          return { data: { ahead_by: aheadBy, behind_by: behindBy } };
        default:
          throw new Error(`Unexpected request ${route}`);
      }
    },
  };
  return { octo, requests };
}

describe("fetchForkStatus", () => {
  beforeEach(() => {
    GlobalVariables.currentRepo = null;
  });

  it("compares the fork's branch with its parent's on GitHub", async () => {
    const { octo, requests } = fakeOcto({ aheadBy: 1, behindBy: 3 });
    const status = await fetchForkStatus(octo, { owner: "me", repo: "chair" });
    expect(status).toEqual({
      aheadBy: 1,
      behindBy: 3,
      parentOwner: "maker",
      parentRepo: "chair",
      owner: "me",
      repo: "chair",
      branch: "main",
      parentBranch: "main",
      canPush: true,
    });
    const compare = requests.find((r) => r.route.includes("compare")).params;
    expect(compare).toMatchObject({
      owner: "maker",
      repo: "chair",
      basehead: "main...me:main",
    });
  });

  it("reuses the repo data the project load fetched", async () => {
    GlobalVariables.currentRepo = FORK_REPO;
    const { octo, requests } = fakeOcto();
    await fetchForkStatus(octo, { owner: "Me", repo: "chair" });
    expect(requests.map((r) => r.route)).toEqual([
      "GET /repos/{owner}/{repo}/compare/{basehead}",
    ]);
  });

  it("returns null for a repo GitHub doesn't list as a fork", async () => {
    const { octo } = fakeOcto({ repo: { ...FORK_REPO, parent: undefined } });
    expect(await fetchForkStatus(octo, { owner: "me", repo: "chair" })).toBe(
      null,
    );
  });
});

describe("syncForkWithParent", () => {
  const STATUS = {
    parentOwner: "maker",
    parentRepo: "chair",
    owner: "me",
    repo: "chair",
    branch: "main",
  };

  it("fast-forwards a fork with no changes of its own", async () => {
    const requests = [];
    const octo = {
      request: async (route, params) => {
        requests.push({ route, params });
        if (route === "GET /repos/{owner}/{repo}/git/ref/{ref}") {
          return { data: { object: { sha: `${params.owner}-sha` } } };
        }
        if (route === "GET /repos/{owner}/{repo}/compare/{basehead}") {
          return { data: { ahead_by: 0, behind_by: 2 } };
        }
        if (route === "PATCH /repos/{owner}/{repo}/git/refs/{ref}") {
          return { data: {} };
        }
        throw new Error(`Unexpected request ${route}`);
      },
    };
    expect(await syncForkWithParent(octo, STATUS)).toBe("maker-sha");
    const update = requests.find((r) => r.route.startsWith("PATCH")).params;
    expect(update).toMatchObject({
      owner: "me",
      repo: "chair",
      ref: "heads/main",
      sha: "maker-sha",
      force: false,
    });
  });
});

describe("resetForkToParent", () => {
  it("force-moves the fork's branch to the parent's latest commit", async () => {
    const requests = [];
    const octo = {
      request: async (route, params) => {
        requests.push({ route, params });
        if (route === "GET /repos/{owner}/{repo}/git/ref/{ref}") {
          return { data: { object: { sha: `${params.owner}-sha` } } };
        }
        if (route === "PATCH /repos/{owner}/{repo}/git/refs/{ref}") {
          return { data: {} };
        }
        throw new Error(`Unexpected request ${route}`);
      },
    };
    const sha = await resetForkToParent(octo, {
      parentOwner: "maker",
      parentRepo: "chair",
      parentBranch: "master",
      owner: "me",
      repo: "chair",
      branch: "main",
    });
    expect(sha).toBe("maker-sha");
    expect(requests[0].params).toMatchObject({
      owner: "maker",
      repo: "chair",
      ref: "heads/master",
    });
    expect(requests[1].params).toMatchObject({
      owner: "me",
      repo: "chair",
      ref: "heads/main",
      sha: "maker-sha",
      force: true,
    });
  });
});
