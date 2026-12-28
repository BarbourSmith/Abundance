/**
 * The pull request view (PullMode.jsx): how it compares the base with the
 * head. The 3D view and mode buttons are left out; the atoms are real, with
 * stand-ins for the CAD worker and GitHub.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/pull-mode.test.jsx
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "../src/prototypes/attachmentpoint.js";
import GlobalVariables from "../src/js/globalvariables.js";
import PullMode from "../src/components/main-routes/PullMode.jsx";

const mocks = vi.hoisted(() => ({
  octokit: null,
  notify: vi.fn(),
  setActiveAtom: vi.fn(),
  // The same objects every time, as the real contexts give: the page loads
  // both projects again when the login changes
  scopes: [],
  rendering: {
    mesh: [],
    setOutdatedMesh: () => {},
    renderBarVisible: false,
    setWire: () => {},
  },
  fileImport: {},
}));

vi.mock("../src/contexts/index.js", () => ({
  useAuth: () => ({
    authorizedUserOcto: mocks.octokit,
    userScopes: mocks.scopes,
  }),
  useAppState: () => ({
    activeAtom: null,
    setActiveAtom: mocks.setActiveAtom,
    setNotification: mocks.notify,
  }),
  useRendering: () => mocks.rendering,
  useFileImport: () => mocks.fileImport,
}));
vi.mock("../src/components/render/ThreeContext.jsx", () => ({
  default: () => null,
}));
vi.mock("../src/components/secondary/ChangeMode.jsx", () => ({
  default: () => null,
}));

const BASE = { owner: "maker", repo: "chair", sha: "base-sha" };
const HEAD = { owner: "me", repo: "chair", sha: "head-sha" };

/**
 * A project that outputs a circle with every atom ID the same in both sides,
 * as in a fork. Without a diameter, nothing is connected to its output.
 */
const project = (diameter) => ({
  atomType: "Molecule",
  uniqueID: "id-1",
  name: "Chair",
  topLevel: true,
  unitsKey: "MM",
  allAtoms: [
    { atomType: "Output", uniqueID: "id-2", x: 0.9, y: 0.5 },
    {
      atomType: "Circle",
      uniqueID: "id-3",
      x: 0.5,
      y: 0.5,
      ioValues: [{ name: "diameter", ioValue: diameter ?? 1 }],
    },
  ],
  allConnectors: diameter
    ? [{ ap1ID: "id-3", ap2ID: "id-2", ap2Name: "number or geometry" }]
    : [],
});

let realCad;
let realFetch;
let diameters; // of the circle in each side's project, by owner
let shown; // what was last sent to the 3D view
let calls; // the CAD calls made, in order: { event, top, diameter }
let held; // a promise the projects from GitHub wait for, or null

beforeEach(() => {
  realCad = GlobalVariables.cad;
  realFetch = globalThis.fetch;
  diameters = { maker: 10, me: 20 };
  shown = null;
  calls = [];
  held = null;
  GlobalVariables.resetView = () => {
    GlobalVariables.displayedAtom = null;
    shown = null;
  };
  GlobalVariables.writeToDisplay = (value, _context, isBackground) => {
    if (!isBackground) shown = value;
  };
  GlobalVariables.cad = {
    _pendingCalls: [],
    cancelAll: vi.fn(),
    circle: async (diameter) => {
      const top = GlobalVariables.topLevelMolecule;
      calls.push({ event: "start", top, diameter });
      await new Promise((resolve) => setTimeout(resolve, 20));
      calls.push({ event: "end", top, diameter });
      if (diameter < 0) throw new Error("a circle can't be that small");
      return {
        geometry: `circle-${diameter}`,
        geometryType: "replicad.Drawing",
        // A part with tags of its own, which the toggles mustn't depend on
        tags: ["Wood"],
        bom: [],
      };
    },
    stopComparing: vi.fn(async () => {}),
    compareShapes: vi.fn(async (base, head) => ({
      removed: base ? [{ ...base, geometry: "gone" }] : [],
      added: head ? [{ ...head, geometry: "new" }] : [],
      unchanged: base && head ? [{ ...head, geometry: "kept" }] : [],
      uncut: 0,
    })),
  };
  mocks.octokit = {
    request: vi.fn(async (route, params) => {
      if (route.includes("/git/ref/")) {
        const { sha } = params.owner === BASE.owner ? BASE : HEAD;
        return { data: { object: { sha } } };
      }
      if (route.includes("/compare/")) {
        // The head is ahead of the base: nothing to merge onto it
        return { data: { merge_base_commit: { sha: BASE.sha } } };
      }
      throw new Error(`Unexpected request ${route}`);
    }),
  };
  globalThis.fetch = vi.fn(async (url) => {
    const owner = new URL(url).pathname.split("/")[1];
    const json = project(diameters[owner]);
    if (held) await held;
    return { ok: true, json: async () => json };
  });
});

afterEach(() => {
  cleanup();
  GlobalVariables.cad = realCad;
  globalThis.fetch = realFetch;
  GlobalVariables.topLevelMolecule = null;
  GlobalVariables.currentMolecule = null;
  vi.clearAllMocks();
});

function openPullRequest(query = "", base = BASE) {
  const address = `/pull/${base.owner}/${base.repo}/${HEAD.owner}/${HEAD.repo}${query}`;
  render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route
          path="/pull/:baseOwner/:baseRepo/:headOwner/:headRepo"
          element={<PullMode setProcessing={() => {}} />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

/** What the menu says is going on. */
const status = () =>
  document.querySelector(".scp-row--note")?.textContent ?? "";
const settled = () =>
  waitFor(
    () => expect(status()).not.toMatch(/^(Loading|Computing|Comparing)/),
    { timeout: 5000 },
  );
const compared = () =>
  waitFor(() => expect(shown).not.toBeNull(), { timeout: 5000 });
/** The menu's checkbox for a part of the comparison. */
const toggle = (name) =>
  [...document.querySelectorAll(".scp-row")]
    .find((row) => row.querySelector(".scp-label")?.textContent === `${name}:`)
    ?.querySelector("input[type=checkbox]");
const leaves = () =>
  shown.geometry.map(({ geometry, color, tags }) => ({
    geometry,
    color,
    tags,
  }));

const GREEN = "#a1f908";
const RED = "#D9544D"; // see-through, as a keep out
const GREY = "#BABABA";

describe("the pull request view", () => {
  it("compares each side's output part by part", async () => {
    openPullRequest();
    await compared();
    const { compareShapes } = GlobalVariables.cad;
    expect(compareShapes).toHaveBeenCalledTimes(1);
    const [base, head, context] = compareShapes.mock.lastCall;
    expect(base.geometry).toBe("circle-10");
    expect(head.geometry).toBe("circle-20");
    expect(context).toEqual({ project: "id-1" });
    expect(leaves()).toEqual([
      { geometry: "new", color: GREEN, tags: [] },
      { geometry: "gone", color: RED, tags: [] },
      { geometry: "kept", color: GREY, tags: [] },
    ]);
    // Nothing is active, so no atom draws over the comparison
    expect(mocks.setActiveAtom).not.toHaveBeenCalledWith(
      expect.objectContaining({ atomType: "Molecule" }),
    );
    await settled();
    expect(status()).toBe("");
  });

  it("computes one side at a time, so atoms with the same IDs can't get in each other's way", async () => {
    openPullRequest();
    await compared();
    const [base, head] = [10, 20].map((diameter) =>
      calls.filter((call) => call.diameter === diameter),
    );
    expect(base.length).toBeGreaterThan(0);
    expect(head.length).toBeGreaterThan(0);
    // Every call for the base ended before the first one for the head began
    expect(calls.indexOf(head[0])).toBeGreaterThan(calls.indexOf(base.at(-1)));
    expect(base.at(-1).event).toBe("end");
    expect(head[0].top).not.toBe(base[0].top);
  });

  it("shows and hides each part with its toggle, whatever tags the parts have", async () => {
    openPullRequest();
    await compared();
    await waitFor(() => expect(toggle("Adding")).toBeTruthy());
    expect(
      ["Adding", "Removing", "Unchanged"].map((name) => toggle(name).checked),
    ).toEqual([true, true, true]);

    await act(async () => fireEvent.click(toggle("Adding")));
    expect(leaves().map(({ color }) => color)).toEqual([RED, GREY]);
    expect(toggle("Adding").checked).toBe(false);

    await act(async () => fireEvent.click(toggle("Unchanged")));
    expect(leaves().map(({ color }) => color)).toEqual([RED]);

    await act(async () => fireEvent.click(toggle("Adding")));
    expect(leaves().map(({ color }) => color)).toEqual([GREEN, RED]);
  });

  it("says which side has nothing connected to its output, and shows the other", async () => {
    diameters.maker = null;
    openPullRequest();
    await compared();
    await settled();
    expect(status()).toBe(
      "maker/chair has nothing connected to its output, so it has no shape.",
    );
    const [base, head] = GlobalVariables.cad.compareShapes.mock.lastCall;
    expect(base).toBeNull();
    expect(head.geometry).toBe("circle-20");
    expect(leaves().map(({ color }) => color)).toEqual([GREEN]);
  });

  it("says which side couldn't be computed and why", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    diameters.me = -1;
    openPullRequest();
    await waitFor(() => expect(status()).toMatch(/couldn't be computed/), {
      timeout: 5000,
    });
    expect(status()).toMatch(
      /^me\/chair couldn't be computed\. Circle: .*can't be that small/,
    );
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.stringMatching(/^Couldn't compare the pull request: me\/chair/),
      "error",
    );
    expect(GlobalVariables.cad.compareShapes).not.toHaveBeenCalled();
    expect(shown).toBeNull();
  });

  it("says when nothing changed", async () => {
    diameters.me = 10;
    GlobalVariables.cad.compareShapes.mockImplementation(async (base) => ({
      removed: [],
      added: [],
      unchanged: [base],
      uncut: 0,
    }));
    openPullRequest();
    await compared();
    await settled();
    expect(status()).toBe("The shape is the same in both versions.");
  });

  it("stops comparing when the page is left", async () => {
    const { cad } = GlobalVariables;
    cad.compareShapes.mockImplementationOnce(() => new Promise(() => {}));
    openPullRequest();
    await waitFor(() => expect(cad.compareShapes).toHaveBeenCalledTimes(1), {
      timeout: 5000,
    });
    await waitFor(() => expect(status()).toBe("Comparing the two versions…"));
    expect(cad.stopComparing).not.toHaveBeenCalled();
    cleanup();
    expect(cad.stopComparing).toHaveBeenCalledTimes(1);
    expect(GlobalVariables.topLevelMolecule).toBeNull();
  });

  it("lets the base's owner merge once the preview is tied to a commit", async () => {
    let release;
    held = new Promise((resolve) => (release = resolve));
    openPullRequest("?owner=maker&pull_number=3");
    const merge = () => screen.getByRole("button", { name: "Merge Changes" });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(merge().disabled).toBe(true);
    expect(status()).toBe("Loading both projects…");
    await act(async () => release());
    await waitFor(() => expect(merge().disabled).toBe(false), {
      timeout: 5000,
    });
  });

  describe("between two branches of one project", () => {
    let refsAsked;
    beforeEach(() => {
      refsAsked = [];
      const diameterAt = { "main-sha": 10, "idea-sha": 20 };
      mocks.octokit.request.mockImplementation(async (route, params) => {
        if (route.includes("/git/ref/")) {
          refsAsked.push(`${params.owner}/${params.repo} ${params.ref}`);
          const sha = `${params.ref.replace("heads/", "")}-sha`;
          if (!(sha in diameterAt)) {
            throw Object.assign(new Error("Not Found"), { status: 404 });
          }
          return { data: { object: { sha } } };
        }
        if (route.includes("/compare/")) {
          expect(params.basehead).toBe("main-sha...me:idea-sha");
          return { data: { merge_base_commit: { sha: "main-sha" } } };
        }
        if (route.endsWith("/pulls/{pull_number}")) {
          return { data: { base: { ref: "main" }, head: { ref: "idea" } } };
        }
        throw new Error(`Unexpected request ${route}`);
      });
      globalThis.fetch = vi.fn(async (url) => {
        const sha = new URL(url).pathname.split("/")[3];
        const json = project(diameterAt[sha]);
        return { ok: true, json: async () => json };
      });
    });

    it("compares the branches the address names, by name", async () => {
      openPullRequest("?base=main&head=idea", HEAD);
      await compared();
      expect(refsAsked.sort()).toEqual([
        "me/chair heads/idea",
        "me/chair heads/main",
      ]);
      const [base, head] = GlobalVariables.cad.compareShapes.mock.lastCall;
      expect(base.geometry).toBe("circle-10");
      expect(head.geometry).toBe("circle-20");
      expect(screen.getByDisplayValue("idea")).toBeTruthy();
      expect(screen.getByDisplayValue("main")).toBeTruthy();
      expect(screen.queryByDisplayValue("me/chair")).toBeNull();
    });

    it("finds the branches of a pull request it's given only the number of", async () => {
      openPullRequest("?owner=me&pull_number=3", HEAD);
      await compared();
      expect(refsAsked.sort()).toEqual([
        "me/chair heads/idea",
        "me/chair heads/main",
      ]);
      await waitFor(() =>
        expect(screen.getByDisplayValue("idea")).toBeTruthy(),
      );
      expect(
        screen.getByRole("button", { name: "Merge Changes" }).disabled,
      ).toBe(false);
    });

    it("says which branch has no shape", async () => {
      globalThis.fetch = vi.fn(async (url) => {
        const sha = new URL(url).pathname.split("/")[3];
        const json = project(sha === "idea-sha" ? undefined : 10);
        return { ok: true, json: async () => json };
      });
      openPullRequest("?base=main&head=idea", HEAD);
      await compared();
      await settled();
      expect(status()).toBe(
        "The idea branch has nothing connected to its output, so it has no shape.",
      );
    });

    it("doesn't fall back on other branches when one of them is gone", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      openPullRequest("?base=main&head=deleted", HEAD);
      await waitFor(() => expect(status()).toBe("Not Found"), {
        timeout: 5000,
      });
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(
        screen.getByRole("button", { name: "Open Pull Request" }),
      ).toBeTruthy();
    });
  });
});
