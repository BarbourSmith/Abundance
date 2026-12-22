/**
 * Tags and parts hidden in run mode (src/js/hiddenTags.js).
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/hidden-tags.test.js
 */
import { expect, it } from "vitest";
import { hiddenTagsOf, hideTag, shownTagsOf } from "../src/js/hiddenTags.js";

it("keeps a tag hidden while the project's tags come and go", () => {
  const top = { projectAvailableTags: ["wood", "part:Leg"] };
  hideTag(top, "wood", true);
  expect([...shownTagsOf(top)]).toEqual(["part:Leg"]);
  top.projectAvailableTags = [];
  expect([...shownTagsOf(top)]).toEqual([]);
  top.projectAvailableTags = ["wood", "part:Leg", "steel"];
  expect([...shownTagsOf(top)]).toEqual(["part:Leg", "steel"]);
  hideTag(top, "wood", false);
  expect(shownTagsOf(top).size).toBe(3);
});

it("shows everything when a project is opened again", () => {
  const top = { projectAvailableTags: ["wood"] };
  hideTag(top, "wood", true);
  expect(hiddenTagsOf({ projectAvailableTags: ["wood"] }).size).toBe(0);
  expect(shownTagsOf(null).size).toBe(0);
});
