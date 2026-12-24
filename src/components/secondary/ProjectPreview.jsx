import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useProjectOnGitHub } from "../../hooks/useProjectOnGitHub.js";
import { ProjectThumbnail } from "./ProjectCard.jsx";
import { ProjectFacts } from "./ProjectDetails.jsx";
import "../../styles/RunPanel.css";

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
            <PreviewedProject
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

function PreviewedProject({ node }) {
  const { owner, repoName } = node;
  const item = useMemo(() => ({ owner, repoName, node }), [node]);
  const { people, original } = useProjectOnGitHub(owner, repoName);
  const tags = node.topics ?? [];
  return (
    <div className="run-details">
      <div className="project-preview-image">
        <ProjectThumbnail item={item} />
      </div>
      <ProjectFacts {...{ owner, repoName, node, people, original }} />
      {tags.length > 0 && (
        <div>
          {tags.map((tag) => (
            <span key={tag} className="bubble-tag">
              {tag}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
