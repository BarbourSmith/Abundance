import { useEffect, useState } from "react";
import GlobalVariables from "../js/globalvariables.js";
import { fetchForkStatus } from "../js/forkStatus.js";
import { getGitHubRateLimitReset } from "../js/githubRateLimit.js";

// The panel is rebuilt often (every selection change), so a status is reused
// for a minute instead of asking GitHub each time.
const STATUS_MAX_AGE_MS = 60 * 1000;
const statusCache = new Map(); // "owner/repo" -> { status, fetchedAt }

/** Ask GitHub again next time: the fork ("owner/repo") was changed. */
export const forgetForkStatus = (key) => statusCache.delete(key);

/**
 * How the open forked project compares with its parent, for the top molecule's
 * panel. Does nothing unless enabled (the top molecule of a fork is shown) and
 * the user is signed in.
 *
 * @returns {{status: object|null, error: Error|null}}
 */
export function useForkStatus(octo, enabled) {
  const owner = GlobalVariables.currentAWSnode?.owner;
  const repo = GlobalVariables.currentAWSnode?.repoName;
  const key = owner && repo ? `${owner}/${repo}` : null;
  const active = Boolean(enabled && octo && key);

  const [state, setState] = useState({ status: null, error: null });

  useEffect(() => {
    if (!active) return;
    const cached = statusCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < STATUS_MAX_AGE_MS) {
      setState({ status: cached.status, error: null });
      return;
    }
    // Leave the account's remaining requests for loading and saving
    if (getGitHubRateLimitReset(true)) {
      setState({ status: null, error: new Error("GitHub rate limit") });
      return;
    }
    let cancelled = false;
    setState({ status: cached?.status ?? null, error: null });
    fetchForkStatus(octo, { owner, repo })
      .then((status) => {
        statusCache.set(key, { status, fetchedAt: Date.now() });
        if (!cancelled) setState({ status, error: null });
      })
      .catch((error) => {
        console.warn("Couldn't compare the fork with its parent:", error);
        if (!cancelled) setState({ status: null, error });
      });
    return () => {
      cancelled = true;
    };
  }, [active, key, octo]);

  return state;
}
