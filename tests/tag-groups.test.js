/**
 * The order and nesting of the tags Extract Tag lists.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/tag-groups.test.js
 */
import { describe, expect, it } from "vitest";
import { groupTags } from "../src/js/tagGroups.js";

const part = (...tags) => ({ geometry: "id", tags });
const group = (tags, ...geometry) => ({ geometry, tags });

/** The list as text: two spaces per level, "*" for shared tags. */
const outline = (geometry) =>
  groupTags(geometry).map(
    ({ tag, depth, shared }) => "  ".repeat(depth) + tag + (shared ? "*" : ""),
  );

const drivetrain = group(
  ["Drivetrain"],
  part("Wheel"),
  part("Axle"),
  part("Screws", "M3"),
);
const frame = group(
  ["Frame"],
  part("Leg 10"),
  part("Leg 2"),
  part("Screws", "M3"),
  part("Screws"),
);

describe("groupTags", () => {
  it("nests tags, sorts by name, and lists shared tags last", () => {
    const expected = [
      "Drivetrain",
      "  Axle",
      "  Wheel",
      "Frame",
      "  Leg 2",
      "  Leg 10",
      "Screws*",
      "  M3*",
    ];
    expect(outline(group([], frame, drivetrain))).toEqual(expected);
    expect(outline(group([], drivetrain, frame))).toEqual(expected);
  });

  it("keeps a tag used in several groups under a tag covering them all", () => {
    expect(outline(group(["Cart"], drivetrain, frame))).toEqual([
      "Cart",
      "  Drivetrain",
      "    Axle",
      "    Wheel",
      "  Frame",
      "    Leg 2",
      "    Leg 10",
      "  Screws",
      "    M3",
    ]);
  });

  it("doesn't move a group under a shared tag that covers it", () => {
    const geometry = group(
      [],
      group(["Box"], part("wood"), part("wood")),
      group(["Cart"], part("wood"), part()),
      group(["Desk"], part("wood"), part()),
    );
    expect(outline(geometry)).toEqual(["Box", "Cart", "Desk", "wood*"]);
  });

  it("lists tags on exactly the same parts side by side", () => {
    expect(outline(group([], part("wood", "leg"), part()))).toEqual([
      "leg",
      "wood",
    ]);
  });

  it("handles untagged parts and empty assemblies", () => {
    expect(outline({ geometry: "id" })).toEqual([]);
    expect(outline(group(["Empty"]))).toEqual(["Empty"]);
  });
});
