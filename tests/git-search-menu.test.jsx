/**
 * The GitHub molecule search menu downloads the list of public projects when
 * it is first opened and searches it as you type, falling back to the search
 * service while the list is on its way or when it can't be had whole.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/git-search-menu.test.jsx
 */
import React, { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { userEvent } from "@vitest/browser/context";
import { QueryClient, QueryClientProvider } from "react-query";
import records from "./fixtures/molecule-catalog.json";

vi.mock("../src/contexts/AuthContext.jsx", () => ({
  useAuth: () => ({ authorizedUserOcto: null, userScopes: [] }),
}));

import GlobalVariables from "../src/js/globalvariables.js";
import GitSearchMenu from "../src/components/secondary/GitSearchMenu.jsx";

/** What the search service would answer for one request. */
function serviceAnswer(url, { listed = records, lastKey = "" } = {}) {
  const query = new URL(url).searchParams.get("query");
  const repos =
    query === " "
      ? listed
      : records.filter((r) =>
          `${r.repoName} ${r.owner} ${r.description} ${r.topics.join(" ")}`
            .toLowerCase()
            .includes(query),
        );
  return { ok: true, json: async () => ({ repos, lastKey }) };
}

/** The words each request asked the service for; " " asks for every project. */
const asked = () =>
  window.fetch.mock.calls.map(([url]) => new URL(url).searchParams.get("query"));

function Menu({ collapsed = false }) {
  const gitRef = useRef();
  return (
    <GitSearchMenu
      activeAtom={null}
      id="atom-git-search-panel"
      contentCollapsed={collapsed}
      setContentCollapsed={() => {}}
      setParamsMenuExpanded={() => {}}
      position={{ top: 300, left: 10 }}
      collapsedOffset={[45, -135]}
      gitRef={gitRef}
      setUserNotification={() => {}}
      closeMenu={() => {}}
    />
  );
}

function renderMenu(props) {
  const client = new QueryClient();
  const menu = (menuProps) => (
    <QueryClientProvider client={client}>
      <Menu {...menuProps} />
    </QueryClientProvider>
  );
  const view = render(menu(props));
  /** Closes the menu and opens it again. */
  const reopen = () => {
    view.rerender(menu({ collapsed: true }));
    view.rerender(menu({ collapsed: false }));
  };
  const names = () =>
    [...view.container.querySelectorAll(".git-search-name")].map(
      (el) => el.textContent,
    );
  const notes = () =>
    [...view.container.querySelectorAll(".git-search-note")].map(
      (el) => el.textContent,
    );
  const type = async (text) => {
    const input = view.container.querySelector('input[type="text"]');
    await userEvent.click(input);
    await userEvent.type(input, text);
    return input;
  };
  /** Puts the whole text in at once, as a paste would. */
  const fill = (text) =>
    userEvent.fill(view.container.querySelector('input[type="text"]'), text);
  return { ...view, names, notes, type, fill, reopen };
}

describe("GitHub molecule search menu", () => {
  beforeEach(() => {
    window.fetch = vi.fn(async (url) => serviceAnswer(url));
    GlobalVariables.currentUser = "tester";
    GlobalVariables.currentMolecule = {
      loadGithubMoleculeByName: vi.fn(async () => {}),
      placeAtom: vi.fn(),
    };
  });

  afterEach(cleanup);

  it("downloads nothing until it is opened", async () => {
    renderMenu({ collapsed: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(window.fetch).not.toHaveBeenCalled();
  });

  it("offers the most-used molecules before anything is typed", async () => {
    const { names, container } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));
    expect(names().slice(0, 2).sort()).toEqual([
      "Rounded_Rectangle",
      "selected.EdgesByShape",
    ]);
    expect(container.textContent).toContain("Most used");
    expect(asked()).toEqual([" "]);
  });

  it("searches as you type, each word on its own", async () => {
    const { names, type, container } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));

    const input = await type("linear pattern");
    // No Enter, and no request per keystroke: the list is searched here.
    await waitFor(() => expect(names()[0]).toBe("Linear-Pattern"));
    expect(input.value).toBe("linear pattern");
    expect(document.activeElement).toBe(input);
    expect(asked()).toEqual([" "]);

    const row = container.querySelector(".git-search-row");
    expect(row.querySelector(".git-search-owner").textContent).toBe("alzatin");
    expect(
      [...row.querySelectorAll(".git-search-hit")].map((el) => el.textContent),
    ).toEqual(["Linear", "Pattern"]);
  });

  it("shows what each result is under its name", async () => {
    const { names, type, container } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));
    await type("rounded rectangle");
    await waitFor(() => expect(names()[0]).toBe("Rounded_Rectangle"));
    expect(container.querySelector(".git-search-summary").textContent).toBe(
      "Creates a 2D rectangle with rounded corners",
    );
  });

  it("lists matching built-in atoms first", async () => {
    const { names, fill, container } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));
    await fill("mirror");
    await waitFor(() => expect(names()[0]).toBe("Mirror"));
    // No built-in atom is called Mirror, so the projects stand alone...
    expect(container.querySelector(".local-atom")).toBeNull();

    await fill("rotate");
    // ...but Rotate is one, and it comes before the projects.
    await waitFor(() =>
      expect(container.querySelector("li .local-atom")).not.toBeNull(),
    );
    expect(container.querySelector("li").textContent).toContain("Rotate");
    expect(names()).toContain("RotatePattern");
  });

  it("leaves out near misses when the query names a built-in atom", async () => {
    const { names, notes, type, container } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));
    // No project has both words, and some have one of them.
    await type("shrink wrap");
    await waitFor(() =>
      expect(container.querySelector(".local-atom").textContent).toContain(
        "ShrinkWrap",
      ),
    );
    expect(names()).toEqual([]);
    expect(notes()).toEqual([]);
  });

  it("says so when nothing matches", async () => {
    const { names, notes, type } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));
    await type("zzqqxxyy");
    await waitFor(() => expect(notes()).toEqual(["No projects found"]));
  });

  it("offers the closest matches when no project has every word", async () => {
    const { names, notes, type } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));
    await type("countersunk m3 bolt");
    await waitFor(() => expect(names()[0]).toBe("M3-Bolt"));
    expect(notes()[0]).toMatch(/Closest/);
  });

  it("places a copy of the project's record, with nothing added to it", async () => {
    const { names, type, container } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));
    await type("m3 bolt");
    await waitFor(() => expect(names()[0]).toBe("M3-Bolt"));

    await userEvent.click(container.querySelector(".git-search-row"));
    const load = GlobalVariables.currentMolecule.loadGithubMoleculeByName;
    expect(load).toHaveBeenCalledTimes(1);
    const original = records.find(
      (r) => r.owner === "BarbourSmith" && r.repoName === "M3-Bolt",
    );
    // The molecule keeps and saves this object, so it must be the record as
    // the service gave it, and not the list's own copy.
    expect(load.mock.calls[0][0]).toEqual(original);
    expect(load.mock.calls[0][0]).not.toBe(original);
    await waitFor(() =>
      expect(container.querySelector('input[type="text"]').value).toBe(""),
    );
  });

  describe("arrow keys in the search box", () => {
    /** The name on the row the keys have highlighted, if any. */
    const highlighted = (container) =>
      container.querySelector('li[data-active="true"] .git-search-name')
        ?.textContent;

    it("move a highlight through the results and Enter places it", async () => {
      const { names, fill, container } = renderMenu();
      await waitFor(() => expect(names().length).toBe(12));
      await fill("m3 bolt");
      await waitFor(() => expect(names()[0]).toBe("M3-Bolt"));
      const input = container.querySelector('input[type="text"]');
      const load = GlobalVariables.currentMolecule.loadGithubMoleculeByName;
      await userEvent.click(input);

      // Nothing is highlighted to begin with, so Enter places nothing.
      expect(highlighted(container)).toBeUndefined();
      await userEvent.keyboard("{Enter}");
      expect(load).not.toHaveBeenCalled();

      await userEvent.keyboard("{ArrowDown}");
      await waitFor(() => expect(highlighted(container)).toBe("M3-Bolt"));
      await userEvent.keyboard("{ArrowDown}");
      await waitFor(() => expect(highlighted(container)).toBe(names()[1]));
      await userEvent.keyboard("{ArrowUp}");
      await waitFor(() => expect(highlighted(container)).toBe("M3-Bolt"));

      // The box keeps the focus and its text, and the highlighted row shows
      // its details as a row under the pointer does.
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe("m3 bolt");
      expect(
        container.querySelector(".GitProjectInfoPanel").textContent,
      ).toContain("M3-Bolt");

      await userEvent.keyboard("{Enter}");
      expect(load).toHaveBeenCalledTimes(1);
      expect(load.mock.calls[0][0].repoName).toBe("M3-Bolt");
    });

    it("go back to nothing highlighted above the first result", async () => {
      const { names, fill, container } = renderMenu();
      await waitFor(() => expect(names().length).toBe(12));
      await fill("m3 bolt");
      await waitFor(() => expect(names()[0]).toBe("M3-Bolt"));
      await userEvent.click(container.querySelector('input[type="text"]'));

      await userEvent.keyboard("{ArrowDown}");
      await waitFor(() => expect(highlighted(container)).toBe("M3-Bolt"));
      await userEvent.keyboard("{ArrowUp}");
      await waitFor(() => expect(highlighted(container)).toBeUndefined());
      expect(container.querySelector(".GitProjectInfoPanel")).toBeNull();
    });

    it("stop at the last result", async () => {
      const { names, fill, container } = renderMenu();
      await waitFor(() => expect(names().length).toBe(12));
      await fill("#6 wood screw");
      await waitFor(() =>
        expect(names()).toEqual(["-6-Wood-Screw", "-6-Wood-Screw-inches"]),
      );
      await userEvent.click(container.querySelector('input[type="text"]'));
      await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
      await waitFor(() =>
        expect(highlighted(container)).toBe("-6-Wood-Screw-inches"),
      );
    });

    it("skip the lines that aren't results", async () => {
      const { names, notes, fill, container } = renderMenu();
      await waitFor(() => expect(names().length).toBe(12));
      // The list starts with a note that these are only the closest matches.
      await fill("countersunk m3 bolt");
      await waitFor(() => expect(notes()[0]).toMatch(/Closest/));
      await userEvent.click(container.querySelector('input[type="text"]'));

      await userEvent.keyboard("{ArrowDown}");
      await waitFor(() => expect(highlighted(container)).toBe("M3-Bolt"));
      await userEvent.keyboard("{ArrowUp}");
      await waitFor(() => expect(highlighted(container)).toBeUndefined());
    });

    it("lose the highlight when the results change", async () => {
      const { names, fill, type, container } = renderMenu();
      await waitFor(() => expect(names().length).toBe(12));
      await fill("bolt");
      await waitFor(() => expect(names()[0]).toBe("M3-Bolt"));
      await userEvent.click(container.querySelector('input[type="text"]'));
      await userEvent.keyboard("{ArrowDown}{ArrowDown}");
      await waitFor(() => expect(highlighted(container)).toBe(names()[1]));

      await type(" hex");
      await waitFor(() => expect(names()[0]).toBe("14-20-Hex-Bolt"));
      expect(highlighted(container)).toBeUndefined();
      // So Enter doesn't place whatever now sits where the highlight was.
      await userEvent.keyboard("{Enter}");
      expect(
        GlobalVariables.currentMolecule.loadGithubMoleculeByName,
      ).not.toHaveBeenCalled();
    });

    it("hand over to the pointer when it moves onto a row", async () => {
      const { names, fill, container } = renderMenu();
      await waitFor(() => expect(names().length).toBe(12));
      await fill("m3 bolt");
      await waitFor(() => expect(names()[0]).toBe("M3-Bolt"));
      await userEvent.click(container.querySelector('input[type="text"]'));
      await userEvent.keyboard("{ArrowDown}");
      await waitFor(() => expect(highlighted(container)).toBe("M3-Bolt"));

      await userEvent.hover(container.querySelectorAll(".git-search-row")[1]);
      await waitFor(() => expect(highlighted(container)).toBeUndefined());
      expect(
        container.querySelector(".GitProjectInfoPanel").textContent,
      ).toContain(names()[1]);
    });

    it("work on the most-used list too", async () => {
      const { names, container } = renderMenu();
      await waitFor(() => expect(names().length).toBe(12));
      await userEvent.click(container.querySelector('input[type="text"]'));
      await userEvent.keyboard("{ArrowDown}");
      await waitFor(() => expect(highlighted(container)).toBe(names()[0]));
    });
  });

  it("asks the search service for the longest word until the list arrives", async () => {
    // Both answers wait until the test lets them through.
    let deliverList;
    let deliverWord;
    window.fetch = vi.fn(
      (url) =>
        new Promise((resolve) => {
          const deliver = () => resolve(serviceAnswer(url));
          if (new URL(url).searchParams.get("query") === " ") {
            deliverList = deliver;
          } else {
            deliverWord = deliver;
          }
        }),
    );
    const { names, notes, fill } = renderMenu();

    await fill("#6 wood screw");
    await waitFor(() => expect(asked()).toEqual([" ", "screw"]), {
      timeout: 3000,
    });
    expect(notes()).toEqual(["Searching GitHub molecules..."]);
    deliverWord();
    await waitFor(() => expect(names()[0]).toBe("-6-Wood-Screw"));

    // Once the list is in, the service is left alone.
    deliverList();
    await fill("#6 wood screw inches");
    await waitFor(() => expect(names()).toEqual(["-6-Wood-Screw-inches"]));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(asked()).toEqual([" ", "screw"]);
  });

  it("keeps asking the service when the list was cut short", async () => {
    const withoutBolts = records.filter((r) => !/bolt/i.test(r.repoName));
    window.fetch = vi.fn(async (url) =>
      serviceAnswer(url, { listed: withoutBolts, lastKey: { owner: "x" } }),
    );
    const { names, fill } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));

    await fill("m8 bolt");
    await waitFor(() => expect(names()[0]).toBe("M8-Bolt"), { timeout: 3000 });
    expect(asked()).toEqual([" ", "bolt"]);
  });

  it("fetches the list again when reopened a while later", async () => {
    const justMade = {
      owner: "tester",
      repoName: "Pegboard_Hook",
      description: "A hook made a minute ago in another tab",
      topics: [],
      ranking: 1,
      parentRepo: null,
    };
    let listed = records;
    window.fetch = vi.fn(async (url) => serviceAnswer(url, { listed }));
    const { names, fill, reopen } = renderMenu();
    await waitFor(() => expect(names().length).toBe(12));
    await fill("pegboard hook");
    await waitFor(() => expect(names()).toEqual([]));

    // Straight away, the list it has is recent enough.
    listed = [...records, justMade];
    reopen();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked()).toEqual([" "]);

    // A few minutes on, it isn't.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 3 * 60 * 1000);
    try {
      reopen();
      await waitFor(() => expect(names()).toEqual(["Pegboard_Hook"]));
      expect(asked()).toEqual([" ", " "]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports when the projects can't be loaded at all", async () => {
    window.fetch = vi.fn(async () => ({ ok: false, status: 500 }));
    const { notes, type } = renderMenu();
    await type("bolt");
    await waitFor(
      () => expect(notes()).toEqual(["Error loading GitHub results"]),
      { timeout: 8000 },
    );
  });
});
