import { useEffect, useState } from "react";
import GlobalVariables from "../js/globalvariables.js";
import { findWaiting } from "../js/collaboration.js";
import { getGitHubRateLimitReset } from "../js/githubRateLimit.js";

const MAX_AGE_MS = 60 * 1000;
const NOTHING = { count: 0, requests: [] };
const found = new Map(); // "owner/repo" -> { waiting, at }

/** Remember what waits in a project, for the editor to show. */
export const noteWaiting = (key, waiting) =>
  found.set(key, { waiting, at: Date.now() });

/**
 * What waits in the open project's Collaborate tab, once known: how many
 * things, and the pull requests among them. Only for the user's own project.
 * @returns {{key: string, count: number, requests: object[]}}
 */
export default function useWaiting(octo) {
  const { owner, repoName: repo } = GlobalVariables.currentAWSnode ?? {};
  const key = `${owner}/${repo}`;
  const isOwn = !!owner && owner === GlobalVariables.currentUser;
  const [state, setState] = useState({ key, waiting: null });

  useEffect(() => {
    const known = found.get(key);
    setState({ key, waiting: known?.waiting });
    if (!octo || !isOwn) return undefined;
    if (known && Date.now() - known.at < MAX_AGE_MS) return undefined;
    // Leave the account's remaining requests for loading and saving
    if (getGitHubRateLimitReset(true)) return undefined;
    let left = false;
    findWaiting(octo, { owner, repo })
      .then((waiting) => {
        noteWaiting(key, waiting);
        if (!left) setState({ key, waiting });
      })
      .catch((error) => console.warn("Couldn't check for changes:", error));
    return () => {
      left = true;
    };
  }, [octo, key, isOwn]);

  const waiting = (state.key === key && isOwn && state.waiting) || NOTHING;
  return { key, ...waiting };
}
