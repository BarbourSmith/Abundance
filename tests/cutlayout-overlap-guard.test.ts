/**
 * Cut Layout never returns parts on top of each other, even when the nesting
 * engine reports such a layout as its best result with every part placed (as
 * it did for the work cart's arm layers), and it says so when a layout from
 * anywhere else has parts overlapping or off their sheet.
 *
 * The nesting engine is replaced here by one that reports the layouts each
 * test scripts, the way the real one reports its results.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/cutlayout-overlap-guard.test.ts
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type FakePart = { id: number; rotate: number; x: number; y: number };

const engine = vi.hoisted(() => ({
  /** The layouts the engine reports, in order: sheets of parts. */
  layouts: [] as { id: number; rotate: number; x: number; y: number }[][][],
  /** What Cut Layout told the engine each of them should cost extra. */
  penalties: [] as number[],
}));

vi.mock("polygon-packer", () => {
  /** A result the way the engine's own wrapper presents one. */
  function wrapperFor(sheets: FakePart[][]) {
    let sheet: FakePart[] = [];
    let part: FakePart | undefined;
    return {
      numPlacedParts: sheets.flat().length,
      placementCount: sheets.length,
      bindPlacement(index: number) {
        sheet = sheets[index];
      },
      get size() {
        return sheet.length;
      },
      bindData(index: number) {
        part = sheet[index];
        return part.id;
      },
      get rotation() {
        return part!.rotate;
      },
      get x() {
        return part!.x;
      },
      get y() {
        return part!.y;
      },
    };
  }
  class PolygonPacker {
    ready = Promise.resolve();
    start(
      _config: unknown,
      _polygons: unknown,
      _bin: unknown,
      _progress: unknown,
      display: (wrapper: unknown) => void,
      judge?: (sheets: unknown) => number,
    ) {
      for (const sheets of engine.layouts) {
        engine.penalties.push(
          judge
            ? judge(
                sheets.map((parts) =>
                  parts.map((p) => ({
                    id: p.id,
                    rotation: p.rotate,
                    x: p.x,
                    y: p.y,
                  })),
                ),
              )
            : 0,
        );
        display(wrapperFor(sheets));
      }
    }
    stop() {}
  }
  return { PolygonPacker };
});

import { displayLayout, layout } from "../src/worker/cutlayout";
import { RequestContext } from "../src/worker/geometryProvider";
import { rectangle, vertex } from "../src/worker/shapes";
import {
  assemblyOf,
  flattenAssembly,
  getBounds,
  init,
} from "../src/worker/util";

const layoutConfig = {
  width: 400,
  height: 300,
  partPadding: 5,
  rotations: 4,
  // The scripted engine reports at once; this is only how long layout() waits.
  searchMinutes: 0.005,
};

function part(id: number, x: number, y: number, rotate = 0): FakePart {
  return { id, rotate, x, y };
}

/** A scripted part as the placement Cut Layout makes of it. */
function placed({ id, rotate, x, y }: FakePart) {
  return { id, rotate, translate: { x, y } };
}

/** The pairs of parts in a laid-out assembly whose boxes overlap. */
async function overlaps(laidOut: any, context: RequestContext) {
  const boxes = [];
  for (const leaf of flattenAssembly(laidOut)) {
    boxes.push(await getBounds(leaf, context));
  }
  const pairs: [number, number][] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (
        a.min[0] < b.max[0] - 1e-6 &&
        b.min[0] < a.max[0] - 1e-6 &&
        a.min[1] < b.max[1] - 1e-6 &&
        b.min[1] < a.max[1] - 1e-6
      ) {
        pairs.push([i, j]);
      }
    }
  }
  return pairs;
}

describe("cut layout guards against overlapping layouts", () => {
  let context: RequestContext;

  beforeAll(async () => {
    await init();
  });

  beforeEach(() => {
    engine.layouts = [];
    engine.penalties = [];
    context = {
      project: `cutlayout-overlap-guard-${Date.now()}-${Math.random()}`,
    };
  });

  /** Three 100 x 60 boards. */
  async function boards() {
    return assemblyOf(
      await Promise.all([
        rectangle(100, 60, context),
        rectangle(100, 60, context),
        rectangle(100, 60, context),
      ]),
    );
  }

  async function runLayout(parts: any, config = layoutConfig) {
    const warnings: string[] = [];
    const shownWhileNesting: any[] = [];
    const [laidOut, placements] = await layout(
      parts,
      () => {},
      (message) => warnings.push(message),
      (shown) => shownWhileNesting.push(shown),
      config,
      context,
    );
    return { laidOut, placements, warnings, shownWhileNesting };
  }

  it("moves a part the engine left on top of others onto another sheet", async () => {
    // Every part "placed" on one sheet, with part 2 lying across 0 and 1.
    engine.layouts = [[[part(0, 60, 40), part(1, 60, 110), part(2, 80, 75)]]];
    const parts = await boards();
    const { laidOut, placements, warnings, shownWhileNesting } =
      await runLayout(parts);

    expect(placements).toEqual([
      [placed(part(0, 60, 40)), placed(part(1, 60, 110))],
      [placed(part(2, 80, 75))],
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/1 part on top of or too close to other parts/);
    // The engine was told that layout is as bad as leaving a part out.
    expect(engine.penalties).toEqual([2]);
    // The overlapping layout was never shown along the way either.
    expect(shownWhileNesting).toEqual([placements]);

    expect(await overlaps(laidOut, context)).toEqual([]);
    // What the atom displays from those placements.
    const problems: string[] = [];
    const displayed = await displayLayout(
      parts,
      placements,
      (message) => problems.push(message),
      layoutConfig,
      context,
    );
    expect(await overlaps(displayed, context)).toEqual([]);
    expect(problems).toEqual([]);
    expect(
      flattenAssembly(displayed).map(
        (leaf) => leaf.metadata?.cutLayoutSheet?.index,
      ),
    ).toEqual([0, 0, 1]);
  }, 60000);

  it("keeps a layout without overlaps over a later one that has them", async () => {
    engine.layouts = [
      [[part(0, 60, 40), part(1, 60, 110)], [part(2, 60, 40)]],
      // More compact, so the engine likes it better: all three on one spot.
      [[part(0, 60, 40), part(1, 60, 40), part(2, 60, 40)]],
    ];
    const { placements, warnings } = await runLayout(await boards());
    expect(placements).toEqual([
      [placed(part(0, 60, 40)), placed(part(1, 60, 110))],
      [placed(part(2, 60, 40))],
    ]);
    expect(warnings).toEqual([]);
    // Two parts would have to come off that sheet.
    expect(engine.penalties).toEqual([0, 4]);
  }, 60000);

  it("takes a later layout without overlaps over an earlier one that had them", async () => {
    engine.layouts = [
      [[part(0, 60, 40), part(1, 60, 110), part(2, 80, 75)]],
      [[part(0, 60, 40), part(1, 60, 110), part(2, 60, 180)]],
    ];
    const { placements, warnings, shownWhileNesting } = await runLayout(
      await boards(),
    );
    expect(placements).toEqual([
      [
        placed(part(0, 60, 40)),
        placed(part(1, 60, 110)),
        placed(part(2, 60, 180)),
      ],
    ]);
    expect(warnings).toEqual([]);
    expect(shownWhileNesting).toHaveLength(2);
  }, 60000);

  it("counts parts closer than half the engine's spacing as overlapping", async () => {
    // Padding 5 asks the engine for 6 between parts. These boards are 1 apart.
    engine.layouts = [[[part(0, 60, 40), part(1, 60, 101), part(2, 200, 40)]]];
    const { placements, warnings } = await runLayout(await boards());
    expect(placements).toEqual([
      [placed(part(0, 60, 40)), placed(part(2, 200, 40))],
      [placed(part(1, 60, 101))],
    ]);
    expect(warnings[0]).toMatch(/1 part on top of or too close to other parts/);
  }, 60000);

  it("gives a part the engine could not place a sheet of its own and says so", async () => {
    // Part 2 is longer than the sheet, so the engine leaves it out.
    engine.layouts = [[[part(0, 60, 40), part(1, 60, 110)]]];
    const parts = assemblyOf(
      await Promise.all([
        rectangle(100, 60, context),
        rectangle(100, 60, context),
        rectangle(500, 60, context),
      ]),
    );
    const { laidOut, placements, warnings } = await runLayout(parts);
    // In the corner of a sheet of its own, 3 in from the edges as nesting
    // would leave it, lying the way that keeps it off the sheet above.
    expect(placements).toEqual([
      [placed(part(0, 60, 40)), placed(part(1, 60, 110))],
      [placed(part(2, 253, 33))],
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/1 part could not be placed on a sheet/);
    // On its own sheet it is in no other part's way.
    expect(await overlaps(laidOut, context)).toEqual([]);

    // And the layout keeps saying that it doesn't fit, each time it is shown.
    const problems: string[] = [];
    await displayLayout(
      parts,
      placements,
      (message) => problems.push(message),
      layoutConfig,
      context,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/1 part reaches past the edge of sheet 2/);
  }, 60000);

  it("turns a part too long for the sheet so that it sticks out sideways", async () => {
    // Sheets are shown one above the other. Standing up, this part would
    // reach into the sheets above and below its own.
    engine.layouts = [[[part(0, 60, 40)]]];
    const parts = assemblyOf(
      await Promise.all([
        rectangle(100, 60, context),
        rectangle(60, 500, context),
      ]),
    );
    const { laidOut, placements } = await runLayout(parts);
    expect(placements).toHaveLength(2);
    expect(placements[0]).toEqual([placed(part(0, 60, 40))]);
    // A quarter turn, in the corner of its own sheet.
    expect(placements[1]).toHaveLength(1);
    expect(placements[1][0]).toMatchObject({ id: 1, rotate: 90 });
    expect(placements[1][0].translate.x).toBeCloseTo(253, 6);
    expect(placements[1][0].translate.y).toBeCloseTo(33, 6);
    const long = flattenAssembly(laidOut)[1];
    const sheet = long.metadata!.cutLayoutSheet;
    expect(sheet.index).toBe(1);
    const bounds = await getBounds(long, context);
    // Within its own sheet top to bottom, past its edge only to the right.
    expect(bounds.min[1]).toBeGreaterThan(sheet.center[1] - 150);
    expect(bounds.max[1]).toBeLessThan(sheet.center[1] + 150);
    expect(bounds.min[0]).toBeCloseTo(sheet.center[0] - 200 + 3, 3);
    expect(bounds.max[0]).toBeCloseTo(sheet.center[0] - 200 + 503, 3);
  }, 60000);

  it("warns about placements that overlap, wherever they came from", async () => {
    const parts = await boards();
    const show = async (placements: any) => {
      const problems: string[] = [];
      const displayed = await displayLayout(
        parts,
        placements,
        (message) => problems.push(message),
        layoutConfig,
        context,
      );
      return { problems, displayed };
    };
    // Typed in by hand, or saved by an older version: part 2 across part 1.
    const overlapping = await show([
      [placed(part(0, 60, 40))],
      [placed(part(1, 60, 110)), placed(part(2, 80, 140))],
    ]);
    expect(overlapping.problems).toHaveLength(1);
    expect(overlapping.problems[0]).toMatch(
      /^2 parts overlap on sheet 2: move them apart/,
    );
    // The parts are still shown where the placements put them.
    expect(await overlaps(overlapping.displayed, context)).toEqual([[1, 2]]);

    // Reset Layout stacks every part in the middle of the sheet.
    const reset = await show([
      [
        placed(part(0, 200, 150)),
        placed(part(1, 200, 150)),
        placed(part(2, 200, 150)),
      ],
    ]);
    expect(reset.problems[0]).toMatch(/^3 parts overlap on sheet 1: /);

    // Parts that touch are not overlapping.
    const touching = await show([
      [
        placed(part(0, 60, 40)),
        placed(part(1, 160, 40)),
        placed(part(2, 60, 100)),
      ],
    ]);
    expect(touching.problems).toEqual([]);

    // Without a callback, as for layouts shown while nesting runs, nothing
    // is checked.
    await displayLayout(
      parts,
      [[placed(part(0, 60, 40)), placed(part(1, 60, 40))]],
      null,
      layoutConfig,
      context,
    );
  }, 60000);

  it("matches placements to parts when the input holds something that isn't a part", async () => {
    // A point can't be laid out. It used to take the first placement, leaving
    // every part after it with the wrong one and the last with none.
    engine.layouts = [[[part(0, 60, 40), part(1, 60, 110)]]];
    const parts = assemblyOf([
      await vertex(5, 5, 0, context),
      await rectangle(100, 60, context),
      await rectangle(100, 60, context),
    ]);
    const { placements } = await runLayout(parts);
    expect(placements).toEqual([
      [placed(part(0, 60, 40)), placed(part(1, 60, 110))],
    ]);
    const displayed = await displayLayout(
      parts,
      placements,
      () => {},
      layoutConfig,
      context,
    );
    const leaves = flattenAssembly(displayed);
    expect(leaves).toHaveLength(2);
    // Sheet 1 is centred on the origin: its corner is at (-200, -150).
    const centres = [];
    for (const leaf of leaves) {
      const b = await getBounds(leaf, context);
      centres.push([
        (b.min[0] + b.max[0]) / 2 + 200,
        (b.min[1] + b.max[1]) / 2 + 150,
      ]);
    }
    expect(centres[0][0]).toBeCloseTo(60, 6);
    expect(centres[0][1]).toBeCloseTo(40, 6);
    expect(centres[1][0]).toBeCloseTo(60, 6);
    expect(centres[1][1]).toBeCloseTo(110, 6);
  }, 60000);
});
