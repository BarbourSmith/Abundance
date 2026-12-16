/**
 * Data from the project index can be written by other people. Links built
 * from it must stay on github.com, and "Reload from Github" must load the
 * fork parent that GitHub reports, not the index's parentRepo field.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/index-data-trust.test.js
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { setSignedInOctokit } from "../src/js/githubClient.js";
import { safeGitHubUrl } from "../src/js/safeUrl.js";

describe("safeGitHubUrl", () => {
  it("keeps https github.com links", () => {
    expect(safeGitHubUrl("https://github.com/owner/repo/pull/12")).toBe(
      "https://github.com/owner/repo/pull/12",
    );
  });

  it.each([
    "javascript:alert(1)",
    " javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://github.com/owner/repo/pull/12",
    "https://evil.example/owner/repo/pull/12",
    "https://github.com.evil.example/x",
    "https://github.com@evil.example/x",
    "https://user:pass@github.com/x",
    "//github.com/x",
    "/owner/repo/pull/12",
    "",
    null,
    undefined,
    42,
    { href: "https://github.com/x" },
  ])("rejects %s", (url) => {
    expect(safeGitHubUrl(url)).toBeNull();
  });
});

describe("Reload from Github", () => {
  let top;
  let calls;

  const fakeOctokit = (parent) => ({
    request: async (route, params) => {
      calls.push(["request", route, params]);
      return { data: { name: params.repo, owner: { login: params.owner }, parent } };
    },
    rest: {
      repos: {
        getContent: async (params) => {
          calls.push(["getContent", params]);
          // Never settle: the test only checks which repo would be loaded,
          // and must not clear the project.
          return new Promise(() => {});
        },
      },
    },
  });

  beforeEach(() => {
    calls = [];
    const canvas = document.createElement("canvas");
    GlobalVariables.canvas = { current: canvas };
    GlobalVariables.c = canvas.getContext("2d");
    GlobalVariables.writeToDisplay = () => {};
    top = new Molecule({
      x: 0.5,
      y: 0.5,
      parent: null,
      uniqueID: GlobalVariables.generateUniqueID(),
      topLevel: true,
      unitsKey: "MM",
    });
    GlobalVariables.topLevelMolecule = top;
    GlobalVariables.currentMolecule = top;
    GlobalVariables.currentAWSnode = {
      owner: "victim",
      repoName: "my-project",
      parentRepo: "attacker/evil-project",
    };
  });

  afterEach(() => {
    setSignedInOctokit(null);
  });

  it("loads the parent GitHub reports, ignoring the index", async () => {
    setSignedInOctokit(
      fakeOctokit({ name: "real-parent", owner: { login: "original" } }),
    );
    // reloadFork resolves only when the reload finishes, and getContent never
    // settles here, so don't await it: wait until getContent has been called.
    top.reloadFork();
    await vi.waitFor(() => {
      expect(calls.some((c) => c[0] === "getContent")).toBe(true);
    });

    expect(calls[0]).toEqual([
      "request",
      "GET /repos/{owner}/{repo}",
      { owner: "victim", repo: "my-project" },
    ]);
    const getContent = calls.find((c) => c[0] === "getContent");
    expect(getContent[1]).toMatchObject({
      owner: "original",
      repo: "real-parent",
      path: "project.abundance",
    });
    expect(JSON.stringify(calls)).not.toContain("attacker");
  });

  it("does nothing when GitHub says the repo is not a fork", async () => {
    setSignedInOctokit(fakeOctokit(undefined));
    await top.reloadFork();
    await new Promise((r) => setTimeout(r, 0));

    expect(calls.some((c) => c[0] === "getContent")).toBe(false);
    expect(JSON.stringify(calls)).not.toContain("attacker");
  });
});
