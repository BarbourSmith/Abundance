/**
 * Hiding parts of the model by their tags and names.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/geometry-filter-by-tags.test.js
 */
import { expect, it } from "vitest";
import "../src/js/globalvariables.js"; // first, as Molecule and it need each other
import Molecule from "../src/molecules/molecule.js";
import { filterGeometryByTags } from "../src/utils/geometryFilterByTags.js";

const node = (geometry, tags = [], part) => ({
  geometry,
  tags,
  bom: part ? [{ BOMitemName: part }] : [],
});
const model = node([
  node("base", ["plywood"], "Base"),
  node([node("top", ["plywood"], "Top"), node("bulb", [], "Bulb")], ["head"]),
  node("plain"),
]);
const leaves = (shape) =>
  !shape
    ? []
    : Array.isArray(shape.geometry)
      ? shape.geometry.flatMap(leaves)
      : [shape.geometry];

it("lists the tags, and the parts that have no material too", async () => {
  const molecule = Object.assign(Object.create(Molecule.prototype), {
    value: model,
  });
  await molecule.extractAndCacheTags();
  const all = molecule.projectAvailableTags;
  expect([...all].sort()).toEqual([
    "head",
    "part:Base",
    "part:Bulb",
    "part:Top",
    "plywood",
  ]);

  const without = (...hidden) =>
    leaves(
      filterGeometryByTags(
        model,
        new Set(all.filter((tag) => !hidden.includes(tag))),
      ),
    );
  expect(without()).toEqual(["base", "top", "bulb", "plain"]);
  // One of a part's tags is enough to hide it
  expect(without("part:Base")).toEqual(["top", "bulb", "plain"]);
  expect(without("plywood")).toEqual(["bulb", "plain"]);
  expect(without("part:Bulb")).toEqual(["base", "top", "plain"]);
  expect(without("head")).toEqual(["base", "plain"]);
  expect(without(...all)).toEqual(["plain"]);
});
