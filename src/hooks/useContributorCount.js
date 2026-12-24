import { useEffect, useState } from "react";
import { getSignedInOctokit, Octokit } from "../js/githubClient.js";

/** @returns {Promise<number|null>} null if GitHub doesn't say */
export async function countContributors(octokit, owner, repo) {
  const { data } = await octokit.request(
    "GET /repos/{owner}/{repo}/contributors",
    { owner, repo, per_page: 100 },
  );
  if (!Array.isArray(data)) return null;
  return data.filter(({ type }) => type !== "Bot").length;
}

/**
 * How many people have changed a project, from its history on GitHub.
 * @param {string} [owner]
 * @param {string} [repoName]
 * @returns {number|null} null until it's known, or if GitHub doesn't say
 */
export function useContributorCount(owner, repoName) {
  const [count, setCount] = useState(null);

  useEffect(() => {
    setCount(null);
    if (!owner || !repoName) return;
    let cancelled = false;
    const octokit = getSignedInOctokit() ?? new Octokit();
    countContributors(octokit, owner, repoName)
      .then((people) => {
        if (!cancelled) setCount(people);
      })
      .catch((err) => {
        console.warn("Couldn't count who worked on the project:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [owner, repoName]);

  return count;
}
