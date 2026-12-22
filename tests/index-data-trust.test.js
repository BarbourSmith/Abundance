/**
 * Data from the project index can be written by other people. Links built
 * from it must stay on github.com.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/index-data-trust.test.js
 */
import { describe, expect, it } from "vitest";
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
