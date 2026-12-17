/**
 * A part that an Assembly cuts into disconnected pieces is still one part,
 * so its bill-of-materials items are counted once. The pieces' branch and
 * every piece used to carry the part's items, and the BOM counts the items of
 * every node, so a purchased board cut in two was listed three times.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/bom-split-part.test.js
 */
import { beforeAll, describe, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import ExtractTag from "../src/molecules/extracttag.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { assembly } from "../src/worker/interaction.ts";
import { rectangle } from "../src/worker/shapes.ts";
import { extrude, move } from "../src/worker/actions.ts";
import * as util from "../src/worker/util.ts";

let projectCount = 0;
const newContext = () => ({
  project: `bom-split-${Date.now()}-${projectCount++}`,
});

const boardItem = {
  BOMitemName: "Controller board",
  numberNeeded: 1,
  costUSD: 40,
  source: "electronics supplier",
};

/** A width x depth x height box standing on z = 0, centred on (x, y). */
async function box(width, depth, height, context, x = 0, z = 0) {
  const solid = await extrude(
    await rectangle(width, depth, context),
    height,
    context,
  );
  return move(solid, x, 0, z, context);
}

/** A purchased 100 x 20 x 10 board, tagged and on the BOM. */
async function board(context) {
  return {
    ...(await box(100, 20, 10, context)),
    tags: ["Board"],
    bom: [boardItem],
  };
}

/** A bar that crosses the board at x, cutting it in two. */
function bar(context, x = 0) {
  return box(10, 40, 30, context, x, -10);
}

/** What the molecule holding `value` lists on its BOM. */
function compiledBom(value) {
  const molecule = new Molecule({
    x: 0.5,
    y: 0.5,
    parent: null,
    uniqueID: GlobalVariables.generateUniqueID(),
    topLevel: true,
  });
  molecule.value = value;
  return molecule.compileBom().map((entry) => ({
    item: entry.BOMitemName,
    count: entry.numberNeeded,
  }));
}

beforeAll(async () => {
  await util.init();
});

describe("BOM of a part an Assembly cuts into pieces", () => {
  it("counts the part once", async () => {
    const context = newContext();
    const inputs = [await board(context), await bar(context)];

    const result = await assembly(structuredClone(inputs), context);

    // The bar did cut the board into two pieces.
    const cutBoard = result.geometry[0];
    expect(util.isLeaf(cutBoard)).toBe(false);
    expect(cutBoard.geometry).toHaveLength(2);
    expect(util.extractBomList(result)).toEqual([boardItem]);
    expect(compiledBom(result)).toEqual([
      { item: "Controller board", count: 1 },
    ]);

    // The same assembly found in the cache.
    const cached = await assembly(structuredClone(inputs), context);
    expect(util.flattenAssembly(cached)).toHaveLength(3);
    expect(util.extractBomList(cached)).toEqual([boardItem]);
  });

  it("still counts it once when a later Assembly cuts a piece again", async () => {
    const context = newContext();
    const first = await assembly(
      [await board(context), await bar(context)],
      context,
    );

    // A second bar cuts the right-hand piece in two.
    const result = await assembly([first, await bar(context, 30)], context);

    // Board in three pieces, two bars.
    expect(util.flattenAssembly(result)).toHaveLength(5);
    expect(util.extractBomList(result)).toEqual([boardItem]);
  });

  it("gives Extract Tag the whole part, counted once", async () => {
    const context = newContext();
    const result = await assembly(
      [await board(context), await bar(context)],
      context,
    );

    const extractTag = new ExtractTag({
      uniqueID: "extract-board",
      selectedTags: ["Board"],
    });
    const extracted = extractTag.extractTags(result, ["Board"], false, false);

    // Both pieces carry the part's tag, so the tag picks the branch
    // holding them, with the part's BOM item on it.
    expect(util.flattenAssembly(extracted)).toHaveLength(2);
    expect(util.extractBomList(extracted)).toEqual([boardItem]);
  });
});
