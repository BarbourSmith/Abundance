/**
 * A project's branches on GitHub: listing and naming them, starting one, and
 * remembering which one a project was switched to.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/project-branches.test.js
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";
import {
  branchNameProblem,
  branchQuery,
  branchTip,
  createBranch,
  listBranches,
  onOpenBranchChange,
  openBranchRef,
  openBranchTarget,
  rememberBranch,
  rememberedBranch,
  setOpenBranch,
  toBranchName,
} from "../src/js/projectBranches.js";

const branch = (name, sha = `${name}-sha`) => ({ name, commit: { sha } });

/** A fake Octokit over a repository's branches. */
function fakeOcto(branches, defaultBranch = "main") {
  const request = vi.fn(async (route, params) => {
    switch (route) {
      case "GET /repos/{owner}/{repo}":
        return { data: { default_branch: defaultBranch } };
      case "GET /repos/{owner}/{repo}/branches": {
        const start = (params.page - 1) * params.per_page;
        return { data: branches.slice(start, start + params.per_page) };
      }
      case "GET /repos/{owner}/{repo}/git/ref/{ref}":
        return { data: { object: { sha: `tip of ${params.ref}` } } };
      case "POST /repos/{owner}/{repo}/git/refs":
        if (branches.some(({ name }) => `refs/heads/${name}` === params.ref)) {
          throw Object.assign(new Error("Reference already exists"), {
            status: 422,
          });
        }
        return { data: {} };
      default:
        throw new Error(`Unexpected request ${route}`);
    }
  });
  return { request };
}
const routes = (octo) => octo.request.mock.calls.map(([route]) => route);

afterEach(() => {
  setOpenBranch(null);
  rememberBranch("me", "Box", null);
});

describe("listing branches", () => {
  it("puts the default branch first and the rest by name", async () => {
    const octo = fakeOcto(
      [branch("wider"), branch("trunk"), branch("Taller")],
      "trunk",
    );
    expect(await listBranches(octo, { owner: "me", repo: "Box" })).toEqual({
      defaultBranch: "trunk",
      branches: [
        { name: "trunk", id: "trunk-sha" },
        { name: "Taller", id: "Taller-sha" },
        { name: "wider", id: "wider-sha" },
      ],
    });
  });

  it("leaves out the snapshots that bug reports make", async () => {
    const octo = fakeOcto([
      branch("bug-report/20261201-101500"),
      branch("main"),
      branch("idea"),
    ]);
    const { branches } = await listBranches(octo, { owner: "me", repo: "Box" });
    expect(branches.map(({ name }) => name)).toEqual(["main", "idea"]);
  });

  it("doesn't ask for the default branch when it's known", async () => {
    const octo = fakeOcto([branch("main")]);
    await listBranches(octo, {
      owner: "me",
      repo: "Box",
      defaultBranch: "main",
    });
    expect(routes(octo)).toEqual(["GET /repos/{owner}/{repo}/branches"]);
  });

  it("reads on when a project has more than a page of them", async () => {
    const many = Array.from({ length: 130 }, (_, n) => branch(`b${n}`));
    const octo = fakeOcto([...many, branch("main")]);
    const { branches } = await listBranches(octo, { owner: "me", repo: "Box" });
    expect(branches).toHaveLength(131);
    expect(branches[0].name).toBe("main");
  });
});

describe("naming a branch", () => {
  it("makes dashes of the spaces in what was typed", () => {
    expect(toBranchName("  taller   legs ")).toBe("taller-legs");
  });

  it("accepts plain names", () => {
    for (const name of ["taller-legs", "v2", "ideas/round_top", "0.5mm"]) {
      expect(branchNameProblem(name, ["main"])).toBeNull();
    }
  });

  it("says what's wrong with one that can't be used", () => {
    expect(branchNameProblem("", [])).toMatch(/Give the branch a name/);
    expect(branchNameProblem("déjà", [])).toMatch(/Use only letters/);
    expect(branchNameProblem("what?", [])).toMatch(/Use only letters/);
    for (const name of ["-x", "x/", "a..b", "a//b", "x.lock", ".x", "HEAD"]) {
      expect(branchNameProblem(name, [])).toMatch(/doesn't allow/);
    }
    expect(branchNameProblem("bug-report/mine", [])).toMatch(/bug reports/);
    expect(branchNameProblem("Main", ["main", "idea"])).toMatch(
      /already has a branch/,
    );
    expect(branchNameProblem("x".repeat(101), [])).toMatch(/too long/);
  });
});

describe("starting a branch", () => {
  it("points a new branch at the commit it starts from", async () => {
    const octo = fakeOcto([branch("main")]);
    const made = await createBranch(octo, {
      owner: "me",
      repo: "Box",
      name: "idea",
      from: "abc123",
    });
    expect(made).toEqual({ name: "idea", id: "abc123" });
    expect(octo.request).toHaveBeenCalledWith(
      "POST /repos/{owner}/{repo}/git/refs",
      { owner: "me", repo: "Box", ref: "refs/heads/idea", sha: "abc123" },
    );
  });

  it("says so when GitHub won't make it", async () => {
    const octo = fakeOcto([branch("main"), branch("idea")]);
    await expect(
      createBranch(octo, { owner: "me", repo: "Box", name: "idea", from: "a" }),
    ).rejects.toThrow(/may be taken already/);
  });

  it("finds a branch's newest commit", async () => {
    const octo = fakeOcto([branch("main")]);
    expect(
      await branchTip(octo, { owner: "me", repo: "Box", branch: "idea" }),
    ).toBe("tip of heads/idea");
  });
});

describe("the branch a project is on", () => {
  it("is remembered for that project alone, until it's the default again", () => {
    expect(rememberedBranch("me", "Box")).toBeNull();
    rememberBranch("me", "Box", "idea");
    expect(rememberedBranch("me", "Box")).toBe("idea");
    expect(rememberedBranch("Me", "box")).toBe("idea"); // as GitHub names are
    expect(rememberedBranch("me", "Chair")).toBeNull();
    rememberBranch("me", "Box", null);
    expect(rememberedBranch("me", "Box")).toBeNull();
  });

  it("goes into the requests for the open project's files", () => {
    expect(openBranchRef()).toEqual({});
    expect(openBranchTarget()).toEqual({});
    const heard = vi.fn();
    const stop = onOpenBranchChange(heard);
    setOpenBranch("idea");
    expect(GlobalVariables.currentBranch).toBe("idea");
    expect(openBranchRef()).toEqual({ ref: "idea" });
    expect(openBranchTarget()).toEqual({ branch: "idea" });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    setOpenBranch(null);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(openBranchRef()).toEqual({});
  });

  it("goes into the address of a page about it", () => {
    expect(branchQuery(null)).toBe("");
    expect(branchQuery("ideas/round top")).toBe("?branch=ideas%2Fround+top");
    expect(branchQuery(null, { version: "abc" })).toBe("?version=abc");
  });
});
