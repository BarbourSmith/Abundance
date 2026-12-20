import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import FeaturedModelViewer from "../render/FeaturedModelViewer.jsx";
import { featuredImageUrl, featuredModelUrl } from "../../js/featuredModels.js";
import {
  SPOTLIGHT_PROJECTS,
  buildShelves,
  displayName,
  weeklySpotlightIndex,
} from "../../js/featuredShelves.js";
import ProjectCard, {
  LikeScore,
  ProjectThumbnail,
} from "../secondary/ProjectCard.jsx";
import {
  ListWithPreview,
  useProjectPreview,
} from "../secondary/ProjectPreview.jsx";
import "../../styles/featured.css";

const runPath = ({ owner, repoName }) => `/run/${owner}/${repoName}`;

/** The week's spotlight: a rotating 3D model with the project's details. */
function Spotlight({ nodesByKey }) {
  const navigate = useNavigate();
  const [index, setIndex] = useState(weeklySpotlightIndex);
  const project = SPOTLIGHT_PROJECTS[index];
  const node = nodesByKey.get(`${project.owner}/${project.repoName}`);
  const name = displayName(project.repoName);

  return (
    <section className="featured-banner" aria-label="Project of the week">
      <div className="featured-banner-model">
        <FeaturedModelViewer
          url={featuredModelUrl(project)}
          fallbackImage={featuredImageUrl(project)}
          alt={`Rotating 3D model of ${name}`}
        />
      </div>
      <div className="featured-banner-info">
        <h2>{name}</h2>
        <p className="featured-owner">by {project.owner}</p>
        {node?.description ? <p>{node.description}</p> : null}
        <LikeScore node={node} />
        <div className="featured-actions">
          <button
            type="button"
            className="featured-button featured-button-primary"
            onClick={() => navigate(runPath(project))}
          >
            Open project
          </button>
          <button
            type="button"
            className="featured-button featured-button-outline"
            onClick={() => setIndex((index + 1) % SPOTLIGHT_PROJECTS.length)}
          >
            Show another
          </button>
        </div>
      </div>
    </section>
  );
}

/** One project on a shelf. Calls onGone if none of its thumbnails load. */
function ShelfCard({ item, onGone }) {
  const navigate = useNavigate();
  const previewProps = useProjectPreview();
  const [gone, setGone] = useState(false);
  if (gone) return null;

  return (
    <li>
      <button
        type="button"
        className="project-card"
        onClick={() => navigate(runPath(item))}
        {...previewProps(item.node ?? item)}
      >
        <ProjectCard
          picture={
            <ProjectThumbnail
              item={item}
              onGone={() => {
                setGone(true);
                onGone();
              }}
            />
          }
          name={displayName(item.repoName)}
          detail={item.owner}
          node={item.node}
        />
      </button>
    </li>
  );
}

/** A themed row of projects. Hidden once none of its cards can show. */
function Shelf({ shelf }) {
  const [gone, setGone] = useState(() => new Set());
  if (gone.size >= shelf.items.length) return null;
  return (
    <section className="featured-shelf" aria-labelledby={`shelf-${shelf.id}`}>
      <h3 id={`shelf-${shelf.id}`}>{shelf.title}</h3>
      <ul className="project-card-grid">
        {shelf.items.map((item) => {
          const key = `${item.owner}/${item.repoName}`;
          return (
            <ShelfCard
              key={key}
              item={item}
              onGone={() => setGone((prev) => new Set(prev).add(key))}
            />
          );
        })}
      </ul>
    </section>
  );
}

/**
 * The Featured tab: a spotlight project, then themed shelves of projects.
 * Uses the projects the tab already loads from the featured feed.
 *
 * @param {object[]} featured - Projects from the featured feed
 */
export default function FeaturedShowcase({ featured }) {
  const shelves = useMemo(() => buildShelves(featured), [featured]);
  const nodesByKey = useMemo(
    () =>
      new Map(featured.map((node) => [`${node.owner}/${node.repoName}`, node])),
    [featured],
  );

  return (
    <div className="featured-showcase">
      <Spotlight nodesByKey={nodesByKey} />
      <ListWithPreview>
        {shelves.map((shelf) => (
          <Shelf key={shelf.id} shelf={shelf} />
        ))}
      </ListWithPreview>
    </div>
  );
}
