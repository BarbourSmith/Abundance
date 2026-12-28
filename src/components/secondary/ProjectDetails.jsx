import React from "react";
import ReactMarkdown from "react-markdown";
import { Link } from "react-router-dom";
import { useContributorCount } from "../../hooks/useContributorCount.js";
import { useOriginalProject } from "../../hooks/useOriginalProject.js";
import {
  convertToDisplayName,
  parseIndexDate,
} from "../../js/projectNameUtils.js";
import { likeScore } from "../../js/likeScore.js";
import { rankingCategory, rankingColor } from "../../js/ranking.js";
import MenuIcon from "../icons/MenuIcons.jsx";
import TagSwitches from "./TagSwitches.jsx";

/** "Edited yesterday, created December 6, 2026", or as much as is known. */
export function projectDates({ dateModified, dateCreated }, now = new Date()) {
  const inFull = (date) =>
    date.toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  const edited = parseIndexDate(dateModified);
  const created = parseIndexDate(dateCreated);
  const midnight = (date) => new Date(date).setHours(0, 0, 0, 0);
  const daysAgo =
    edited && Math.round((midnight(now) - midnight(edited)) / 86400000);
  const when =
    daysAgo === 0
      ? "today"
      : daysAgo === 1
        ? "yesterday"
        : edited && inFull(edited);
  const text = [
    edited && `edited ${when}`,
    created && `created ${inFull(created)}`,
  ]
    .filter(Boolean)
    .join(", ");
  return text && text[0].toUpperCase() + text.slice(1);
}

/** A number or a word beside an icon that says what it is when pointed at or tapped. */
function Stat({ icon, label, value, color }) {
  return (
    <button
      type="button"
      className={`run-stat${color ? " is-filled" : ""}`}
      style={{ color }}
      data-tip={label}
      aria-label={`${label}: ${value}`}
    >
      <MenuIcon name={icon} size={16} />
      <b>{value}</b>
    </button>
  );
}

/**
 * What a project is: who made it and when, what it's a copy of, and how it's
 * liked and used.
 * @prop {string} owner, repoName
 * @prop {object} [node] - Its record in the project index, once loaded
 * @prop {number} likesSince - Likes added or taken back on this page, which
 *   the index doesn't count until later
 * @prop {number|null} people - How many have worked on it
 * @prop {{owner: string, repoName: string}|null} original
 */
export function ProjectFacts({
  owner,
  repoName,
  node,
  likesSince = 0,
  people,
  original,
}) {
  const rating = Number(node?.ranking) || 0;
  const stats = [
    node && {
      icon: "heart",
      label: "Likes",
      value: Math.max(0, likeScore(node) + likesSince),
      color: "var(--abundance-color-danger)",
    },
    node && {
      icon: "star",
      label: "How much other projects use it",
      value: rankingCategory(rating),
      color: rankingColor(rating),
    },
    people && {
      icon: "users",
      label: "People who worked on it",
      value: people,
    },
  ].filter(Boolean);
  const dates = node && projectDates(node);

  return (
    <>
      <h2>{convertToDisplayName(node?.repoName || repoName)}</h2>
      <p className="run-details-by">by {node?.owner || owner}</p>
      {dates && <p className="run-details-by">{dates}</p>}
      {original && (
        <p className="run-details-by run-details-original">
          <MenuIcon name="branch" size={14} />
          <span>
            Copied from{" "}
            <Link to={`/run/${original.owner}/${original.repoName}`}>
              {convertToDisplayName(original.repoName)}
            </Link>{" "}
            by {original.owner}
          </span>
        </p>
      )}
      {node?.description && (
        <div className="run-details-text">
          <ReactMarkdown>{node.description}</ReactMarkdown>
        </div>
      )}
      {stats.length > 0 && (
        <div className="run-stats">
          {stats.map((stat) => (
            <Stat key={stat.icon} {...stat} />
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Run mode's "See it": what the project is, and which of its parts to show.
 * @prop {object} projectTags - From useProjectTags
 * The others are ProjectFacts'.
 */
export default function ProjectDetails({ projectTags, ...project }) {
  const { node } = project;
  const people = useContributorCount(node?.owner, node?.repoName);
  const original = useOriginalProject(node?.owner, node?.repoName);
  return (
    <div className="run-details">
      <ProjectFacts {...project} {...{ people, original }} />
      <TagSwitches projectTags={projectTags} />
    </div>
  );
}
