import { Octokit as BaseOctokit } from "octokit";
import { isTimeout } from "./patientFetch.js";

// Statuses that retrying won't fix (same list as @octokit/plugin-retry).
const DO_NOT_RETRY = [400, 401, 403, 404, 409, 410, 422, 451];
const RETRIES = 3;

/** Retries failed requests (network errors and 5xx), waiting 1, 4, 9 s. */
function retryFailedRequests(octokit) {
  octokit.hook.wrap("request", async (request, options) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await request(options);
      } catch (error) {
        if (
          attempt >= RETRIES ||
          DO_NOT_RETRY.includes(error.status) ||
          isTimeout(error) // it has been waited for long enough
        ) {
          throw error;
        }
        const delay = (attempt + 1) ** 2 * 1000;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  });
}

/**
 * Octokit without the throttling and retry plugins that the `octokit`
 * package turns on by default.
 *
 * Both plugins queue every request through Bottleneck, which yields with
 * chains of setTimeout(0). Browsers clamp those timers in a background tab
 * (about once a second, then about once a minute after five minutes), so
 * GitHub calls such as the dozen writes in createProject crawled or stalled
 * until the tab regained focus. Without them, a successful request is a
 * plain fetch, which background tabs don't slow down; only a failed one
 * waits on a timer before retrying.
 */
export const Octokit = BaseOctokit.plugin(retryFailedRequests).defaults({
  throttle: { enabled: false },
  retry: { enabled: false },
});

let signedInOctokit = null;

/** Remember the signed-in user's Octokit (null when signed out). */
export function setSignedInOctokit(octokit) {
  signedInOctokit = octokit;
}

/**
 * The signed-in user's Octokit, or null, for code outside React. Signed-out
 * requests share a limit of 60 an hour per IP address, so use this when it's
 * there.
 */
export function getSignedInOctokit() {
  return signedInOctokit;
}
