/**
 * Reading files from GitHub (src/js/githubFileUtils.js).
 *
 * The browser keeps what GitHub's API answers for a minute and goes by the
 * address alone. A file asked for at a commit has the same address for its
 * description and its contents, so the request for the contents must skip
 * the cache, or it gets the description back.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/github-file-utils.test.js
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchGitHubFileContent,
  fetchRawFileAt,
  isFileDescription,
  uncachedFetch,
} from "../src/js/githubFileUtils.js";

/** What the contents API says about a file too large to come with it. */
const description = (changes = {}) => ({
  type: "file",
  name: "project.abundance",
  path: "project.abundance",
  sha: "b10b",
  size: 5_000_000,
  content: "",
  encoding: "none",
  url: "https://api.github.com/repos/me/Box/contents/project.abundance?ref=c0ffee",
  git_url: "https://api.github.com/repos/me/Box/git/blobs/b10b",
  download_url:
    "https://raw.githubusercontent.com/me/Box/c0ffee/project.abundance",
  ...changes,
});
const PROJECT = '{"atomType":"Molecule","name":"Box","allAtoms":[]}';
const octokitAnswering = (data) => ({
  request: vi.fn().mockResolvedValue({ data }),
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("uncachedFetch", () => {
  it("tells the browser not to answer from its cache", async () => {
    const answer = new Response("fresh");
    const realFetch = vi.fn().mockResolvedValue(answer);
    vi.stubGlobal("fetch", realFetch);
    const options = { headers: { accept: "application/vnd.github.v3.raw" } };
    const response = await uncachedFetch("https://api.github.com/x", options);
    expect(await response.text()).toBe("fresh");
    expect(realFetch).toHaveBeenCalledWith("https://api.github.com/x", {
      ...options,
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });
  });
});

describe("a file too large to come with its description", () => {
  it("is asked for raw, at the same address, without the cache", async () => {
    const octokit = octokitAnswering(PROJECT);
    expect(await fetchGitHubFileContent(description(), { octokit })).toBe(
      PROJECT,
    );
    expect(octokit.request).toHaveBeenCalledTimes(1);
    const [route, options] = octokit.request.mock.calls[0];
    expect(route).toBe(`GET ${description().url}`);
    expect(options.mediaType).toEqual({ format: "raw" });
    expect(options.request.fetch).toBe(uncachedFetch);
  });

  it("is never taken to be its own description", async () => {
    // What the browser's cache would answer with
    const octokit = octokitAnswering(description());
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const download = vi.fn().mockResolvedValue(new Response(PROJECT));
    vi.stubGlobal("fetch", download);
    // The file can still be had from its download address
    expect(await fetchGitHubFileContent(description(), { octokit })).toBe(
      PROJECT,
    );
    expect(download.mock.calls[0][0]).toBe(description().download_url);

    // ... and without one, it's an error, not a project
    await expect(
      fetchGitHubFileContent(description({ download_url: null }), { octokit }),
    ).rejects.toThrow("description of the file");
  });

  it("comes back as text however GitHub's answer was read", async () => {
    const parsed = octokitAnswering(JSON.parse(PROJECT)); // served as JSON
    expect(
      JSON.parse(
        await fetchGitHubFileContent(description(), { octokit: parsed }),
      ),
    ).toEqual(JSON.parse(PROJECT));
    const bytes = octokitAnswering(new TextEncoder().encode(PROJECT).buffer);
    expect(
      await fetchGitHubFileContent(description(), { octokit: bytes }),
    ).toBe(PROJECT);
  });
});

describe("a small file", () => {
  it("is read from its description without another request", async () => {
    const octokit = octokitAnswering("unused");
    const small = description({
      path: "notes.txt",
      encoding: "base64",
      content: btoa("hello"),
    });
    expect(await fetchGitHubFileContent(small, { octokit })).toBe("hello");
    expect(octokit.request).not.toHaveBeenCalled();
  });
});

describe("fetchRawFileAt", () => {
  const file = { owner: "me", repo: "Box", path: "project.abundance" };

  it("asks for the file as it was at a commit, in one request", async () => {
    const octokit = octokitAnswering(PROJECT);
    expect(await fetchRawFileAt(octokit, { ...file, ref: "c0ffee" })).toBe(
      PROJECT,
    );
    expect(octokit.request).toHaveBeenCalledTimes(1);
    const [route, options] = octokit.request.mock.calls[0];
    expect(route).toBe("GET /repos/{owner}/{repo}/contents/{path}");
    expect(options).toMatchObject({
      ...file,
      ref: "c0ffee",
      mediaType: { format: "raw" },
    });
    expect(options.request.fetch).toBe(uncachedFetch);
  });

  it("leaves the commit out to get the latest", async () => {
    const octokit = octokitAnswering(PROJECT);
    await fetchRawFileAt(octokit, file);
    expect(octokit.request.mock.calls[0][1]).not.toHaveProperty("ref");
  });

  it("refuses the file's description", async () => {
    await expect(
      fetchRawFileAt(octokitAnswering(description()), file),
    ).rejects.toThrow("description of the file");
  });
});

describe("isFileDescription", () => {
  it("tells GitHub's description of a file from a project", () => {
    expect(isFileDescription(description())).toBe(true);
    expect(isFileDescription(JSON.parse(PROJECT))).toBe(false);
    // A project may well have atoms that hold these words
    expect(isFileDescription({ type: "file", name: "Import" })).toBe(false);
    for (const other of [null, undefined, "text", 5, []]) {
      expect(isFileDescription(other)).toBe(false);
    }
  });
});
