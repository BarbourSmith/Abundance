/**
 * The footprints that tell Cut Layout whether a saved layout is still good for
 * its parts.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/cutlayout-footprints.test.ts
 */
import { beforeAll, expect, it } from "vitest";

import { extrude, move, rotate } from "../src/worker/actions";
import { partFootprints } from "../src/worker/cutlayout";
import { difference } from "../src/worker/interaction";
import { RequestContext } from "../src/worker/geometryProvider";
import { rectangle } from "../src/worker/shapes";
import { assemblyOf, init } from "../src/worker/util";

const context: RequestContext = { project: `footprints-${Date.now()}` };
const box = async (w: number, d: number, h: number) =>
  extrude(await rectangle(w, d, context), h, context);

beforeAll(async () => {
  await init();
});

it("measures each part from above, in order, wherever it is", async () => {
  const found = await partFootprints(
    assemblyOf([
      await move(await box(100, 50, 18), 300, 0, 0, context),
      await rectangle(40, 30, context),
      await rotate(await box(100, 50, 18), 0, 0, 90, context),
    ]),
    context,
  );
  const expected = [
    [100, 50, 5000],
    [40, 30, 1200],
    [50, 100, 5000],
  ];
  expect(found).toHaveLength(3);
  found.forEach((part, i) =>
    part.forEach((n, j) => expect(n).toBeCloseTo(expected[i][j], 2)),
  );
});

it("notices a changed outline, but not a hole or another thickness", async () => {
  const plain = await box(100, 50, 18);
  const measure = async (part: any) =>
    (await partFootprints(assemblyOf([part]), context))[0];
  const cut = async (x: number) =>
    difference(
      plain,
      await move(await box(20, 20, 60), x, 0, -20, context),
      context,
    );
  const [, , area] = await measure(plain);
  expect((await measure(await cut(0)))[2]).toBeCloseTo(area, 2);
  expect((await measure(await cut(45)))[2]).toBeCloseTo(area - 300, 2);
  expect((await measure(await box(100, 50, 12)))[2]).toBeCloseTo(area, 2);
});
