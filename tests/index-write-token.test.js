/**
 * Writes to the project index carry the signed-in user's GitHub token so
 * the Lambdas can check who is calling.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/index-write-token.test.js
 */
import { afterEach, describe, expect, it } from "vitest";
import { setSignedInOctokit } from "../src/js/githubClient.js";
import { githubAuthHeaders, withGitHubToken } from "../src/js/indexApi.js";

afterEach(() => setSignedInOctokit(null));

describe("withGitHubToken", () => {
  it("adds the signed-in token", async () => {
    setSignedInOctokit({ auth: async () => ({ token: "dummy" }) });
    expect(await withGitHubToken({ owner: "a" })).toEqual({
      owner: "a",
      githubToken: "dummy",
    });
  });

  it("leaves the body alone when signed out or auth fails", async () => {
    expect(await withGitHubToken({ owner: "a" })).toEqual({ owner: "a" });
    setSignedInOctokit({
      auth: async () => {
        throw new Error("no");
      },
    });
    expect(await withGitHubToken({ owner: "a" })).toEqual({ owner: "a" });
  });
});

describe("githubAuthHeaders", () => {
  it("sends the signed-in token as a Bearer header", async () => {
    setSignedInOctokit({ auth: async () => ({ token: "dummy" }) });
    expect(await githubAuthHeaders()).toEqual({
      Authorization: "Bearer dummy",
    });
  });

  it("uses a client passed in, e.g. right after sign-in", async () => {
    const octokit = { auth: async () => ({ token: "fresh" }) };
    expect(await githubAuthHeaders(octokit)).toEqual({
      Authorization: "Bearer fresh",
    });
  });

  it("sends no header when signed out or auth fails", async () => {
    expect(await githubAuthHeaders()).toEqual({});
    setSignedInOctokit({
      auth: async () => {
        throw new Error("no");
      },
    });
    expect(await githubAuthHeaders()).toEqual({});
  });
});
