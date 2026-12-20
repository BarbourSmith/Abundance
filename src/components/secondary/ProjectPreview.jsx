import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LikeScore, ProjectThumbnail } from "./ProjectCard.jsx";
import {
  convertToDisplayName,
  parseIndexDate,
} from "../../js/projectNameUtils.js";

// Long enough to cross other projects on the way to the panel
const HOVER_DELAY = 150;

const noHandlers = () => ({});
const PreviewContext = createContext(noHandlers);

/** Returns a function giving the props that make an element preview a project. */
export const useProjectPreview = () => useContext(PreviewContext);

/**
 * A project list with a panel on the right about the last project pointed at.
 * The panel's state stays here, so pointing at a project doesn't redraw the list.
 */
export function ListWithPreview({ children }) {
  const [node, setNode] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const previewProps = useMemo(() => {
    const cancel = () => clearTimeout(timer.current);
    return (project) => ({
      onMouseEnter: () => {
        cancel();
        timer.current = setTimeout(() => setNode(project), HOVER_DELAY);
      },
      onMouseLeave: cancel,
      onFocus: () => {
        cancel();
        setNode(project);
      },
    });
  }, []);

  return (
    <PreviewContext.Provider value={previewProps}>
      <div className="list-with-preview">
        <div className="list-column">{children}</div>
        <aside className="project-preview" aria-label="Project preview">
          {node ? (
            <ProjectDetails
              key={`${node.owner}/${node.repoName}`}
              node={node}
            />
          ) : (
            <p className="project-preview-empty">
              Point at a project to see more about it.
            </p>
          )}
        </aside>
      </div>
    </PreviewContext.Provider>
  );
}

function ProjectDetails({ node }) {
  const item = useMemo(
    () => ({ owner: node.owner, repoName: node.repoName, node }),
    [node],
  );
  const dates = [
    ["Created", parseIndexDate(node.dateCreated)],
    ["Edited", parseIndexDate(node.dateModified)],
  ].filter(([, date]) => date);
  const tags = node.topics ?? [];
  return (
    <>
      <div className="project-preview-image">
        <ProjectThumbnail item={item} />
      </div>
      <h2>{convertToDisplayName(node.repoName)}</h2>
      <p className="project-preview-owner">by {node.owner}</p>
      <p className="project-preview-owner project-preview-counts">
        <LikeScore node={node} />
        {node.ranking > 0 && (
          <span title="What sorting by Most Used goes by">
            ★ {node.ranking}
          </span>
        )}
      </p>
      <p>{node.description || "No description"}</p>
      {tags.length > 0 && (
        <div>
          {tags.map((tag) => (
            <span key={tag} className="bubble-tag">
              {tag}
            </span>
          ))}
        </div>
      )}
      {dates.map(([label, date]) => (
        <p key={label} className="project-preview-owner">
          {label} {date.toLocaleDateString()}
        </p>
      ))}
    </>
  );
}
