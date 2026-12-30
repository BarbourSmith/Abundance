import { useEffect, useState } from "react";
import { getSignedInOctokit } from "../js/githubClient.js";
import { countContributors } from "./useContributorCount.js";

// By "owner/repo", so pointing at a project again doesn't ask again
const answers = new Map();

async function ask(octokit, owner, repo) {
  const [project, people] = await Promise.all([
    octokit.request("GET /repos/{owner}/{repo}", { owner, repo }),
    // Worth showing the rest without it
    countContributors(octokit, owner, repo).catch(() => null),
  ]);
  const parent = project.data.parent;
  return {
    original: parent
      ? { owner: parent.owner.login, repoName: parent.name }
      : null,
    people,
  };
}

/**
 * What the project index doesn't say about a project that isn't open: what
 * it's a copy of, and how many people have changed it. Only asked for people
 * who are signed in: GitHub allows others few requests, and they need those
 * to open projects.
 * @returns {{original: {owner: string, repoName: string}|null,
 *   people: number|null}} Both null until they're known
 */
export function useProjectOnGitHub(owner, repoName) {
  const key = `${owner}/${repoName}`;
  const [answer, setAnswer] = useState({ original: null, people: null });

  useEffect(() => {
    const octokit = getSignedInOctokit();
    if (!octokit) return;
    let cancelled = false;
    if (!answers.has(key)) answers.set(key, ask(octokit, owner, repoName));
    answers.get(key).then(
      (known) => !cancelled && setAnswer(known),
      (err) => {
        answers.delete(key);
        console.warn("Couldn't look up the project on GitHub:", err);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  return answer;
}
