/**
 * Extract Tag's panel keeps a checkbox for each ticked tag, including one the
 * input no longer has, so it can always be unticked. Each click can be undone.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/extract-tag-panel.test.js
 */
import { describe, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import ExtractTag from "../src/molecules/extracttag.js";
import GlobalVariables from "../src/js/globalvariables.js";

const entries = (tags) => tags.map((tag) => ({ tag, depth: 0, shared: false }));

function makeAtom(tags, selectedTags) {
  const atom = new ExtractTag({ uniqueID: "x", selectedTags });
  atom.tagList = { source: "geom", tags: entries(tags) };
  atom.onUpstreamChange = () => {};
  return atom;
}

const tagLabels = (params) =>
  Object.entries(params)
    .filter(([key]) => key.startsWith("xtag_"))
    .map(([, param]) => [param.label, param.value]);

describe("Extract Tag panel", () => {
  it("shows a ticked tag the input no longer has, and unticks it", () => {
    const atom = makeAtom(["wood"], ["wood", "plan"]);
    let changed = 0;
    const params = atom.createInputParams(() => changed++);

    expect(tagLabels(params)).toEqual([
      ["wood", true],
      ["plan (missing)", true],
    ]);

    params.xtag_plan.onChange(false);
    expect(atom.selectedTags).toEqual(["wood"]);
    expect(atom.name).toBe("Extract wood");
    expect(changed).toBe(1);
    expect(tagLabels(atom.createInputParams(() => {}))).toEqual([
      ["wood", true],
    ]);
  });

  it("undoes each click, bringing back the selection and name it had", async () => {
    const atom = makeAtom(["wood"], ["wood", "plan"]);
    atom.name = "Shop parts";
    atom.parent = { nodesOnTheScreen: [atom] };
    GlobalVariables.undoCommandStack = [];
    const params = atom.createInputParams(() => {});

    params.xtag_plan.onChange(false);
    params.xuntagged.onChange(true);
    expect(atom.name).toBe("Extract wood, Untagged");
    expect(GlobalVariables.undoCommandStack).toHaveLength(2);

    await GlobalVariables.undoCommandStack.pop().undo();
    await GlobalVariables.undoCommandStack.pop().undo();
    expect(atom.selectedTags).toEqual(["wood", "plan"]);
    expect(atom.includeUntagged).toBe(false);
    expect(atom.name).toBe("Shop parts");
    expect(tagLabels(atom.createInputParams(() => {}))).toEqual([
      ["wood", true],
      ["plan (missing)", true],
    ]);
  });

  it("drops the missing label when the tag comes back", () => {
    const atom = makeAtom(["wood"], ["plan"]);
    atom.tagList = { source: "geom2", tags: entries(["wood", "plan"]) };
    expect(tagLabels(atom.createInputParams(() => {}))).toEqual([
      ["wood", false],
      ["plan", true],
    ]);
  });

  it("marks nothing missing before the input's tags are known", () => {
    const atom = makeAtom([], ["plan"]);
    atom.tagList = { source: undefined, tags: [] };
    expect(tagLabels(atom.createInputParams(() => {}))).toEqual([]);
  });

  it("indents nested tags and puts shared ones under a heading", () => {
    const atom = makeAtom([], ["gone"]);
    atom.tagList.tags = [
      { tag: "Drivetrain", depth: 0, shared: false },
      { tag: "Wheel", depth: 1, shared: false },
      { tag: "Screws", depth: 0, shared: true },
    ];
    const rows = Object.values(atom.createInputParams(() => {}));
    expect(rows.map((r) => [r.label ?? r.value, r.indent ?? 0])).toEqual([
      ["Drivetrain", 0],
      ["Wheel", 1],
      ["Used in several groups", 0],
      ["Screws", 1],
      ["gone (missing)", 0],
      ["Untagged", 0],
      ["Not Keep Out", 0],
    ]);
  });
});
