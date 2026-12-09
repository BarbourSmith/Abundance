import { describe, it, expect } from "vitest";
import {
  pullRequestHeadMismatch,
  syncHeadWithBase,
} from "../src/js/pullRequestSync.js";

const PREVIEWED = {
  headOwner: "me",
  headRepo: "chair",
  branch: "main",
  headSha: "abc123",
};

/** A pull request as GitHub's API returns it, from me/chair's main at abc123. */
function pullRequest(head = {}) {
  return {
    head: {
      repo: { full_name: "me/chair" },
      ref: "main",
      sha: "abc123",
      ...head,
    },
  };
}

describe("pullRequestHeadMismatch", () => {
  it("allows a pull request whose head is the previewed commit", () => {
    expect(pullRequestHeadMismatch(pullRequest(), PREVIEWED)).toBeNull();
  });

  it("ignores case in the repository name, as GitHub does", () => {
    const pr = pullRequest({ repo: { full_name: "Me/Chair" } });
    expect(pullRequestHeadMismatch(pr, PREVIEWED)).toBeNull();
  });

  it("refuses a pull request from another repository", () => {
    const pr = pullRequest({ repo: { full_name: "someone/chair" } });
    expect(pullRequestHeadMismatch(pr, PREVIEWED)).toMatch(/someone\/chair/);
  });

  it("refuses a pull request whose head repository was deleted", () => {
    const pr = pullRequest({ repo: null });
    expect(pullRequestHeadMismatch(pr, PREVIEWED)).toMatch(/no longer exists/);
  });

  it("refuses a pull request from another branch", () => {
    const pr = pullRequest({ ref: "experiment" });
    expect(pullRequestHeadMismatch(pr, PREVIEWED)).toMatch(/experiment/);
  });

  it("refuses when the head moved after the preview loaded", () => {
    const pr = pullRequest({ sha: "def456" });
    expect(pullRequestHeadMismatch(pr, PREVIEWED)).toMatch(/changed/);
  });

  it("refuses when the preview isn't tied to a commit", () => {
    const unknown = { ...PREVIEWED, headSha: undefined };
    expect(pullRequestHeadMismatch(pullRequest(), unknown)).toMatch(/Reload/);
  });
});

describe("syncHeadWithBase with expectedHeadSha", () => {
  /** A fake Octokit whose head branch is at headSha; records writes. */
  function fakeOcto(headSha) {
    const writes = [];
    const octo = {
      request: async (route, params) => {
        if (!route.startsWith("GET")) writes.push(route);
        switch (route) {
          case "GET /repos/{owner}/{repo}/git/ref/{ref}":
            return {
              data: {
                object: { sha: params.owner === "me" ? headSha : "base-sha" },
              },
            };
          case "GET /repos/{owner}/{repo}/compare/{basehead}":
            return { data: { ahead_by: 0, behind_by: 1 } };
          case "PATCH /repos/{owner}/{repo}/git/refs/{ref}":
            return { data: {} };
          default:
            throw new Error(`Unexpected request ${route}`);
        }
      },
    };
    return { octo, writes };
  }

  const OPTIONS = {
    baseOwner: "maker",
    baseRepo: "chair",
    headOwner: "me",
    headRepo: "chair",
  };

  it("refuses without writing when the head moved", async () => {
    const { octo, writes } = fakeOcto("def456");
    await expect(
      syncHeadWithBase(octo, { ...OPTIONS, expectedHeadSha: "abc123" }),
    ).rejects.toThrow(/changed/);
    expect(writes).toEqual([]);
  });

  it("syncs when the head is still the expected commit", async () => {
    const { octo, writes } = fakeOcto("abc123");
    const result = await syncHeadWithBase(octo, {
      ...OPTIONS,
      expectedHeadSha: "abc123",
    });
    expect(result).toEqual({ status: "synced", headSha: "base-sha" });
    expect(writes).toEqual(["PATCH /repos/{owner}/{repo}/git/refs/{ref}"]);
  });
});
