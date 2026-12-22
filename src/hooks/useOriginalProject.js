import { useEffect, useState } from "react";
import GlobalVariables from "../js/globalvariables.js";

/** What a project was copied from, once GitHub's answer about it is in. */
function readOriginal(owner, repoName) {
  const repo = GlobalVariables.currentRepo;
  const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();
  // It can still be the last project's
  const isThisProject =
    repo &&
    same(repo.owner?.login, owner) &&
    // The name it was opened by, which GitHub may have a newer one for
    (same(GlobalVariables.currentRepoName, repoName) ||
      same(repo.name, repoName));
  return isThisProject && repo.parent
    ? { owner: repo.parent.owner.login, repoName: repo.parent.name }
    : null;
}

/**
 * The project another one is a copy (a GitHub fork) of. It comes from GitHub,
 * as anyone can write the project index's parentRepo field.
 * @param {string} [owner]
 * @param {string} [repoName]
 * @returns {{owner: string, repoName: string}|null} null if it isn't a copy,
 *   or that isn't known yet
 */
export function useOriginalProject(owner, repoName) {
  const [original, setOriginal] = useState(null);

  useEffect(() => {
    const update = () => setOriginal(readOriginal(owner, repoName));
    update();
    window.addEventListener("project-repo-loaded", update);
    return () => window.removeEventListener("project-repo-loaded", update);
  }, [owner, repoName]);

  return original;
}
