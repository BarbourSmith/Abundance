import { useSyncExternalStore } from "react";

/**
 * Notices when GitHub's API rate limit runs out, so the page can say why
 * projects stopped loading. Signed-out visitors share GitHub's anonymous limit
 * of 60 requests an hour per IP address, which opening a few projects can use
 * up; after that every signed-out request fails until the limit resets.
 * Signed-in users have a limit of their own, so the two are tracked apart: a
 * signed-in page can still load projects when the anonymous limit is used up.
 *
 * The app talks to GitHub through many Octokit instances and plain fetches, so
 * this watches the page's fetch responses instead of each client. It only
 * reads responses; requests behave exactly as before.
 */

const ANONYMOUS_LIMIT = 60; // Requests an hour; accounts get thousands

// Date each limit resets, once it has run out
const limitedUntil = { anonymous: null, account: null };
// The reset the user has already been told about
const dismissedUntil = { anonymous: null, account: null };
const listeners = new Set();

function setLimitedUntil(kind, date) {
  limitedUntil[kind] = date;
  listeners.forEach((listener) => listener());
}

function checkResponse(response) {
  if (!response.url.startsWith("https://api.github.com/")) return;
  if (response.status !== 403 && response.status !== 429) return;
  if (response.headers.get("x-ratelimit-remaining") !== "0") return;
  // Searching has a small limit of its own, which nothing else waits for
  if (response.headers.get("x-ratelimit-resource") === "search") return;
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  const limit = Number(response.headers.get("x-ratelimit-limit"));
  // Without a reset time, GitHub's limits last at most an hour
  setLimitedUntil(
    limit === ANONYMOUS_LIMIT ? "anonymous" : "account",
    new Date(reset ? reset * 1000 : Date.now() + 60 * 60 * 1000),
  );
}

/** Starts watching. Safe to call more than once. */
export function watchGitHubRateLimit() {
  if (window.fetch.__watchesGitHubRateLimit) return;
  const originalFetch = window.fetch;
  const watchedFetch = async (...args) => {
    const response = await originalFetch.apply(window, args);
    try {
      checkResponse(response);
    } catch {
      // Watching must never break a request.
    }
    return response;
  };
  watchedFetch.__watchesGitHubRateLimit = true;
  window.fetch = watchedFetch;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const kindFor = (signedIn) => (signedIn ? "account" : "anonymous");

/**
 * When the GitHub rate limit that applies to this user resets, or null while it
 * isn't exhausted.
 */
export function getGitHubRateLimitReset(signedIn) {
  const kind = kindFor(signedIn);
  const until = limitedUntil[kind];
  if (!until || until <= new Date()) return null;
  if (dismissedUntil[kind] && until <= dismissedUntil[kind]) return null;
  return until;
}

/** React hook for getGitHubRateLimitReset. */
export function useGitHubRateLimit(signedIn) {
  return useSyncExternalStore(subscribe, () =>
    getGitHubRateLimitReset(signedIn),
  );
}

/** Hides the warning until the current limit resets. */
export function dismissGitHubRateLimit(signedIn) {
  const kind = kindFor(signedIn);
  dismissedUntil[kind] = limitedUntil[kind];
  listeners.forEach((listener) => listener());
}
