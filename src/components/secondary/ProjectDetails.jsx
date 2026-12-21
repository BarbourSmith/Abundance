import React from "react";
import ReactMarkdown from "react-markdown";
import { useContributorCount } from "../../hooks/useContributorCount.js";
import { partOfTag } from "../../utils/geometryFilterByTags.js";
import {
  convertToDisplayName,
  parseIndexDate,
} from "../../js/projectNameUtils.js";
import MenuIcon from "../icons/MenuIcons.jsx";

// From here up, a project's rating says other projects use it. Most finished
// projects are at 1, which would read as a bad review.
const LOWEST_SHOWN_RATING = 2;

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

/** A number under an icon that says what it is when pointed at or tapped. */
function Stat({ icon, label, value }) {
  return (
    <button
      type="button"
      className="run-stat"
      data-tip={label}
      aria-label={`${label}: ${value}`}
    >
      <MenuIcon name={icon} size={20} />
      <b>{value}</b>
    </button>
  );
}

/**
 * Run mode's "See it": what the project is, who made it and when, how it's
 * liked and used, and which of its parts to show.
 * @prop {string} owner, repoName - The project in the page's address
 * @prop {object} [node] - Its record in the project index, once loaded
 * @prop {number} likesSince - Likes added or taken back on this page, which
 *   the index doesn't count until later
 * @prop {object} projectTags - From useProjectTags
 */
export default function ProjectDetails({
  owner,
  repoName,
  node,
  likesSince = 0,
  projectTags: { tags, activeTags, showTag },
}) {
  const people = useContributorCount(node?.owner, node?.repoName);
  const rating = Number(node?.ranking) || 0;
  const stats = [
    ["heart", "Likes", Math.max(0, (Number(node?.likes) || 0) + likesSince)],
    ["branch", "Copies made", Number(node?.forks) || 0],
    ["users", "People who worked on it", people],
    [
      "star",
      "How much other projects use it, from 1 to 5",
      rating >= LOWEST_SHOWN_RATING && `${rating}/5`,
    ],
  ].filter(([, , value]) => value);
  const dates = node && projectDates(node);
  const isPart = (tag) => partOfTag(tag) !== null;
  const groups = [
    ["Materials and tags", tags.filter((tag) => !isPart(tag))],
    ["Parts", tags.filter(isPart)],
  ].filter(([, shown]) => shown.length > 0);

  return (
    <div className="run-details">
      <h2>{convertToDisplayName(node?.repoName || repoName)}</h2>
      <p className="run-details-by">by {node?.owner || owner}</p>
      {dates && <p className="run-details-by">{dates}</p>}
      {node?.description && (
        <div className="run-details-text">
          <ReactMarkdown>{node.description}</ReactMarkdown>
        </div>
      )}
      {stats.length > 0 && (
        <div className="run-stats">
          {stats.map(([icon, label, value]) => (
            <Stat key={icon} {...{ icon, label, value }} />
          ))}
        </div>
      )}
      {tags.length > 0 && (
        <section className="run-shown-tags">
          <h3>Show in the model</h3>
          {groups.map(([title, shown]) => (
            <fieldset key={title}>
              <legend>{title}</legend>
              {shown.map((tag) => (
                <label key={tag}>
                  <input
                    type="checkbox"
                    checked={activeTags.has(tag)}
                    onChange={(event) => showTag(tag, event.target.checked)}
                  />
                  {partOfTag(tag) ?? tag}
                </label>
              ))}
            </fieldset>
          ))}
        </section>
      )}
    </div>
  );
}
