/**
 * The check that keeps a Cut Layout from handing back parts on top of each
 * other, whatever made the placements.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/cutlayout-check.test.ts
 */
import { describe, expect, it } from "vitest";

import {
  checkLayout,
  describeProblems,
  separateConflicts,
  type OutlinePoint,
  type PartPlacement,
} from "../src/worker/cutLayoutCheck";
import recorded from "./fixtures/cutlayout-overlapping-layout.json";

const sheet = { width: 1000, height: 500 };

/** A w x h rectangle centred on the origin, as outlines are. */
function box(w: number, h: number): OutlinePoint[] {
  return [
    { x: -w / 2, y: -h / 2 },
    { x: w / 2, y: -h / 2 },
    { x: w / 2, y: h / 2 },
    { x: -w / 2, y: h / 2 },
  ];
}

function at(id: number, x: number, y: number, rotate = 0): PartPlacement {
  return { id, rotate, translate: { x, y } };
}

describe("checking a cut layout", () => {
  it("passes parts that sit apart, and parts that only touch", () => {
    const outlines = [box(100, 100), box(100, 100), box(100, 100)];
    const apart = [[at(0, 100, 100), at(1, 300, 100)], [at(2, 100, 100)]];
    expect(checkLayout(outlines, apart, sheet)).toEqual({
      conflicts: [],
      inside: [],
      offSheet: [],
      unplaced: [],
    });
    // Edge to edge, and corner to corner.
    const touching = [[at(0, 100, 100), at(1, 200, 100), at(2, 300, 200)]];
    expect(checkLayout(outlines, touching, sheet).conflicts).toEqual([]);
  });

  it("finds parts that cross each other", () => {
    const outlines = [box(100, 100), box(100, 100)];
    const problems = checkLayout(
      outlines,
      [[at(0, 100, 100), at(1, 150, 150)]],
      sheet,
    );
    expect(problems.conflicts).toEqual([{ sheet: 0, a: 0, b: 1 }]);
  });

  it("tells a part lying within another's outline from one overlapping it", () => {
    // Outlines have no holes in them, so the small part may be sitting in a
    // hole of the big one: reported, but not as an overlap.
    const outlines = [box(300, 300), box(50, 50), box(300, 300)];
    const within = checkLayout(
      outlines,
      [[at(0, 200, 200), at(1, 200, 200)]],
      sheet,
    );
    expect(within.conflicts).toEqual([]);
    expect(within.inside).toEqual([{ sheet: 0, inner: 1, outer: 0 }]);
    // Listed first or second, and touching the big part's edge from inside.
    expect(
      checkLayout(outlines, [[at(1, 75, 200), at(0, 200, 200)]], sheet).inside,
    ).toEqual([{ sheet: 0, inner: 1, outer: 0 }]);

    // Two parts exactly on top of each other, as Reset Layout leaves them,
    // overlap: neither is in a hole of the other.
    const stacked = checkLayout(
      outlines,
      [[at(0, 200, 200), at(2, 200, 200)]],
      sheet,
    );
    expect(stacked.conflicts).toEqual([{ sheet: 0, a: 0, b: 2 }]);
    expect(stacked.inside).toEqual([]);
  });

  it("finds parts that overlap along shared edges without crossing", () => {
    // Same height and same Y: no edge of one crosses an edge of the other.
    const outlines = [box(100, 100), box(100, 100)];
    expect(
      checkLayout(outlines, [[at(0, 100, 100), at(1, 150, 100)]], sheet)
        .conflicts,
    ).toEqual([{ sheet: 0, a: 0, b: 1 }]);
  });

  it("turns a part by its placement before checking it", () => {
    // 400 x 20 strips: side by side they clear each other, but with one
    // turned a quarter turn it runs across the other.
    const outlines = [box(400, 20), box(400, 20)];
    expect(
      checkLayout(outlines, [[at(0, 300, 100), at(1, 300, 200)]], sheet)
        .conflicts,
    ).toEqual([]);
    expect(
      checkLayout(outlines, [[at(0, 300, 250), at(1, 300, 250, 90)]], sheet)
        .conflicts,
    ).toEqual([{ sheet: 0, a: 0, b: 1 }]);
  });

  it("lets a part sit in another's notch", () => {
    // A C shape, open to the right, with a block in its mouth.
    const c: OutlinePoint[] = [
      { x: -100, y: -100 },
      { x: 100, y: -100 },
      { x: 100, y: -50 },
      { x: -50, y: -50 },
      { x: -50, y: 50 },
      { x: 100, y: 50 },
      { x: 100, y: 100 },
      { x: -100, y: 100 },
    ];
    const outlines = [c, box(80, 60)];
    expect(
      checkLayout(outlines, [[at(0, 200, 200), at(1, 250, 200)]], sheet)
        .conflicts,
    ).toEqual([]);
    // Pushed up into the C's upper arm.
    expect(
      checkLayout(outlines, [[at(0, 200, 200), at(1, 250, 240)]], sheet)
        .conflicts,
    ).toEqual([{ sheet: 0, a: 0, b: 1 }]);
  });

  it("counts parts closer than the gap asked for", () => {
    const outlines = [box(100, 100), box(100, 100)];
    const placements = [[at(0, 100, 100), at(1, 203, 100)]];
    expect(checkLayout(outlines, placements, sheet, 2).conflicts).toEqual([]);
    expect(checkLayout(outlines, placements, sheet, 4).conflicts).toEqual([
      { sheet: 0, a: 0, b: 1 },
    ]);
    // Parts on different sheets are never compared.
    expect(
      checkLayout(outlines, [[at(0, 100, 100)], [at(1, 100, 100)]], sheet, 4)
        .conflicts,
    ).toEqual([]);
  });

  it("finds parts that reach off their sheet and parts with no place", () => {
    const outlines = [box(100, 100), box(100, 100), box(100, 100)];
    const problems = checkLayout(
      outlines,
      [[at(0, 100, 100)], [at(1, 980, 100)]],
      sheet,
    );
    expect(problems.offSheet).toEqual([{ sheet: 1, id: 1 }]);
    expect(problems.unplaced).toEqual([2]);
    // A part right at the sheet's edge is on it.
    expect(
      checkLayout([box(100, 100)], [[at(0, 950, 450)]], sheet).offSheet,
    ).toEqual([]);
  });

  it("says what is wrong in words, counting sheets from 1", () => {
    const outlines = [box(100, 100), box(100, 100), box(100, 100)];
    expect(
      describeProblems(
        checkLayout(
          outlines,
          [[at(0, 100, 100)], [at(1, 100, 100)], [at(2, 100, 100)]],
          sheet,
        ),
      ),
    ).toBeUndefined();
    expect(
      describeProblems(
        checkLayout(
          outlines,
          [[at(0, 100, 100)], [at(1, 150, 150), at(2, 100, 100)]],
          sheet,
        ),
      ),
    ).toMatch(/^2 parts overlap on sheet 2: move them apart/);
    expect(
      describeProblems(
        checkLayout(outlines, [[at(0, 100, 100), at(1, 990, 100)]], sheet),
      ),
    ).toMatch(
      /1 part reaches past the edge of sheet 1: move it back on or use a bigger sheet\. 1 part has no place on a sheet: press Compute Layout\.$/,
    );
    expect(
      describeProblems(
        checkLayout(
          [box(300, 300), box(50, 50)],
          [[at(0, 200, 200), at(1, 200, 200)]],
          sheet,
        ),
      ),
    ).toBe(
      "1 part lies within another part's outline on sheet 1: that is fine in a hole, otherwise move it.",
    );
  });
});

describe("separating overlapping parts", () => {
  it("leaves a layout without overlaps as it is", () => {
    const outlines = [box(100, 100), box(100, 100)];
    const placements = [[at(0, 100, 100), at(1, 300, 100)]];
    const result = separateConflicts(outlines, placements, sheet);
    expect(result.moved).toEqual([]);
    expect(result.placements).toBe(placements);
  });

  it("moves the part that is in the way onto a further sheet, where it was", () => {
    // Part 2 lies across parts 0 and 1.
    const outlines = [box(100, 100), box(100, 100), box(300, 50)];
    const placements = [[at(0, 100, 100), at(1, 300, 100), at(2, 200, 100)]];
    const result = separateConflicts(outlines, placements, sheet);
    expect(result.moved).toEqual([2]);
    expect(result.placements).toEqual([
      [at(0, 100, 100), at(1, 300, 100)],
      [at(2, 200, 100)],
    ]);
    expect(checkLayout(outlines, result.placements, sheet).conflicts).toEqual(
      [],
    );
  });

  it("moves the later of two parts that are in each other's way", () => {
    const outlines = [box(100, 100), box(100, 100)];
    const result = separateConflicts(
      outlines,
      [[at(1, 100, 100), at(0, 150, 150)]],
      sheet,
    );
    expect(result.moved).toEqual([0]);
    expect(result.placements).toEqual([[at(1, 100, 100)], [at(0, 150, 150)]]);
  });

  it("puts moved parts that clear each other on one added sheet", () => {
    // Two separate pile-ups, on two sheets.
    const outlines = [
      box(100, 100),
      box(100, 100),
      box(100, 100),
      box(100, 100),
    ];
    const result = separateConflicts(
      outlines,
      [
        [at(0, 100, 100), at(1, 120, 120)],
        [at(2, 600, 100), at(3, 620, 120)],
      ],
      sheet,
    );
    expect(result.moved).toEqual([1, 3]);
    expect(result.placements).toEqual([
      [at(0, 100, 100)],
      [at(2, 600, 100)],
      [at(1, 120, 120), at(3, 620, 120)],
    ]);
  });

  it("moves a part lying within another's outline", () => {
    // Nesting never puts a part in a hole, so from the engine this is a part
    // on top of another.
    const outlines = [box(300, 300), box(50, 50)];
    const result = separateConflicts(
      outlines,
      [[at(0, 200, 200), at(1, 200, 200)]],
      sheet,
    );
    expect(result.moved).toEqual([1]);
    expect(result.placements).toEqual([[at(0, 200, 200)], [at(1, 200, 200)]]);
  });

  it("gives parts stacked on one spot a sheet each", () => {
    const outlines = [box(100, 100), box(100, 100), box(100, 100)];
    const result = separateConflicts(
      outlines,
      [[at(0, 100, 100), at(1, 100, 100), at(2, 100, 100)]],
      sheet,
    );
    expect(result.placements).toHaveLength(3);
    expect(result.moved).toHaveLength(2);
    expect(checkLayout(outlines, result.placements, sheet).conflicts).toEqual(
      [],
    );
  });

  it("fixes the layout the nesting engine returned for the cart's parts", () => {
    // The engine's own best result: 12 of 12 parts placed on 2 sheets, with
    // one arm layer lying across four others.
    const outlines = recorded.outlines.map((points) =>
      points.map(([x, y]) => ({ x, y })),
    );
    const placements = recorded.placements as PartPlacement[][];
    // What Cut Layout asks of the engine: 9 between parts for a padding of 8.
    const minGap = Math.ceil(recorded.partPadding + 0.4) / 2;

    const before = checkLayout(outlines, placements, recorded.sheet, minGap);
    expect(before.unplaced).toEqual([]);
    expect(before.offSheet).toEqual([]);
    expect(before.conflicts.map(({ a, b }) => [a, b].sort())).toEqual([
      [1, 3],
      [2, 3],
      [3, 4],
      [0, 3],
    ]);

    const result = separateConflicts(
      outlines,
      placements,
      recorded.sheet,
      minGap,
    );
    expect(result.moved).toEqual([3]);
    expect(result.placements.map((parts) => parts.length)).toEqual([6, 5, 1]);
    expect(
      checkLayout(outlines, result.placements, recorded.sheet, minGap),
    ).toEqual({ conflicts: [], inside: [], offSheet: [], unplaced: [] });
  });
});
