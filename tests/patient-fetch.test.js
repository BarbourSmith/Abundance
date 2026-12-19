/**
 * Giving up on downloads that stall, but not on slow ones.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/patient-fetch.test.js
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  fetchUnlessStalled,
  isWorthRetrying,
  STALL_TIMEOUT_MS,
} from "../src/js/patientFetch.js";
import { Octokit } from "../src/js/githubClient.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A server that sends each part after `gap` ms, then ends or goes silent. */
function serve(parts, gap, { ends = true } = {}) {
  vi.stubGlobal("fetch", async (url, { signal }) => {
    const body = new ReadableStream({
      async start(controller) {
        signal.addEventListener("abort", () => controller.error(signal.reason));
        for (const part of parts) {
          await new Promise((resolve) => setTimeout(resolve, gap));
          controller.enqueue(new TextEncoder().encode(part));
        }
        if (ends) controller.close();
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}
const failure = (promise) =>
  promise.then(
    () => null,
    (error) => error,
  );

it("waits for a slow download that keeps going", async () => {
  serve(['{"a"', ":", "1}"], STALL_TIMEOUT_MS - 1000);
  const answer = fetchUnlessStalled("https://x.test/");
  await vi.advanceTimersByTimeAsync(3 * STALL_TIMEOUT_MS);
  expect(await (await answer).json()).toEqual({ a: 1 });
});

it("gives up on one that stops part way, also through Octokit, once", async () => {
  serve(['{"a"'], 10, { ends: false });
  const direct = failure(fetchUnlessStalled("https://x.test/"));
  const request = vi.fn(fetchUnlessStalled);
  const viaOctokit = failure(
    new Octokit().request("GET /user", { request: { fetch: request } }),
  );
  await vi.advanceTimersByTimeAsync(STALL_TIMEOUT_MS + 100);
  expect((await direct).name).toBe("TimeoutError");
  expect(isWorthRetrying(await viaOctokit)).toBe(true);
  expect(request).toHaveBeenCalledTimes(1);
});
