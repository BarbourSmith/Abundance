/**
 * Cut Layout puts parts that don't fit on one sheet onto further sheets, and
 * records each part's sheet in its metadata so the Gcode atom can make one
 * file per sheet.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/cutlayout-multi-sheet.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest";

import { move } from "../src/worker/actions";
import { layout } from "../src/worker/cutlayout";
import { sheetCenter } from "../src/worker/cutLayoutSheets";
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
});
