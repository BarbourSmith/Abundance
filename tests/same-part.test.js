/**
 * Which copies of a part came out identical, so only one has to be printed.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/same-part.test.js
 */
import { beforeAll, expect, it } from "vitest";
import { assembly, difference, fusion } from "../src/worker/interaction.ts";
import { circle, rectangle } from "../src/worker/shapes.ts";
import { extrude, move, rotate } from "../src/worker/actions.ts";
import { findCopies } from "../src/worker/samePart.ts";
import * as util from "../src/worker/util.ts";

let count = 0;
const newContext = () => ({ project: `same-${Date.now()}-${count++}` });

const box = async (w, d, h, at, context) =>
  move(
    await extrude(await rectangle(w, d, context), h, context),
    ...at,
    context,
  );
const cylinder = async (diameter, h, at, context) =>
  move(
    await extrude(await circle(diameter, context), h, context),
    ...at,
    context,
  );
const compare = (parts, context, names = parts.map(() => "Part")) =>
  findCopies(parts, names, context);

beforeAll(async () => {
  await util.init();
});

it("knows copies that were turned, moved and cut by their neighbours", async () => {
  const context = newContext();
  const button = await difference(
    await cylinder(25, 10, [0, 0, 0], context),
    await box(13, 4, 7, [0, 0, 0], context),
    context,
  );
  const copies = [
    button,
    await move(await rotate(button, 90, 20, 0, context), 60, 5, 9, context),
    await move(await rotate(button, -35, 0, 70, context), 0, 80, 3, context),
  ];
  // Cuts a hole in the first button, and only comes near the others
  const pin = await cylinder(3, 30, [9, 0, -5], context);
  const near = await box(8, 8, 8, [72, 5, 21], context);
  const design = await assembly([...copies, pin, near], context);
  const buttons = design.geometry.slice(0, 3);
  expect(await compare(copies, context)).toEqual([0, 0, 0]);
  expect(await compare(buttons, context)).toEqual([0, 1, 1]);
});

it("tells a left-hand part from a right-hand one", async () => {
  const context = newContext();
  // An L with a peg on one end: the same sizes either way round
  const bracket = async (side) =>
    fusion(
      [
        await box(60, 10, 10, [0, 0, 0], context),
        await box(10, 40, 10, [25 * side, 25, 0], context),
        await box(10, 10, 20, [-25 * side, 0, 10], context),
      ],
      true,
      context,
    );
  const right = await bracket(1);
  const left = await bracket(-1);
  const turned = await rotate(right, 0, 180, 30, context);
  expect(await compare([right, left, turned], context)).toEqual([0, 1, 0]);

  // Tilted blades: turning it half round changes nothing
  const propeller = async (tilt) =>
    fusion(
      [
        await cylinder(10, 10, [0, 0, 0], context),
        await move(await box(80, 12, 2, [0, 0, -1], context), 0, 0, 5, context),
        await move(
          await rotate(
            await box(30, 12, 2, [35, 0, -1], context),
            tilt,
            0,
            0,
            context,
          ),
          0,
          0,
          5,
          context,
        ),
        await move(
          await rotate(
            await box(30, 12, 2, [-35, 0, -1], context),
            -tilt,
            0,
            0,
            context,
          ),
          0,
          0,
          5,
          context,
        ),
      ],
      true,
      context,
    );
  const one = await propeller(25);
  const other = await propeller(-25);
  const spun = await rotate(one, 10, 0, 100, context);
  expect(await compare([one, other, spun], context)).toEqual([0, 1, 0]);
});

it("keeps parts that differ, in shape or name", async () => {
  const context = newContext();
  const plate = async (x) =>
    difference(
      await box(60, 40, 5, [0, 0, 0], context),
      await cylinder(5, 5, [x, 5, 0], context),
      context,
    );
  // Holes of one size in different places leave the same size and volume
  const parts = [await plate(10), await plate(15), await plate(10)];
  expect(await compare(parts, context)).toEqual([0, 1, 0]);
  expect(await compare(parts, context, ["A", "A", "B"])).toEqual([0, 1, 2]);
  const sketch = await rectangle(5, 5, context);
  expect(await compare([sketch, sketch], context)).toEqual([0, 1]);
});
