/**
 * Hiding parts of the model by their tags and names (src/js/viewFilter.js).
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/geometry-filter-by-tags.test.js
 */
import { expect, it } from "vitest";
import "../src/js/globalvariables.js"; // first, as Molecule and it need each other
import Molecule from "../src/molecules/molecule.js";
import {
  filterGeometry,
  isOnlyTags,
  isTagShown,
  onlyTags,
  setViewFilter,
  SHOW_ALL,
  viewFilterOf,
  viewListOf,
  withHidden,
  withShown,
} from "../src/js/viewFilter.js";

const node = (geometry, tags = [], part, material) => ({
  geometry,
  tags: material ? [...tags, material] : tags,
  bom: part ? [{ BOMitemName: part, material }] : [],
});
const model = node([
  node("base", [], "Base", "plywood"),
  node([node("top", [], "Top", "plywood"), node("bulb", [], "Bulb")], ["head"]),
  node("jig", ["jig"]),
  node("plain"),
]);
const leaves = (shape) =>
  !shape
    ? []
    : Array.isArray(shape.geometry)
      ? shape.geometry.flatMap(leaves)
      : [shape.geometry];
const list = viewListOf(model);
const shown = (filter) => leaves(filterGeometry(model, filter));
const hide = (...tags) => withHidden(SHOW_ALL, tags);

it("lists parts and tags by name, without the materials", async () => {
  expect(list.parts).toEqual(["part:Base", "part:Bulb", "part:Top"]);
  expect(list.tags).toEqual(["head", "jig"]);
  expect(viewListOf(undefined).parts).toEqual([]);

  const molecule = Object.assign(Object.create(Molecule.prototype), {
    value: model,
  });
  await molecule.extractAndCacheTags();
  expect(molecule.projectAvailableTags).toContain("part:Bulb");
});

it("hides shapes with a hidden tag, and leaves the others", () => {
  expect(filterGeometry(model, SHOW_ALL)).toBe(model);
  expect(shown(hide("part:Base"))).toEqual(["top", "bulb", "jig", "plain"]);
  expect(shown(hide("head"))).toEqual(["base", "jig", "plain"]);
  expect(filterGeometry(model, onlyTags([]))).toBe(null);
});

it("shows one part or tag alone, without the untagged shapes", () => {
  expect(shown(onlyTags(["part:Top"]))).toEqual(["top"]);
  expect(shown(onlyTags(["head"]))).toEqual(["top", "bulb"]);
  // Then another next to it, and the first one no longer
  const two = withShown(onlyTags(["part:Top"]), ["jig"]);
  expect(shown(two)).toEqual(["top", "jig"]);
  expect(shown(withHidden(two, ["part:Top"]))).toEqual(["jig"]);
});

it("knows which part or tag is shown alone", () => {
  const isOnly = (filter, ...tags) => isOnlyTags(list, filter, tags);
  const top = onlyTags(["part:Top"]);
  expect(isOnly(top, "part:Top")).toBe(true);
  expect(isOnly(top, "part:Bulb")).toBe(false);
  expect(isOnly(SHOW_ALL, "part:Top")).toBe(false);
  // Not with another one next to it, until that is hidden again
  const two = withShown(top, ["jig"]);
  expect(isOnly(two, "part:Top")).toBe(false);
  expect(isOnly(two, "part:Top", "jig")).toBe(true);
  expect(isOnly(withHidden(two, ["jig"]), "part:Top")).toBe(true);
  expect(isOnly(withHidden(top, ["part:Top"]), "part:Top")).toBe(false);
  // Nor with some of it hidden, or when the others were hidden one by one
  expect(isOnly(withHidden(onlyTags(["head"]), ["part:Top"]), "head")).toBe(
    false,
  );
  const one = viewListOf(node([node("a", ["a"]), node("b", ["b"])]));
  expect(isOnlyTags(one, hide("b"), ["a"])).toBe(false);
});

it("shows all of a tag that was partly shown", () => {
  const filter = onlyTags(["part:Top"]);
  const off = withHidden(filter, ["head"]);
  expect(shown(off)).toEqual([]);
  expect(shown(withShown(off, ["head"]))).toEqual(["top", "bulb"]);
});

it("knows that a part is hidden by its tag", () => {
  const filter = hide("head");
  expect(isTagShown(list, filter, "part:Top")).toBe(false);
  expect(isTagShown(list, filter, "part:Base")).toBe(true);
  const top = withShown(filter, ["part:Top"]);
  expect(isTagShown(list, top, "part:Top")).toBe(false);
  expect(shown(withShown(filter, ["head"]))).toEqual(leaves(model));
});

it("tells the places of a reused shape apart", () => {
  const leg = node("leg", [], "Leg");
  const table = node([node([leg], ["left"]), node([leg], ["right"])]);
  expect(leaves(filterGeometry(table, hide("left")))).toEqual(["leg"]);
});

it("shows a model whose tags were deleted", () => {
  const untagged = node([node("plain")]);
  expect(filterGeometry(untagged, onlyTags(["jig"]))).toBe(untagged);
});

it("remembers what is hidden, until the project is opened again", () => {
  const top = {};
  setViewFilter(top, hide("jig"));
  expect([...viewFilterOf(top).hidden]).toEqual(["jig"]);
  expect(viewFilterOf({})).toBe(SHOW_ALL);
  expect(viewFilterOf(null)).toBe(SHOW_ALL);
});
