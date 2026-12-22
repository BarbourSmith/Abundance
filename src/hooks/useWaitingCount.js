import { useEffect, useState } from "react";
import GlobalVariables from "../js/globalvariables.js";
import { countWaiting } from "../js/collaboration.js";
import { getGitHubRateLimitReset } from "../js/githubRateLimit.js";

const MAX_AGE_MS = 60 * 1000;
const counts = new Map(); // "owner/repo" -> { count, at }

/** Remember a count that is known already, for the editor to show. */
export const noteWaitingCount = (key, count) =>
  counts.set(key, { count, at: Date.now() });

/**
 * How many things wait in the open project's Collaborate tab, once known.
 * Only for the user's own project.
 */
export default function useWaitingCount(octo) {
  const { owner, repoName: repo } = GlobalVariables.currentAWSnode ?? {};
  const key = `${owner}/${repo}`;
  const isOwn = !!owner && owner === GlobalVariables.currentUser;
  const [count, setCount] = useState(counts.get(key)?.count ?? 0);

  useEffect(() => {
    const known = counts.get(key);
    setCount(known?.count ?? 0);
    if (!octo || !isOwn) return undefined;
    if (known && Date.now() - known.at < MAX_AGE_MS) return undefined;
    // Leave the account's remaining requests for loading and saving
    if (getGitHubRateLimitReset(true)) return undefined;
    let left = false;
    countWaiting(octo, { owner, repo })
      .then((found) => {
        noteWaitingCount(key, found);
        if (!left) setCount(found);
      })
      .catch((error) => console.warn("Couldn't check for changes:", error));
    return () => {
      left = true;
    };
  }, [octo, key, isOwn]);

  return count;
}
