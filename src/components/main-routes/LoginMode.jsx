import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useMemo,
} from "react";
import GlobalVariables from "../../js/globalvariables.js";
import { Link } from "react-router-dom";
import globalvariables from "../../js/globalvariables.js";
import SigningIn from "../secondary/SigningIn.jsx";
import NewProjectPopUp from "../secondary/NewProjectPopUp.jsx";
import { useQuery } from "react-query";
import useDebounce from "../../hooks/useDebounce.js";
import { useNavigate } from "react-router-dom";
import { useLocation } from "react-router-dom";
import {
  useAuth,
  useAppState,
  useBrowseSettings,
} from "../../contexts/index.js";
import { useTutorial } from "../../tutorial/TutorialManager";
import { useProject } from "../../contexts/index.js";
import { licenses } from "../../js/licenseOptions.js";
import RenderProgressBar from "../secondary/RenderProgressBar.jsx";
import {
  ListWithPreview,
  useProjectPreview,
} from "../secondary/ProjectPreview.jsx";
import ProjectTabs from "../secondary/ProjectTabs.jsx";
import ProjectsTopBar from "../secondary/ProjectsTopBar.jsx";
import ProjectNameDialog from "../secondary/ProjectNameDialog.jsx";
import ProjectNotFoundDialog from "../secondary/ProjectNotFoundDialog.jsx";
import {
  convertToDisplayName,
  convertToGithubName,
  parseIndexDate,
} from "../../js/projectNameUtils.js";
import GettingStartedShowcase from "./GettingStartedShowcase.jsx";
import {
  AI_AGENT_START,
  TUTORIALS,
  VIDEOS,
} from "../../js/gettingStartedItems.js";
import FAQDisplay from "./FAQDisplay.jsx";
import PRNotificationIcon from "../secondary/PRNotificationIcon.jsx";
import InitialLog from "./InitialLog.jsx";
import FeaturedShowcase from "./FeaturedShowcase.jsx";
import ProjectCard, {
  ProjectThumbnail,
  PullRequestBadge,
} from "../secondary/ProjectCard.jsx";
import { displayName } from "../../js/featuredShelves.js";
import {
  listOpenPullRequests,
  withOpenPullRequests,
} from "../../js/openPullRequests.js";
import { githubAuthHeaders } from "../../js/indexApi.js";
import { clearPendingOAuth } from "../../js/oauthState.js";
import {
  getThumbnailUrl,
  markImageFailed,
  resolveThumbnailSrc,
} from "./thumbnailUrls.js";

import "../../styles/LoginMode.css";
/**
 * Get color for ranking star based on value
 * 0 = grey, 3 = yellow, 5 = green with gradient between
 */
const getRankingColor = (ranking) => {
  if (!ranking || ranking === 0) return "#999999"; // grey
  if (ranking >= 5) return "#22c55e"; // green
  if (ranking >= 4) return "#84cc16"; // lime
  if (ranking >= 3) return "#eab308"; // yellow
  if (ranking >= 2) return "#f97316"; // orange
  return "#ef4444"; // red
};

/**
 * adds individual projects after API call
 */
/** The loaded projects that the filters let through. */
function visibleProjects(projectsLoaded, filters) {
  let nodes = projectsLoaded ? projectsLoaded["repos"] : [];
  // Defensive check: ensure nodes is always an array, even if the API returns an unexpected structure
  if (!Array.isArray(nodes)) {
    nodes = [];
  }

  // Apply fork filter
  if (!filters.showForks) {
    // filter out forks
    nodes = nodes.filter((node) => node.parentRepo === null);
  }

  // Apply filters
  const hasActiveFilters =
    filters.users.size > 0 || filters.tags.size > 0 || filters.years.size > 0;

  if (hasActiveFilters) {
    nodes = nodes.filter((node) => {
      // User filter
      if (filters.users.size > 0 && !filters.users.has(node.owner)) {
        return false;
      }

      // Tag filter
      if (filters.tags.size > 0) {
        const hasMatchingTag =
          node.topics && node.topics.some((tag) => filters.tags.has(tag));
        if (!hasMatchingTag) {
          return false;
        }
      }

      // Year filter
      if (filters.years.size > 0) {
        const projectYear = new Date(node.dateCreated).getFullYear();
        if (!filters.years.has(projectYear)) {
          return false;
        }
      }

      return true;
    });
  }

  return nodes;
}

/** How the projects are shown and sorted. */
const ListControls = ({
  projectToShow,
  projectsLoaded,
  refreshPullRequests,
}) => {
  const { updateBrowseType, orderTypeFor, updateOrderType } =
    useBrowseSettings();
  return (
    <div className="sorting-button-div">
      <button
        className="list-thumb-button"
        key="list-filter-button"
        onClick={() => updateBrowseType("list")}
      >
        <img
          src={import.meta.env.VITE_APP_PATH_FOR_PICS + "/imgs/list.svg"}
          alt="list_search"
          className="browse-icon"
        />
      </button>
      <button
        className="list-thumb-button"
        key="thumb-filter-button"
        onClick={() => updateBrowseType("thumb")}
      >
        <img
          src={import.meta.env.VITE_APP_PATH_FOR_PICS + "/imgs/thumbnail.svg"}
          alt="thumb_search"
          className="browse-icon"
        />
      </button>
      <label htmlFor="order-by" className="order-label">
        <select
          className="order-dropdown"
          id="order-by"
          value={orderTypeFor(projectToShow)}
          onChange={(e) => updateOrderType(projectToShow, e.target.value)}
        >
          <option key={"name_order"} value={"byName"}>
            Name
          </option>
          <option key={"forks_order"} value={"byForks"}>
            Forks
          </option>
          <option key={"stars_order"} value={"byStars"}>
            Most Used
          </option>
          <option key={"owner_order"} value={"byOwnerName"}>
            Creator
          </option>
          <option key={"date_order"} value={"byDateCreated"}>
            Date Created
          </option>
          <option key={"dateModified_order"} value={"byDateModified"}>
            Date Modified
          </option>
          <option key={"likes_order"} value={"byLikes"}>
            Most Liked
          </option>
        </select>
      </label>
      {projectToShow === "owned" && (
        <PRNotificationIcon
          allProjects={projectsLoaded?.repos}
          onRefresh={refreshPullRequests}
        />
      )}
    </div>
  );
};

const AddProject = ({
  projectsLoaded,
  authorizedUserOcto,
  projectToShow,
  isLoading,
  allRepos,
  setAllReposVisibleCount,
}) => {
  const [svgCacheBuster, setSvgCacheBuster] = useState(Date.now());
  const [failedImages, setFailedImages] = useState(new Set());
  const { browseType, orderTypeFor, filters } = useBrowseSettings();
  const nodes = visibleProjects(projectsLoaded, filters);

  // Featured: a spotlight and themed shelves instead of the sortable list
  if (projectToShow === "featured") {
    return (
      <div className="projects-and-filters-container">
        <div className="project-items-wrapper">
          <FeaturedShowcase featured={nodes} />
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="projects-and-filters-container">
        <div className="project-items-wrapper">
          {nodes.length > 0 ? (
            <ProjectDiv
              {...{
                nodes,
                browseType,
                orderType: orderTypeFor(projectToShow),
                authorizedUserOcto,
                svgCacheBuster,
                failedImages,
                setFailedImages,
                projectToShow,
              }}
            />
          ) : (
            <p>No projects match your search</p>
          )}
          {projectToShow === "all" &&
            !isLoading &&
            allRepos?.repos?.length > (projectsLoaded?.repos?.length || 0) && (
              <div className="load-more-row">
                <button
                  onClick={() => setAllReposVisibleCount((prev) => prev + 300)}
                  className="login-button login-button-outline"
                >
                  Load more projects
                </button>
              </div>
            )}
        </div>
      </div>
    </>
  );
};

/** How many pull requests wait for the user in one of their projects. */
const openRequestsIn = (node) =>
  node.owner === GlobalVariables.currentUser
    ? (node.pullRequests?.length ?? 0)
    : 0;

const ThumbItem = ({
  node,
  src,
  compact,
  onNotFound,
  onMenu,
  onImageError,
}) => {
  return (
    <div
      className={"project-card" + (node.notFound ? " project-not-found" : "")}
      id={node.repoName}
      onClick={(e) => {
        if (node.notFound) {
          onNotFound(e, node);
        } else {
          GlobalVariables.currentAWSnode = node;
        }
      }}
      onContextMenu={(e) => onMenu(e, node)}
    >
      <ProjectCard
        picture={
          src ? (
            <img
              src={src}
              alt=""
              loading="lazy"
              onError={() => onImageError(getThumbnailUrl(node))}
            />
          ) : (
            <ProjectThumbnail
              item={{
                owner: node.owner,
                repoName: node.repoName,
                // Its own address didn't load, so try the others
                node: { ...node, pngURL: null },
              }}
            />
          )
        }
        name={displayName(node.repoName)}
        compact={compact}
        detail={node.owner}
        node={node}
        isFork={Boolean(node.parentRepo)}
        openRequests={openRequestsIn(node)}
      />
    </div>
  );
};

const ListItem = ({ node, onNotFound, onMenu }) => {
  let dateCreated = new Date(node.dateCreated).toDateString(); //converts date to string
  if (dateCreated == "Invalid Date") {
    dateCreated = "Date Created";
  }

  // Get first 3 tags, excluding 'abundance-tool' tag
  const displayTagsArr = node.topics
    ? node.topics.filter((tag) => tag !== "abundance-tool").slice(0, 3)
    : [];

  return (
    <div
      className={`project-list ${node.notFound ? "project-not-found" : ""}`}
      key={node.id}
      id={node.id}
      onClick={(e) => {
        if (node.notFound) {
          onNotFound(e, node);
        } else {
          GlobalVariables.currentAWSnode = node;
        }
      }}
      onContextMenu={(e) => onMenu?.(e, node)} // <-- add right-click handler for list mode
    >
      <p className="project-name-list project-name-marked">
        <span>{convertToDisplayName(node.repoName)}</span>
        <PullRequestBadge count={openRequestsIn(node)} />
      </p>

      <p className="project-name-list">{node.owner}</p>

      <p className="project-name-list">{dateCreated}</p>
      <div
        className={`project-name-list project-tags${displayTagsArr.length ? "" : " project-tags--empty"}`}
      >
        {displayTagsArr.length > 0 ? (
          displayTagsArr.map((tag, idx) => (
            <span key={tag + idx} className="bubble-tag">
              {tag}
            </span>
          ))
        ) : (
          <span>No tags</span>
        )}
      </div>

      <div className="list-stat">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="list-stat-star"
          fill={getRankingColor(node.ranking)}
          width="16"
          height="16"
        >
          <path d="M8 .2l4.9 15.2L0 6h16L3.1 15.4z" />
        </svg>
        <p className="list-stat-value">
          {typeof node.ranking === "number"
            ? node.ranking.toFixed(2)
            : node.ranking}
        </p>
      </div>

      <div className="list-stat list-stat--likes">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="list-stat-heart"
          width="16"
          height="16"
          viewBox="0 0 24 24"
        >
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
        </svg>
        <p className="list-stat-value">
          {typeof node.userRanking === "number"
            ? node.userRanking.toFixed(0)
            : node.userRanking || "0"}
        </p>
      </div>
    </div>
  );
};

/**
 * One project in the list. Memoized, and defined outside ProjectDiv, so one
 * picture failing to load doesn't redraw every card.
 */
const ProjectLinkItem = React.memo(function ProjectLinkItem({
  node,
  browseType,
  ...itemProps
}) {
  const previewProps = useProjectPreview();
  const handleLinkClick = (e) => {
    if (node.notFound) {
      e.preventDefault();
    }
  };

  return (
    <Link
      to={
        node.owner == globalvariables.currentUser
          ? `/${node.owner}/${node.repoName}`
          : `/run/${node.owner}/${node.repoName}`
      }
      onClick={handleLinkClick}
      {...previewProps(node)}
    >
      {browseType == "list" ? (
        <ListItem node={node} {...itemProps} />
      ) : (
        <ThumbItem node={node} {...itemProps} />
      )}
    </Link>
  );
});

export const ProjectDiv = ({
  nodes,
  browseType,
  orderType,
  authorizedUserOcto,
  svgCacheBuster,
  failedImages,
  setFailedImages,
  projectToShow,
}) => {
  const { renameProject } = useProject();
  const { setNotification } = useAppState();
  const navigate = useNavigate();

  const [contextMenu, setContextMenu] = useState({
    visible: false,
    x: 0,
    y: 0,
    node: null,
  });
  const [renameDialog, setRenameDialog] = useState(false);
  const [renamingProject, setRenamingProject] = useState(false);
  const [renameProgress, setRenameProgress] = useState(0);
  const [projectToRename, setProjectToRename] = useState(null);

  // State for not found dialog
  const [notFoundDialog, setNotFoundDialog] = useState(false);
  const [notFoundProject, setNotFoundProject] = useState(null);

  // Handler for clicking on a not-found project
  const handleNotFoundProjectClick = useCallback((event, node) => {
    event.preventDefault();
    setNotFoundProject(node);
    setNotFoundDialog(true);
  }, []);

  // Handler for retrying to load a not-found project
  const handleRetryNotFoundProject = async () => {
    if (!notFoundProject) return;

    // Clear the notFound flag in AWS
    try {
      const apiUpdateUrl =
        "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/update-item";

      await fetch(apiUpdateUrl, {
        method: "POST",
        body: JSON.stringify({
          owner: notFoundProject.owner,
          repoName: notFoundProject.repoName,
          attributeUpdates: {
            notFound: false,
          },
        }),
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      });

      // Update the local node to remove the notFound flag
      notFoundProject.notFound = false;

      // Navigate to the project
      GlobalVariables.currentAWSnode = notFoundProject;
      if (notFoundProject.owner === GlobalVariables.currentUser) {
        navigate(`/${notFoundProject.owner}/${notFoundProject.repoName}`);
      } else {
        navigate(`/run/${notFoundProject.owner}/${notFoundProject.repoName}`);
      }
    } catch (error) {
      console.error("Error clearing notFound flag:", error);
      setNotification("Couldn't open the project. Please try again.");
    }
  };

  // Handler for right-click on a project
  const handleProjectRightClick = useCallback((event, node) => {
    event.preventDefault();
    setContextMenu({ visible: true, x: event.clientX, y: event.clientY, node });
  }, []);

  // Handler for closing the context menu
  const handleCloseContextMenu = () => {
    setContextMenu({ visible: false, x: 0, y: 0, node: null });
  };

  // Handler for menu actions
  const handleMenuAction = (action) => {
    if (!contextMenu.node) return;
    const repoUrl = `https://github.com/${contextMenu.node.owner}/${contextMenu.node.repoName}`;
    if (action === "see") {
      window.open(repoUrl, "_blank");
    } else if (action === "delete") {
      window.open(`${repoUrl}/settings?tab=delete`, "_blank");
    } else if (action === "rename") {
      // Set up for rename
      GlobalVariables.currentAWSnode = contextMenu.node;
      setProjectToRename(contextMenu.node);
      setRenameDialog(true);
    }
    handleCloseContextMenu();
  };

  // Execute the rename
  const executeRename = async (newName) => {
    setRenameDialog(false);
    setRenamingProject(true);
    setRenameProgress(0);

    const updatedProject = await renameProject(
      authorizedUserOcto,
      newName,
      setRenameProgress,
    );

    setRenamingProject(false);

    if (updatedProject) {
      setNotification(`Project renamed to "${newName}"`, "notice");
    }
  };

  const handleImageError = useCallback(
    (imageUrl) => setFailedImages((prev) => markImageFailed(prev, imageUrl)),
    [setFailedImages],
  );

  // Memoize image URLs to avoid rebuilding on every render
  const imageUrlMap = useMemo(() => {
    const map = new Map();
    nodes.forEach((node) => {
      const urlKey = getThumbnailUrl(node) || `${node.owner}/${node.repoName}`;
      map.set(
        urlKey,
        resolveThumbnailSrc(node, failedImages, svgCacheBuster, null),
      );
    });
    return map;
  }, [nodes, svgCacheBuster, failedImages]);

  const getImageSrc = (node) => {
    const urlKey = getThumbnailUrl(node) || `${node.owner}/${node.repoName}`;
    return imageUrlMap.get(urlKey);
  };

  // Long lists, where seeing many at once matters more than details
  const compact = projectToShow !== "liked";

  var sorters = {
    byName: function (a, b) {
      return a.repoName < b.repoName ? -1 : a.repoName > b.repoName ? 1 : 0;
    },
    byForks: function (a, b) {
      return b.forks - a.forks;
    },
    byStars: function (a, b) {
      return b.ranking - a.ranking;
    },
    byOwnerName: function (a, b) {
      return a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0;
    },
    byDateCreated: function (a, b) {
      return new Date(a.dateCreated) > new Date(b.dateCreated)
        ? -1
        : new Date(a.dateCreated) < new Date(b.dateCreated)
          ? 1
          : 0;
    },
    byLikes: function (a, b) {
      // Likes first. The score, which counts copies too, settles ties.
      const likes = (Number(b.likes) || 0) - (Number(a.likes) || 0);
      return likes || b.userRanking - a.userRanking;
    },
    // Newest first; projects with no readable date go last
    byDateModified: function (a, b) {
      const timeA = parseIndexDate(a.dateModified)?.getTime() ?? -Infinity;
      const timeB = parseIndexDate(b.dateModified)?.getTime() ?? -Infinity;
      return timeA === timeB ? 0 : timeA > timeB ? -1 : 1;
    },
  };
  const dummyNode = {
    forks: "Forks",
    ranking: "",
    userRanking: "Likes",
    dateCreated: "Date Created",
    owner: "Creator",
    repoName: "Project Name",
    topics: ["Tags"],
  };

  // Add effect to close context menu on outside click
  React.useEffect(() => {
    if (!contextMenu.visible) return;
    const handleClickOutside = (event) => {
      // Only close if click is outside the context menu
      const menu = document.querySelector(".context-menu");
      if (menu && !menu.contains(event.target)) {
        handleCloseContextMenu();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [contextMenu.visible]);

  // Stable sort to prevent unnecessary re-renders
  const sortedNodes = useMemo(
    () => nodes.sort(sorters[orderType]),
    [nodes, orderType, sorters],
  );

  return (
    <>
      <div
        className={
          browseType == "list"
            ? "project-item-div"
            : "project-card-grid" + (compact ? " is-compact" : "")
        }
      >
        {browseType == "list" ? <ListItem node={dummyNode} /> : null}
        {sortedNodes.map((node) => (
          <ProjectLinkItem
            key={node.owner + node.repoName}
            node={node}
            src={getImageSrc(node)}
            browseType={browseType}
            compact={compact}
            onNotFound={handleNotFoundProjectClick}
            onMenu={handleProjectRightClick}
            onImageError={handleImageError}
          />
        ))}
      </div>
      {/* Context menu dropdown */}
      {contextMenu.visible && (
        <div
          className="context-menu"
          style={{
            top: contextMenu.y,
            left: contextMenu.x,
          }}
          onMouseLeave={handleCloseContextMenu}
        >
          <div className="context-menu-items">
            <button
              className="context-menu-btn"
              onClick={() => handleMenuAction("see")}
            >
              See Repository
            </button>
            {contextMenu.node &&
              contextMenu.node.owner === GlobalVariables.currentUser && (
                <>
                  <button
                    className="context-menu-btn"
                    onClick={() => handleMenuAction("rename")}
                  >
                    Rename
                  </button>
                  <button
                    className="context-menu-btn"
                    onClick={() => handleMenuAction("delete")}
                  >
                    Delete
                  </button>
                </>
              )}
          </div>
        </div>
      )}
      {/* Rename dialog */}
      {renameDialog && projectToRename && (
        <ProjectNameDialog
          title="Rename project"
          action="Rename"
          initialName={projectToRename.repoName}
          onClose={() => setRenameDialog(false)}
          onConfirm={executeRename}
        />
      )}
      {/* Not Found dialog */}
      {notFoundDialog && notFoundProject && (
        <ProjectNotFoundDialog
          isOpen={notFoundDialog}
          onClose={() => setNotFoundDialog(false)}
          onRetry={handleRetryNotFoundProject}
          projectName={convertToDisplayName(notFoundProject.repoName)}
        />
      )}
      {/* Rename progress bar */}
      {renamingProject && (
        <div className="rename-bar">
          <div className="progress">
            <div
              className="progress-done"
              data-done="70"
              style={{ width: renameProgress + "%", opacity: "1" }}
            >
              {renameProgress !== 100
                ? renameProgress + "%"
                : "Project Renamed!"}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

/* to add: if current user is null show this next part */
export const ShowProjects = ({
  projectToShow,
  setProjectsToShow,
  user,
  authorizedUserOcto,
}) => {
  const [search, setSearch] = useState("");
  const debouncedSearchTerm = useDebounce(search, 200);
  // Normalize search term to match backend storage (replace spaces with underscores)
  const normalizedSearchTerm = convertToGithubName(debouncedSearchTerm);
  const [lastKey, setLastKey] = useState("");
  const [pageNumber, setPageNumber] = useState(0);

  // "all" mode fetches the full ranked list once; pagination is just how many are shown
  const [allReposVisibleCount, setAllReposVisibleCount] = useState(300);

  let lastKeyQuery = lastKey
    ? "&lastKey=" + lastKey.repoName + "~" + lastKey.owner
    : "&lastKey";

  const fetchAll = async ({ signal }) => {
    // Only include query parameter if search term is not empty
    let url =
      "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/scan-search-abundance?" +
      "attribute=searchField" +
      "&mode=all" +
      lastKeyQuery;

    // Only add query parameter if there's a search term
    if (normalizedSearchTerm) {
      url += "&query=" + normalizedSearchTerm;
    }

    return fetch(url, { signal }).then((res) => res.json());
  };
  // Your own and liked lists can include private projects, which the index
  // only returns with your GitHub token. Wait until the sign-in is ready
  // before asking, and key the cache on who is signed in, so a list fetched
  // without the token isn't reused once it arrives.
  const signedInAs = user && authorizedUserOcto ? user : null;
  const fetchUserRepos = async ({ signal }) => {
    return fetch(
      "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/scan-search-abundance?" +
        "attribute=searchField" +
        "&query=" +
        normalizedSearchTerm +
        "&user=" +
        GlobalVariables.currentUser +
        "&mode=user" +
        lastKeyQuery,
      { signal, headers: await githubAuthHeaders(authorizedUserOcto) },
    ).then((res) => res.json());
  };
  // Fetches featured projects from the feature endpoint which returns projects with high user (likes+forks) ratings.
  const fetchFeaturedRepos = async ({ signal }) => {
    return fetch(
      "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/queryFeaturedProjects",
      { signal },
    )
      .then((res) => res.json())
      .then((data) => {
        return data;
      });
  };

  // Fetches a user's liked projects from the user table, then retrieves the current project data from the projects table and returns it.
  const fetchLikedRepos = async ({ signal }) => {
    return fetch(
      "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/queryLikedProjects?user=" +
        user,
      { signal, headers: await githubAuthHeaders(authorizedUserOcto) },
    )
      .then((res) => res.json())
      .then((data) => {
        return data;
      });
  };

  const {
    data: allRepos,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["search", normalizedSearchTerm],
    queryFn: fetchAll,
  });

  const {
    data: myIndexedRepos,
    isLoading: isLoadingUser,
    isError: isErrorUser,
  } = useQuery({
    queryKey: ["userRepos", signedInAs, normalizedSearchTerm],
    queryFn: fetchUserRepos,
    enabled: Boolean(signedInAs),
  });

  const { data: openPullRequests, refetch: refreshPullRequests } = useQuery({
    queryKey: ["openPullRequests", signedInAs],
    queryFn: () => listOpenPullRequests(authorizedUserOcto, user),
    enabled: Boolean(signedInAs),
    staleTime: 60 * 1000,
  });
  const myRepos = useMemo(
    () => withOpenPullRequests(myIndexedRepos, openPullRequests),
    [myIndexedRepos, openPullRequests],
  );

  const {
    data: featuredRepos,
    isLoading: isLoadingFeatured,
    isError: isErrorFeatured,
  } = useQuery({
    queryKey: ["featuredRepos", debouncedSearchTerm],
    queryFn: fetchFeaturedRepos,
  });

  const {
    data: likedRepos,
    isLoading: isLoadingLiked,
    isError: isErrorLiked,
  } = useQuery({
    queryKey: ["likedRepos", signedInAs, debouncedSearchTerm],
    queryFn: fetchLikedRepos,
    enabled: Boolean(signedInAs),
  });

  const handleSearchChange = (e) => {
    setSearch(e.target.value.toLowerCase());
    setPageNumber(0);
    setAllReposVisibleCount(300);
  };

  // Determine if user is new (no projects), triggers animation to draw attention to getting started tab
  // Only trigger when search is empty - a search with no results should not be treated as "no projects"
  const isNewUser =
    !isLoadingUser &&
    !search &&
    myRepos &&
    (!myRepos.repos || myRepos.repos.length === 0);

  // Check if any user projects have pull requests
  const hasProjectsWithPRs = myRepos?.repos?.some(
    (repo) => repo.pullRequests && repo.pullRequests.length > 0,
  );

  const navigate = useNavigate();
  const { start } = useTutorial();
  const { createProject } = useProject();

  const [loadingTutorialBar, setLoadingTutorialBar] = useState(0);
  const [loadingTutorial, setLoadingTutorial] = useState(false);

  async function fetchFirstOrCreateAndStartTutorial(tutorial) {
    setLoadingTutorial(true);
    setLoadingTutorialBar(5);
    // Try to fetch the user's tutorial-default project
    let project = await fetchProject(
      GlobalVariables.currentUser,
      "tutorial-default",
    );
    if (!project) {
      // If not found, create it
      project = await createProject(
        authorizedUserOcto,
        [
          "tutorial-default",
          ["Tutorial"],
          "A project to get you started with Abundance",
          licenses[0],
          "MM",
        ],
        null, // No loaded molecule
        false, // not exporting
        setLoadingTutorialBar,
      );
    }
    if (project) {
      navigate(`${GlobalVariables.currentUser}/tutorial-default`);
      // Start the tutorial (pass project if needed)
      start(tutorial.value);
      setLoadingTutorialBar(100);
      setLoadingTutorial(false);
    }
  }

  const fetchProject = async (owner, repoName) => {
    try {
      const response = await fetch(
        `https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/fetchSingleRepo?owner=${owner}&repoName=${repoName}`,
        { headers: await githubAuthHeaders() },
      );
      setLoadingTutorialBar(10);
      const data = await response.json();
      if (data && data.item) {
        GlobalVariables.currentAWSnode = data.item;
        return data.item;
      }
    } catch (error) {
      console.error("Error fetching project:", error);
      return null;
    }
  };

  const PageComponent = (
    <>
      {isLoading ? null : (
        <div className="pager-row">
          {lastKey ? (
            <button
              onClick={() => {
                if (pageNumber > 0) {
                  setPageNumber(pageNumber - 1);
                }
              }}
              className="page-back-button login-button login-button-outline"
              aria-label="Previous page"
            >
              {"\u2190"}
            </button>
          ) : null}

          {lastKey ? (
            <button
              className="page-forward-button login-button login-button-outline"
              aria-label="Next page"
              onClick={() => {
                if (lastKey != "") {
                  setPageNumber(pageNumber + 1);
                }
              }}
            >
              {"\u2192"}
            </button>
          ) : null}
        </div>
      )}
    </>
  );

  const showDict = {
    all: {
      label: "Molecule library",
      data: allRepos
        ? { ...allRepos, repos: allRepos.repos.slice(0, allReposVisibleCount) }
        : null,
      loading: isLoading,
      error: isError,
    },
    owned: {
      label: "My projects",
      data: myRepos,
      loading: isLoadingUser,
      error: isErrorUser,
    },
    featured: {
      label: "Featured projects",
      data: featuredRepos,
      loading: isLoadingFeatured,
      error: isErrorFeatured,
    },
    liked: {
      label: "Liked projects",
      data: likedRepos,
      loading: isLoadingLiked,
      error: isErrorLiked,
    },
    faq: {
      label: "Frequently asked questions",
      faq: true,
    },
    getting_started: {
      label: "Getting started",
      gettingStarted: true,
    },
  };

  const isList = ["owned", "liked", "all"].includes(projectToShow);
  const content = (
    <>
      <div className="project-page-header">
        <h1 className="project-page-title">
          {showDict[projectToShow]["label"]}
        </h1>
        {isList ? (
          <>
            <ListControls
              refreshPullRequests={refreshPullRequests}
              projectToShow={projectToShow}
              projectsLoaded={showDict[projectToShow]["data"]}
            />
            {PageComponent}
            <label className="project-search">
              <img
                src={
                  import.meta.env.VITE_APP_PATH_FOR_PICS +
                  "/imgs/search_icon.svg"
                }
                alt=""
              />
              <input
                type="text"
                key="project-search-bar"
                placeholder="Search projects"
                aria-label="Search projects"
                value={search}
                onChange={(e) => {
                  handleSearchChange(e);
                }}
              />
            </label>
          </>
        ) : null}
      </div>

      {showDict[projectToShow]["loading"] ? (
        <p> Searching for projects ... </p>
      ) : null}
      {showDict[projectToShow]["error"] ? (
        <p> There was an error: please try again </p>
      ) : null}
      {showDict[projectToShow]["gettingStarted"] ? (
        <>
          <div className="projects-and-filters-container">
            <div className="project-items-wrapper">
              <GettingStartedShowcase
                start={[
                  ...TUTORIALS.map((tutorial) => ({
                    ...tutorial,
                    onClick: () =>
                      fetchFirstOrCreateAndStartTutorial({
                        name: tutorial.projectName || tutorial.label,
                        value: tutorial.value,
                      }),
                  })),
                  // Last, so people know the canvas first
                  AI_AGENT_START,
                ]}
                videos={VIDEOS}
                help={[
                  {
                    label: "User guide",
                    about: "Every atom and panel explained",
                    url: "/user-guide",
                  },
                  {
                    label: "FAQ",
                    about: "Quick answers to common questions",
                    onClick: () => setProjectsToShow("faq"),
                  },
                  {
                    label: "Maslow forums",
                    about: "Ask other people who use Abundance",
                    url: "https://forums.maslowcnc.com/c/software-issues/abundance/41",
                  },
                ]}
              />
            </div>
          </div>
        </>
      ) : null}
      {showDict[projectToShow]["faq"] ? (
        <>
          <FAQDisplay />
        </>
      ) : null}
      {loadingTutorial ? (
        <RenderProgressBar
          progress={loadingTutorialBar}
          run={true}
          offsetTop={-300}
          label={"Loading tutorial"}
        />
      ) : null}
      {showDict[projectToShow]["data"] ? (
        <AddProject
          {...{
            projectsLoaded: showDict[projectToShow]["data"],
            authorizedUserOcto,
            user,
            projectToShow,
            isLoading,
            allRepos,
            setAllReposVisibleCount,
          }}
        />
      ) : null}
    </>
  );

  return (
    <>
      <div className="login-content-div">
        <ProjectTabs
          current={projectToShow}
          onSelect={setProjectsToShow}
          signedIn={Boolean(GlobalVariables.currentUser)}
          isNewUser={isNewUser}
          hasPullRequests={hasProjectsWithPRs}
        />
        <div className="right-login-div">
          {isList ? (
            <ListWithPreview key={projectToShow}>{content}</ListWithPreview>
          ) : (
            content
          )}
        </div>
      </div>
    </>
  );
};

function LoginMode() {
  const {
    isAuthorized,
    authorizedUserOcto,
    setAuthorizedUserOcto,
    clearStoredToken,
    isRestoringSession,
  } = useAuth();
  const { exportPopUp, setExportPopUp } = useAppState();
  const {
    projectTab,
    updateProjectTab: setProjectsToShow,
    resetSettings,
  } = useBrowseSettings();
  const navigate = useNavigate();
  const location = useLocation();

  // Check if we're coming from run mode (Browse Projects was clicked)
  const fromRunMode = location.state?.fromRunMode;

  // Or back from a project opened in this page's list
  const [noUserBrowsing, setNoUserBrowsing] = useState(
    Boolean(fromRunMode || projectTab),
  );

  // The tab picked before opening a project is kept for coming back to
  const signedIn = Boolean(isAuthorized && authorizedUserOcto);
  const ownTab = projectTab === "owned" || projectTab === "liked";
  const projectToShow =
    projectTab && (signedIn || !ownTab)
      ? projectTab
      : signedIn
        ? "owned"
        : "featured";

  // A link can ask for a tab. It's forgotten once shown, or coming back to
  // this page would show it again instead of the tab picked since.
  const requestedTab = location.state?.projectTab;
  useEffect(() => {
    if (!requestedTab) return;
    setProjectsToShow(requestedTab);
    navigate("/", { replace: true, state: { fromRunMode } });
  }, [requestedTab]);

  const logoutHandler = () => {
    clearPendingOAuth();
    clearStoredToken(); // Clear the stored access token
    resetSettings(); // Reset browse settings on logout
    window.location.assign("/");
  };

  let popUpContent;
  // The landing page draws its own header, logo included
  let showingLanding = false;
  if (isRestoringSession) {
    popUpContent = <SigningIn message="Logging you in…" />;
  } else if (isAuthorized && authorizedUserOcto) {
    popUpContent = (
      <ShowProjects
        {...{
          projectToShow,
          setProjectsToShow,
          user: GlobalVariables.currentUser,
          authorizedUserOcto,
        }}
      />
    );
  } else if (noUserBrowsing) {
    popUpContent = (
      <ShowProjects
        {...{
          projectToShow,
          setProjectsToShow,
          user: null,
          authorizedUserOcto,
        }}
      />
    );
  } else {
    showingLanding = true;
    popUpContent = <InitialLog {...{ setNoUserBrowsing }} />;
  }

  // The user's own project that's still open, to go back to
  const node = GlobalVariables.currentAWSnode;
  const openProject =
    isAuthorized &&
    node &&
    GlobalVariables.currentRepo?.owner.login == GlobalVariables.currentUser
      ? {
          name: convertToDisplayName(node.repoName),
          path: `/${node.owner}/${node.repoName}`,
        }
      : null;

  return (
    <div
      className={
        "projects-popup login-popup" + (showingLanding ? "" : " projects-page")
      }
    >
      {isRestoringSession || showingLanding ? null : (
        <ProjectsTopBar
          user={
            isAuthorized && authorizedUserOcto
              ? GlobalVariables.currentUser
              : null
          }
          openProject={openProject}
          onShowTab={setProjectsToShow}
          onNewProject={() => setExportPopUp(true)}
          onLogIn={() => setNoUserBrowsing(false)}
          onLogOut={logoutHandler}
          onBackToProject={() => setExportPopUp(false)}
        />
      )}
      {popUpContent}
      {exportPopUp && authorizedUserOcto && !isRestoringSession ? (
        <NewProjectPopUp
          {...{ setExportPopUp, authorizedUserOcto, exporting: false }}
        />
      ) : null}
    </div>
  );
}

export default LoginMode;

/*--Credit to https://codepen.io/colorlib/pen/rxddKy */
