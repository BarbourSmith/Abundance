import { beforeAll, describe, expect, it } from "vitest";

import { extrude } from "../src/worker/actions";
import { orient, restingFaces } from "../src/worker/cutlayout";
import { circle, rectangle } from "../src/worker/shapes";
import { assemblyOf, init } from "../src/worker/util";

describe("The faces a part can lie on", () => {
  beforeAll(async () => {
    await init();
  });

  it("has one for each side of a board, with its size lying on it", async () => {
    const context = { project: `faces-${Date.now()}` };
    const board = await extrude(
      await rectangle(200, 100, context),
      19,
      context,
    );
    const faces = await restingFaces(board, context);
    expect(faces).toHaveLength(6);
    expect(new Set(faces.map(({ index }) => index)).size).toBe(6);
    const sizes = faces.map(({ size }) => size.map(Math.round).join("x"));
    expect(sizes.slice(0, 2)).toEqual(["200x100x19", "200x100x19"]);
    expect(new Set(sizes)).toEqual(
      new Set(["200x100x19", "200x19x100", "100x19x200"]),
    );
    // Cut Orient's own choice is one of them
    const [, [own]] = await orient(
      assemblyOf([board]),
      { units: "MM" },
      context,
    );
    expect(faces.slice(0, 2).map(({ index }) => index)).toContain(
      own.downwardFaceIndex,
    );
  }, 60000);

  it("leaves out the round side of a disc", async () => {
    const context = { project: `faces-disc-${Date.now()}` };
    const disc = await extrude(await circle(80, context), 19, context);
    expect(await restingFaces(disc, context)).toHaveLength(2);
  }, 60000);
});
