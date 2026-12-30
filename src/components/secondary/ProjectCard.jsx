import React, { useMemo, useState } from "react";
import MenuIcon from "../icons/MenuIcons.jsx";
import { openLabel } from "../../js/openPullRequests.js";
import { featuredImageUrl } from "../../js/featuredModels.js";
import { likeScore } from "../../js/likeScore.js";
import "../../styles/ProjectCard.css";

/** A project's likes and copies as one number, shown beside a heart. */
export function LikeScore({ node }) {
  const likes = likeScore(node);
  if (likes < 1) return null;
  return (
    <span className="project-card-likes" title="Likes">
      <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
      </svg>
      <span className="project-card-sr-only">Likes: </span>
      {likes}
    </span>
  );
}

/** Marks a project with open pull requests, and says how many. */
export function PullRequestBadge({ count }) {
  if (!count) return null;
  return (
    <span className="project-card-requests" title={openLabel(count)}>
      <MenuIcon name="pullRequest" size={12} />
      <span aria-hidden="true">{count}</span>
      <span className="project-card-sr-only">{openLabel(count)}</span>
    </span>
  );
}

/**
 * Image addresses to try for a project's thumbnail, in order. Many feed records
 * still point at a "master" branch that no longer exists, so the current
 * branch's project.png and the older project.svg are tried too.
 */
function thumbnailCandidates({ owner, repoName, node }) {
  const main = `https://raw.githubusercontent.com/${owner}/${repoName}/main`;
  return [
    ...new Set(
      [
        node?.pngURL,
        featuredImageUrl({ owner, repoName }),
        node?.svgURL,
        `${main}/project.svg`,
      ].filter(Boolean),
    ),
  ];
}

/**
 * A project thumbnail that tries thumbnailCandidates in turn. If none load it
 * calls onGone and says there's no picture.
 * @prop {{ owner: string, repoName: string, node: object? }} item
 */
export function ProjectThumbnail({ item, onGone }) {
  const candidates = useMemo(() => thumbnailCandidates(item), [item]);
  const [attempt, setAttempt] = useState(0);
  if (attempt >= candidates.length) {
    return <span className="project-card-no-picture">No picture yet</span>;
  }
  return (
    <img
      src={candidates[attempt]}
      alt=""
      loading="lazy"
      onError={() => {
        if (attempt + 1 >= candidates.length) onGone?.();
        setAttempt(attempt + 1);
      }}
    />
  );
}

/**
 * What's inside a card, wherever projects are listed: the picture, the name,
 * and a quiet line under it. The link or button around it is `.project-card`.
 * @prop {ReactNode} picture
 * @prop {string} detail - Who made it, or when it was edited
 * @prop {object?} node - The project's record, for its likes
 * @prop {boolean} isFork - Marks the picture
 * @prop {number} openRequests - How many pull requests to mark it with
 * @prop {boolean} compact - Leaves out the quiet line (in an .is-compact grid)
 */
export default function ProjectCard({
  picture,
  name,
  detail,
  node,
  isFork,
  openRequests,
  compact,
}) {
  return (
    <>
      <span className="project-card-picture">
        {picture}
        {isFork && (
          <span className="project-card-fork" title="Made from another project">
            <MenuIcon name="branch" size={13} />
          </span>
        )}
        <PullRequestBadge count={openRequests} />
      </span>
      <span className="project-card-name" title={name}>
        {name}
      </span>
      {!compact && (
        <span className="project-card-detail">
          <span>{detail}</span>
          <LikeScore node={node} />
        </span>
      )}
    </>
  );
}
