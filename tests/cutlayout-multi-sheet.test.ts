/**
 * Cut Layout puts parts that don't fit on one sheet onto further sheets, and
 * records each part's sheet in its metadata so the Gcode atom can make one
 * file per sheet.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/cutlayout-multi-sheet.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest";

import { move } from "../src/worker/actions";
import { displayLayout, layout } from "../src/worker/cutlayout";
import { groupPartsBySheet, sheetCenter } from "../src/worker/cutLayoutSheets";
import { RequestContext } from "../src/worker/geometryProvider";
import { rectangle } from "../src/worker/shapes";
import {
  assemblyOf,
  flattenAssembly,
  getBounds,
  init,
} from "../src/worker/util";

describe("cut layout across several sheets", () => {
  beforeAll(async () => {
    await init();
  });

  it("records each part's sheet, and the record survives a Move", async () => {
    const context: RequestContext = {
      project: `cutlayout-multi-sheet-${Date.now()}`,
    };
    const layoutConfig = {
      width: 100,
      height: 100,
      partPadding: 1,
      rotations: 4,
      searchMinutes: 0.1,
    };
    // Only one 60x60 part fits on a 100x100 sheet.
    const parts = await Promise.all([
      rectangle(60, 60, context),
      rectangle(60, 60, context),
      rectangle(60, 60, context),
    ]);
    const [laidOut, placements] = await layout(
      assemblyOf(parts),
      () => {},
      () => {},
      () => {},
      layoutConfig,
      context,
    );

    expect(placements).toHaveLength(3);
    const leaves = flattenAssembly(laidOut);
    expect(leaves).toHaveLength(3);
    const indexes = leaves.map((leaf) => leaf.metadata?.cutLayoutSheet?.index);
    expect([...indexes].sort()).toEqual([0, 1, 2]);

    for (const leaf of leaves) {
      const sheet = leaf.metadata!.cutLayoutSheet;
      expect(leaf.tags).toContain(`sheet:${sheet.index}`);
      expect(sheet.center).toEqual(sheetCenter(sheet.index, 100));
      expect(sheet.width).toBe(100);
      expect(sheet.height).toBe(100);

      // Laid out: the part sits inside its sheet.
      const b = await getBounds(leaf, context);
      const [cx, cy] = sheet.center;
      expect(b.min[0]).toBeGreaterThanOrEqual(cx - 50 - 1e-6);
      expect(b.max[0]).toBeLessThanOrEqual(cx + 50 + 1e-6);
      expect(b.min[1]).toBeGreaterThanOrEqual(cy - 50 - 1e-6);
      expect(b.max[1]).toBeLessThanOrEqual(cy + 50 + 1e-6);

      // What the Gcode atom does: move the sheet's centre to the origin. The
      // part then lies within a sheet centred on the origin, like sheet 1,
      // and still knows its sheet.
      const zeroed = await move(leaf, -cx, -cy, 0, context);
      expect(flattenAssembly(zeroed)[0].metadata?.cutLayoutSheet).toEqual(
        sheet,
      );
      const z = await getBounds(zeroed, context);
      expect(z.min[1]).toBeGreaterThanOrEqual(-50 - 1e-6);
      expect(z.max[1]).toBeLessThanOrEqual(50 + 1e-6);
    }
  }, 120000);

  it("keeps parts on sheets chosen by hand, and an empty sheet has no parts", async () => {
    const context: RequestContext = {
      project: `cutlayout-manual-sheets-${Date.now()}`,
    };
    const layoutConfig = {
      width: 100,
      height: 100,
      partPadding: 1,
      rotations: 4,
      searchMinutes: 0.1,
    };
    const parts = await Promise.all([
      rectangle(20, 20, context),
      rectangle(20, 20, context),
    ]);
    // Sheet 2 (index 1) was added by hand and left empty; part 1 was moved to
    // sheet 3. Placements are relative to each sheet's corner.
    const placements = [
      [{ id: 0, translate: { x: 50, y: 50 }, rotate: 0 }],
      [],
      [{ id: 1, translate: { x: 50, y: 50 }, rotate: 0 }],
    ];
    const laidOut = await displayLayout(
      assemblyOf(parts),
      placements,
      () => {},
      layoutConfig,
      context,
    );
    const leaves = flattenAssembly(laidOut);
    expect(leaves.map((leaf) => leaf.metadata?.cutLayoutSheet?.index)).toEqual([
      0, 2,
    ]);
    // Each part is centred on its own sheet, including past the empty one.
    for (const leaf of leaves) {
      const [cx, cy] = leaf.metadata!.cutLayoutSheet.center;
      const b = await getBounds(leaf, context);
      expect((b.min[0] + b.max[0]) / 2).toBeCloseTo(cx, 6);
      expect((b.min[1] + b.max[1]) / 2).toBeCloseTo(cy, 6);
    }
    expect(leaves[1].metadata!.cutLayoutSheet.center).toEqual(
      sheetCenter(2, 100),
    );
    // The Gcode atom makes a file per group: none for the empty sheet.
    expect(groupPartsBySheet(leaves).map((group) => group.index)).toEqual([
      0, 2,
    ]);
  }, 120000);
});
