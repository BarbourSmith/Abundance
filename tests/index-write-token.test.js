/**
 * Writes to the project index carry the signed-in user's GitHub token so
 * the Lambdas can check who is calling.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/index-write-token.test.js
 */
import { afterEach, describe, expect, it } from "vitest";
import { setSignedInOctokit } from "../src/js/githubClient.js";
import { withGitHubToken } from "../src/js/indexApi.js";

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
