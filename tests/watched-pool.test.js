// A mesh worker that stops responding, crashes or can't start used to leave
// every display request waiting for good. WatchedPool replaces it and runs
// the task again.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/watched-pool.test.js

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as workerpool from "workerpool";
import MeshWorkerURL from "../src/worker/meshWorker.ts?url&worker";
import { START_SILENCE_MS, WatchedPool } from "../src/js/watchedPool.js";

const LIMIT = 1000;

/** A pool whose workers behave as `workers` say, the last one from then on. */
function setUp(...workers) {
  const made = [];
  const pool = new WatchedPool(
    () => {
      const worker = workers[Math.min(made.length, workers.length - 1)];
      const fake = {
        calls: [],
        terminate: vi.fn(async () => []),
        exec: (method, args, { on }) => {
          fake.calls.push(method);
          return new Promise((resolve, reject) =>
            worker({ method, args, on, resolve, reject }),
          );
        },
      };
      made.push(fake);
      return fake;
    },
    () => LIMIT,
  );
  return { pool, made };
}

const works = ({ method, on, resolve }) => {
  on({ ready: true });
  resolve(`done:${method}`);
};
const hangs = ({ on }) => on({ ready: true });
const neverStarts = () => {};

describe("WatchedPool", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs a stalled task again on a fresh worker, then those behind it", async () => {
    const { pool, made } = setUp(hangs, works);
    const answers = Promise.all([pool.exec("a"), pool.exec("b")]);
    await vi.advanceTimersByTimeAsync(LIMIT);
    expect(await answers).toEqual(["done:a", "done:b"]);
    expect(made.map((m) => m.calls)).toEqual([["a"], ["a", "b"]]);
    expect(made[0].terminate).toHaveBeenCalledWith(true);
  });

  it("fails a task that stalls twice and goes on with the next", async () => {
    const { pool } = setUp(hangs, hangs, works);
    const failed = expect(pool.exec("a")).rejects.toThrow(/stopped responding/);
    const next = pool.exec("b");
    await vi.advanceTimersByTimeAsync(2 * LIMIT);
    await failed;
    expect(await next).toBe("done:b");
  });

  it("leaves a long task alone while it reports progress", async () => {
    const { pool, made } = setUp(({ on, resolve }) => {
      on({ ready: true });
      const beat = setInterval(() => on({}), LIMIT * 0.9);
      setTimeout(() => {
        clearInterval(beat);
        resolve("done");
      }, 20 * LIMIT);
    });
    const answer = pool.exec("a");
    await vi.advanceTimersByTimeAsync(20 * LIMIT);
    expect(await answer).toBe("done");
    expect(made).toHaveLength(1);
  });

  it("doesn't count the time before the worker has started", async () => {
    const { pool, made } = setUp((task) =>
      setTimeout(() => works(task), START_SILENCE_MS - 1),
    );
    const answer = pool.exec("a");
    await vi.advanceTimersByTimeAsync(START_SILENCE_MS);
    expect(await answer).toBe("done:a");
    expect(made).toHaveLength(1);
  });

  it("tries again when the worker's script can't be loaded", async () => {
    const { pool } = setUp(({ reject }) => reject(undefined), works);
    const answer = pool.exec("a");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await answer).toBe("done:a");
  });

  it("fails everything waiting when no worker can start, and tries again later", async () => {
    const { pool } = setUp(neverStarts, neverStarts, neverStarts, works);
    const failed = Promise.all(
      ["a", "b"].map((m) =>
        expect(pool.exec(m)).rejects.toThrow(/couldn't start/),
      ),
    );
    await vi.advanceTimersByTimeAsync(3 * START_SILENCE_MS + 4000);
    await failed;
    expect(await pool.exec("c")).toBe("done:c");
  });

  it("replaces a crashed worker, then takes what a second crash leaves", async () => {
    const crashes = ({ on, resolve }) => {
      on({ ready: true });
      on({ crashed: "index out of bounds" });
      resolve("partial");
    };
    const { pool, made } = setUp(crashes, crashes, works);
    expect(await pool.exec("a")).toBe("partial");
    expect(await pool.exec("b")).toBe("done:b");
    expect(made).toHaveLength(3);
  });

  it("passes on an ordinary error without replacing the worker", async () => {
    const { pool, made } = setUp(({ method, reject, resolve }) =>
      method === "bad" ? reject(new Error("bad shape")) : resolve("ok"),
    );
    await expect(pool.exec("bad")).rejects.toThrow("bad shape");
    expect(await pool.exec("good")).toBe("ok");
    expect(made).toHaveLength(1);
  });
});

describe("WatchedPool with real workers", () => {
  const meshPool = (url) =>
    workerpool.pool(url, { maxWorkers: 1, workerOpts: { type: "module" } });

  it("gets past a script that won't load and one that never answers", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Says it is ready for work, then loops forever on the first task
    const stuck = URL.createObjectURL(
      new Blob(
        [
          `postMessage("ready"); onmessage = ({ data }) => {
             postMessage({ id: data.id, isEvent: true, payload: { ready: true } });
             for (;;) {}
           };`,
        ],
        { type: "text/javascript" },
      ),
    );
    const urls = ["/no-such-worker.js", stuck, MeshWorkerURL];
    let silence = 500;
    const pool = new WatchedPool(
      () => {
        const url = urls.shift();
        if (url === MeshWorkerURL) silence = 60000;
        return meshPool(url);
      },
      () => silence,
    );
    const worker = await pool.proxy();
    const result = await worker.generateDisplayMesh("Hi", { project: "t" });
    expect(result.mesh[0].faces.triangles.length).toBeGreaterThan(0);
    expect(urls).toHaveLength(0);
    pool._discard();
  }, 30000);
});
