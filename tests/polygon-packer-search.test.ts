/**
 * The nesting engine keeps trying new layouts until it is stopped, and
 * stopping it ends its workers. Cut Layout lets it run for Search Time
 * (minutes) and uses the best layout found by then.
 *
 * This runs the real engine. Its judge is called once for each layout it
 * tries, which is how these tests see what the search is doing.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/polygon-packer-search.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PolygonPacker } from "polygon-packer";

import { computePositions } from "../src/worker/cutlayout";

const config = {
  curveTolerance: 0.1,
  spacing: 6,
  rotations: 4,
  populationSize: 8,
  mutationRate: 50,
  useHoles: false,
};

/** A closed w x h rectangle centred on the origin, as Cut Layout passes parts. */
function rectangle(w: number, h: number): Float32Array {
  return new Float32Array(
    [
      [-w / 2, -h / 2],
      [w / 2, -h / 2],
      [w / 2, h / 2],
      [-w / 2, h / 2],
      [-w / 2, -h / 2],
    ].flat(),
  );
}

const sheet = new Float32Array([0, 0, 0, 300, 400, 300, 400, 0, 0, 0]);

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Every worker started and not yet ended. */
const workers = new Set<Worker>();

beforeEach(() => {
  const RealWorker = Worker;
  vi.stubGlobal(
    "Worker",
    class extends RealWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        workers.add(this);
      }
      terminate() {
        super.terminate();
        workers.delete(this);
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  workers.forEach((worker) => worker.terminate());
});

describe("how long the nesting engine searches", () => {
  it("tries layouts for the whole search when the parts are identical", async () => {
    // Identical parts share their no-fit polygons, so before long a layout
    // comes up that needs none computed. The search used to end there, within
    // the first few hundredths of a second.
    const packer = new PolygonPacker();
    await packer.ready;
    const SECONDS = 4;
    const triedPerSecond = new Array(SECONDS).fill(0);
    let progressReports = 0;
    const startedAt = performance.now();
    packer.start(
      config,
      Array.from({ length: 6 }, () => rectangle(100, 60)),
      sheet,
      () => progressReports++,
      () => {},
      () => {
        triedPerSecond[Math.floor((performance.now() - startedAt) / 1000)]++;
        return 0;
      },
    );
    await wait(SECONDS * 1000);
    const searchedMs = performance.now() - startedAt;
    packer.stop(true);

    for (const tried of triedPerSecond.slice(0, SECONDS)) {
      expect(tried).toBeGreaterThan(20);
    }
    // Layouts this quick to try must still leave room for everything else:
    // the timer that ends the search, and the progress report due every 0.1 s.
    expect(searchedMs).toBeLessThan(SECONDS * 1000 + 500);
    expect(progressReports).toBeGreaterThan(SECONDS * 5);
  }, 60000);

  it("doesn't get stuck on one layout in a long search", async () => {
    // The engine numbers its attempts in 16 bits. About 35,000 layouts in, the
    // numbers repeat, and one with the same number as the best layout was then
    // tried over and over. Whether they meet the first time round depends on
    // the best layout's number, so the judge makes the fourth the best.
    const packer = new PolygonPacker();
    await packer.ready;
    const LAYOUTS = 40000;
    let tried = 0;
    let best: string | undefined;
    let last: string | undefined;
    let inARow = 0;
    let longestRow = 0;
    const reportedScores: number[] = [];
    await new Promise<void>((resolve) => {
      packer.start(
        config,
        [rectangle(100, 60)],
        sheet,
        () => {},
        (result) => {
          if (result.hasResult) reportedScores.push(result.placementsData[0]);
        },
        (sheets) => {
          tried++;
          const layout = JSON.stringify(sheets);
          inARow = layout === last ? inARow + 1 : 1;
          longestRow = Math.max(longestRow, inARow);
          last = layout;
          if (tried === 4) best = layout;
          if (tried === LAYOUTS) resolve();
          return layout === best ? 0 : 1;
        },
      );
    });
    packer.stop(true);

    // The part lies one of four ways, so a few in a row are the same.
    expect(longestRow).toBeLessThan(500);
    // Each layout reported was better than all those before it.
    expect(reportedScores).toEqual([2, 1]);
  }, 120000);
});

describe("stopping the nesting engine", () => {
  it("leaves no workers behind", async () => {
    const packer = new PolygonPacker();
    await packer.ready;
    expect(workers.size).toBeGreaterThan(0);

    let tried = 0;
    packer.start(
      config,
      [rectangle(100, 60), rectangle(90, 50)],
      sheet,
      () => {},
      () => {},
      () => {
        tried++;
        return 0;
      },
    );
    await vi.waitFor(() => expect(tried).toBeGreaterThan(0));
    packer.stop(true);
    expect(workers.size).toBe(0);

    // Nor do any come back, or the search go on, after that.
    const triedByThen = tried;
    await wait(300);
    expect(workers.size).toBe(0);
    expect(tried).toBe(triedByThen);
  }, 60000);

  it("leaves no workers behind when the search never started", async () => {
    const packer = new PolygonPacker();
    await packer.ready;
    const noSheet = new Float32Array([]);
    expect(() =>
      packer.start(config, [rectangle(100, 60)], noSheet, () => {}),
    ).toThrow();
    packer.stop(true);
    expect(workers.size).toBe(0);
  }, 60000);

  it("can be followed by another search", async () => {
    const packer = new PolygonPacker();
    await packer.ready;
    for (let search = 0; search < 2; search++) {
      let tried = 0;
      packer.start(
        config,
        [rectangle(100, 60), rectangle(90, 50)],
        sheet,
        () => {},
        () => {},
        () => {
          tried++;
          return 0;
        },
      );
      await vi.waitFor(() => expect(tried).toBeGreaterThan(0), 10000);
      packer.stop(true);
      expect(workers.size).toBe(0);
    }
  }, 60000);
});

describe("a Cut Layout search", () => {
  it("ends on time, reports progress until then and leaves no workers behind", async () => {
    const SECONDS = 3;
    let progressReports = 0;
    const startedAt = performance.now();
    const sheets = await computePositions(
      Array.from({ length: 6 }, (_, id) => ({
        id,
        shape: [
          { x: -50, y: -30 },
          { x: 50, y: -30 },
          { x: 50, y: 30 },
          { x: -50, y: 30 },
        ],
      })),
      () => progressReports++,
      () => {},
      {
        width: 400,
        height: 300,
        partPadding: 5,
        rotations: 4,
        searchMinutes: SECONDS / 60,
      },
    );
    const searchedMs = performance.now() - startedAt;

    expect(sheets?.map((parts) => parts.length)).toEqual([6]);
    expect(searchedMs).toBeLessThan(SECONDS * 1000 + 1000);
    expect(progressReports).toBeGreaterThan(SECONDS * 5);
    expect(workers.size).toBe(0);
  }, 60000);
});
