/**
 * The nesting engine shows every layout it tries to a judge before ranking
 * it, and the judge can make the layout score worse. Cut Layout uses this to
 * keep the engine from preferring layouts with overlapping parts.
 *
 * This runs the real engine, to hold the judge's reading of the engine's
 * placement data to what the engine itself reports.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/polygon-packer-judge.test.ts
 */
import { describe, expect, it } from "vitest";
import { PolygonPacker, type JudgedPart } from "polygon-packer";

/** A closed w x h rectangle centred on the origin, as Cut Layout passes parts. */
function rectangle(w: number, h: number): Float32Array {
  return new Float32Array([
    -w / 2,
    -h / 2,
    w / 2,
    -h / 2,
    w / 2,
    h / 2,
    -w / 2,
    h / 2,
    -w / 2,
    -h / 2,
  ]);
}

describe("judging the nesting engine's layouts", () => {
  it("sees each layout as the engine reports it, and its penalty reaches the score", async () => {
    const packer = new PolygonPacker();
    await packer.ready;
    const parts = [rectangle(120, 60), rectangle(110, 70), rectangle(100, 80)];
    const sheet = new Float32Array([0, 0, 0, 200, 200, 200, 200, 0, 0, 0]);
    const PENALTY = 5;

    let lastJudged: JudgedPart[][] = [];
    let judgedCount = 0;
    const reported: {
      sheets: JudgedPart[][];
      judged: JudgedPart[][];
      score: number;
    }[] = [];
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 20000);
      packer.start(
        {
          curveTolerance: 0.1,
          spacing: 4,
          rotations: 4,
          populationSize: 8,
          mutationRate: 50,
          useHoles: false,
        },
        parts,
        sheet,
        () => {},
        (result) => {
          if (result.numPlacedParts === 0) return;
          // Read the way Cut Layout reads a result.
          const wrapper = result as any;
          const sheets: JudgedPart[][] = [];
          for (let i = 0; i < wrapper.placementCount; i++) {
            wrapper.bindPlacement(i);
            const onSheet: JudgedPart[] = [];
            for (let j = 0; j < wrapper.size; j++) {
              const id = wrapper.bindData(j);
              onSheet.push({
                id,
                rotation: wrapper.rotation,
                x: wrapper.x,
                y: wrapper.y,
              });
            }
            sheets.push(onSheet);
          }
          reported.push({
            sheets,
            judged: lastJudged,
            score: result.placementsData[0],
          });
          clearTimeout(timer);
          resolve();
        },
        (sheets) => {
          judgedCount++;
          lastJudged = sheets;
          return PENALTY;
        },
      );
    });
    packer.stop(true);

    expect(judgedCount).toBeGreaterThan(0);
    expect(reported.length).toBeGreaterThan(0);
    for (const { sheets, judged, score } of reported) {
      // The layout the judge was shown is the one the engine then reported.
      expect(judged).toEqual(sheets);
      expect(
        sheets
          .flat()
          .map((part) => part.id)
          .sort(),
      ).toEqual([0, 1, 2]);
      // The engine scores a layout its sheet count plus a fraction; the
      // judge's 5 went on top of that.
      expect(score).toBeGreaterThan(PENALTY + sheets.length);
      expect(score).toBeLessThan(PENALTY + sheets.length + 1);
    }
  }, 60000);
});
