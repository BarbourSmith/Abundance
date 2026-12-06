/**
 * fetchSingleRepo returns a restricted record (owner, name, privateRepo)
 * for a private project when it can't confirm the caller can see it. Saving
 * must never treat that as the project's real details.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/index-restricted-node.test.js
 */
import { afterEach, describe, expect, it } from "vitest";
import { setSignedInOctokit } from "../src/js/githubClient.js";
import { fetchFullProjectNode, isRestrictedNode } from "../src/js/indexApi.js";

const RESTRICTED = {
  owner: "alice",
  repoName: "secret",
  privateRepo: true,
  restricted: true,
};
const FULL = {
  owner: "alice",
  repoName: "secret",
  privateRepo: true,
  description: "A box",
  topics: ["cad"],
};

function fakeFetch(response, calls = []) {
  return async (url, options) => {
    calls.push({ url, options });
    if (response instanceof Error) throw response;
    return response;
  };
}

const ok = (item) => ({ ok: true, json: async () => ({ item }) });

afterEach(() => setSignedInOctokit(null));

describe("isRestrictedNode", () => {
  it("spots the restricted record only", () => {
    expect(isRestrictedNode(RESTRICTED)).toBe(true);
    expect(isRestrictedNode(FULL)).toBe(false);
    expect(isRestrictedNode(null)).toBe(false);
  });
});

describe("fetchFullProjectNode", () => {
  it("returns the full record, asking with the signed-in token", async () => {
    setSignedInOctokit({ auth: async () => ({ token: "dummy" }) });
    const calls = [];
    const node = await fetchFullProjectNode(
      "alice",
      "secret",
      fakeFetch(ok(FULL), calls),
    );
    expect(node).toEqual(FULL);
    expect(calls[0].url).toMatch(
      /fetchSingleRepo\?owner=alice&repoName=secret$/,
    );
    expect(calls[0].options.headers).toEqual({ Authorization: "Bearer dummy" });
  });

  it("returns null when the index still gives the restricted record", async () => {
    expect(
      await fetchFullProjectNode("alice", "secret", fakeFetch(ok(RESTRICTED))),
    ).toBeNull();
  });

  it("returns null on errors", async () => {
    expect(
      await fetchFullProjectNode("alice", "secret", fakeFetch({ ok: false })),
    ).toBeNull();
    expect(
      await fetchFullProjectNode(
        "alice",
        "secret",
        fakeFetch(new Error("down")),
      ),
    ).toBeNull();
  });
});
