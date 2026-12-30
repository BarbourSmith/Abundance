import { useEffect } from "react";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../../contexts/index.js";
import GlobalVariables from "../../js/globalvariables.js";
import { sameRepo } from "../../js/pullRequestSync.js";

/**
 * Where a link to the pull request page there used to be goes: Collaborate for
 * the user's own projects, or else the pull request on GitHub, or the project.
 * @param {object} repos - baseOwner, baseRepo, headOwner and headRepo
 * @param {URLSearchParams} asked - The link's query
 * @param {string|null} user
 * @returns {string}
 */
export function pullLinkTarget(repos, asked, user) {
  const { baseOwner, baseRepo, headOwner, headRepo } = repos;
  const isUsers = (owner) =>
    !!user && owner.toLowerCase() === user.toLowerCase();
  const collaborate = (owner, repo, params) => {
    const query = new URLSearchParams(
      Object.entries(params).filter(([, value]) => value),
    ).toString();
    return `/collaborate/${owner}/${repo}${query ? `?${query}` : ""}`;
  };
  // It goes into an address, so only as a number
  const request = Number(asked.get("pull_number")) || null;
  const branch = asked.get("head");
  if (isUsers(baseOwner)) {
    return collaborate(baseOwner, baseRepo, {
      branch: sameRepo(repos) ? branch : null,
      request,
    });
  }
  if (isUsers(headOwner)) return collaborate(headOwner, headRepo, { branch });
  return request
    ? `https://github.com/${encodeURIComponent(baseOwner)}/${encodeURIComponent(baseRepo)}/pull/${request}`
    : `/run/${baseOwner}/${baseRepo}`;
}

export default function PullLink() {
  const { authorizedUserOcto, isRestoringSession } = useAuth();
  const repos = useParams();
  const [asked] = useSearchParams();
  const isWaiting = isRestoringSession && !authorizedUserOcto;
  const target = isWaiting
    ? null
    : pullLinkTarget(
        repos,
        asked,
        authorizedUserOcto ? GlobalVariables.currentUser : null,
      );
  const isOnGitHub = target?.startsWith("https:");
  useEffect(() => {
    if (isOnGitHub) window.location.replace(target);
  }, [isOnGitHub, target]);
  return target && !isOnGitHub ? <Navigate to={target} replace /> : null;
}
