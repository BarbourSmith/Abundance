/**
 * Where links to the pull request page there used to be go.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/pull-link.test.js
 */
import { expect, it } from "vitest";
import { pullLinkTarget } from "../src/components/main-routes/PullLink.jsx";

const repos = (base, head) => ({
  baseOwner: base,
  baseRepo: "Lamp",
  headOwner: head,
  headRepo: "Lamp",
});
const address = (base, head, query, user) =>
  pullLinkTarget(repos(base, head), new URLSearchParams(query), user);

it("opens Collaborate on the user's project", () => {
  expect(address("me", "me", "base=main&head=a/b", "Me")).toBe(
    "/collaborate/me/Lamp?branch=a%2Fb",
  );
  expect(address("me", "sam", "pull_number=7", "me")).toBe(
    "/collaborate/me/Lamp?request=7",
  );
  expect(address("maker", "me", "", "me")).toBe("/collaborate/me/Lamp");
});

it("opens other people's on GitHub, or the project without a number", () => {
  const onGitHub = "https://github.com/maker/Lamp/pull/7";
  expect(address("maker", "sam", "pull_number=7", "me")).toBe(onGitHub);
  expect(address("maker", "sam", "pull_number=7", null)).toBe(onGitHub);
  expect(address("maker", "sam", "", "me")).toBe("/run/maker/Lamp");
  expect(address("me", "me", "head=a", null)).toBe("/run/me/Lamp");
  expect(address("maker", "sam", "pull_number=../x", null)).toBe(
    "/run/maker/Lamp",
  );
});
