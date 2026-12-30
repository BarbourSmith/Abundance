import React from "react";
import GlobalVariables from "../../js/globalvariables.js";
import MenuIcon from "../icons/MenuIcons.jsx";
import { LikeScore, PullRequestBadge } from "./ProjectCard.jsx";
import {
  convertToDisplayName,
  shortIndexDate,
} from "../../js/projectNameUtils.js";
import "../../styles/ProjectList.css";

/** Who a project was copied from, or "" if it wasn't. */
function copiedFrom({ parentRepo }) {
  if (!parentRepo) return "";
  const [owner, repo] = String(parentRepo).split("/");
  return repo ? owner : "another project";
}

/**
 * The projects as a list: a row each, under headings that sort them.
 * @prop {string} orderType - How they are sorted, as in the Sort by menu
 * @prop {(order: string) => void} onSort
 * @prop {boolean} showCreator - Not in My projects, where it's always you
 */
export function ProjectList({ orderType, onSort, showCreator, children }) {
  const heading = (order, label, className = "") => (
    <button
      type="button"
      className={className}
      aria-pressed={orderType === order}
      title={`Sort by ${label.toLowerCase()}`}
      onClick={() => onSort(order)}
    >
      {label}
      {orderType === order && <MenuIcon name="arrowUp" size={12} />}
    </button>
  );
  return (
    <div className="project-rows">
      <div
        className={`project-row project-row-headings${showCreator ? " has-creator" : ""}`}
      >
        <span />
        {heading("byName", "Name", "is-ascending")}
        {showCreator &&
          heading("byOwnerName", "Made by", "is-ascending project-row-creator")}
        <span className="project-row-tags">Tags</span>
        {orderType === "byDateCreated"
          ? heading("byDateCreated", "Created")
          : heading("byDateModified", "Edited")}
        {heading("byLikes", "Likes", "project-row-likes")}
      </div>
      {children}
    </div>
  );
}

/**
 * One project in the list.
 * @prop {React.ReactNode} picture
 * @prop {number} openRequests - How many pull requests to mark it with
 */
export function ProjectRow({
  node,
  picture,
  openRequests,
  orderType,
  showCreator,
  onNotFound,
  onMenu,
}) {
  const from = copiedFrom(node);
  const tags = (node.topics ?? []).filter((tag) => tag !== "abundance-tool");
  const name = convertToDisplayName(node.repoName);
  return (
    <div
      className={`project-row${showCreator ? " has-creator" : ""}${node.notFound ? " project-not-found" : ""}`}
      onClick={(e) => {
        if (node.notFound) onNotFound(e, node);
        else GlobalVariables.currentAWSnode = node;
      }}
      onContextMenu={(e) => onMenu(e, node)}
    >
      <span className="project-row-picture">{picture}</span>
      <span className="project-row-about">
        <span className="project-row-title">
          <span className="project-row-name" title={name}>
            {name}
          </span>
          <PullRequestBadge count={openRequests} />
        </span>
        {from && (
          <span className="project-row-from">
            <MenuIcon name="branch" size={12} />
            <span>Copied from {from}</span>
          </span>
        )}
      </span>
      {showCreator && (
        <span className="project-row-creator" title={node.owner}>
          {node.owner}
        </span>
      )}
      <span className="project-row-tags">
        {tags.slice(0, 2).map((tag) => (
          <span key={tag} className="bubble-tag">
            {tag}
          </span>
        ))}
      </span>
      <span className="project-row-date">
        {shortIndexDate(
          orderType === "byDateCreated" ? node.dateCreated : node.dateModified,
        )}
      </span>
      <span className="project-row-likes">
        <LikeScore node={node} />
      </span>
    </div>
  );
}
