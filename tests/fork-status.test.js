import { describe, it, expect, beforeEach } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";
import { fetchForkStatus } from "../src/js/forkStatus.js";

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
