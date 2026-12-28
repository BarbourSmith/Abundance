import { useEffect, useState, useMemo, use } from "react";
import { createPortal } from "react-dom";
import { SimpleControlPanel } from "./SimpleControlPanel";
import { useControls } from "../../hooks/useControls";
import GlobalVariables from "../../js/globalvariables";
import { likeScore } from "../../js/likeScore.js";
import { useQuery } from "react-query";
import useDebounce from "../../hooks/useDebounce.js";
import { useAuth } from "../../contexts/AuthContext";

import "../../styles/GitSearchMenu.css";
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
 * Get ranking category text based on value
 */
const getRankingCategory = (ranking) => {
  if (!ranking || ranking === 0) return "Unranked";
  if (ranking >= 5) return "Highly popular";
  if (ranking >= 4) return "Popular";
  if (ranking >= 3) return "Established";
  if (ranking >= 2) return "Early stage";
  return "Unranked";
};

/**
 * Format date into readable format
 */
const formatDate = (dateString) => {
  if (!dateString) return "Unknown";
  try {
    const date = new Date(dateString);
    return date.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch (e) {
    return dateString;
  }
};

/**
 * Searches for a molecule to add, in the editor's panel.
 * @prop {number} panelRight - Where the panel ends. What's pointed at in the
 *   list is described to the right of it, where there's room.
 */
export default function GitSearchMenu({
  activeAtom,
  panelRight,
  setParamsMenuExpanded,
  gitRef,
  setUserNotification,
}) {
  const [inputChanged, setInputChanged] = useState("");
  const [inputValue, setInputValue] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [panelItem, setPanelItem] = useState({});
  const [isHovering, setIsHovering] = useState(false);
  const [yearShow, setYearShow] = useState("2024");
  const [lastKey, setLastKey] = useState("");

  const debouncedSearchTerm = useDebounce(inputValue, 200);
  const { authorizedUserOcto, userScopes } = useAuth();

  const handleSearchBarValueChange = function (value) {
    setInputValue(value.toLowerCase());
  };

  let lastKeyQuery = lastKey
    ? "&lastKey=" + lastKey.repoName + "~" + lastKey.owner
    : "&lastKey";

  let searchQuery;
  if (debouncedSearchTerm != "") {
    searchQuery = "&query=" + debouncedSearchTerm + "&yearShow=" + yearShow;
  } else {
    searchQuery = "&query" + "&yearShow=" + yearShow;
  }

  const { data, isLoading, isError } = useQuery({
    queryKey: ["search", debouncedSearchTerm],
    queryFn: () => {
      if (debouncedSearchTerm) {
        return fetch(
          "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/scan-search-abundance?" +
            "attribute=searchField" +
            "&query=" +
            debouncedSearchTerm +
            "&yearShow=" +
            yearShow +
            "&user=" +
            GlobalVariables.currentUser +
            "&mode=all" +
            lastKeyQuery,
        ).then((res) => res.json());
      }
      return undefined;
    },
  });

  /**
   * Runs when a menu option is clicked to place a new atom from searching on GitHub.
   * @param {object} ev - The event triggered by clicking on a menu item.
   */
  function placeGitHubMolecule(e, item, position) {
    GlobalVariables.currentMolecule
      .loadGithubMoleculeByName(
        item,
        {},
        [],
        position,
        authorizedUserOcto,
        userScopes,
      )
      .catch((err) => {
        setUserNotification(
          err.message ? err.message : `Error: Project Missing`,
          "error",
        );
      });
    //setIsShortcutTriggered(false);
    setInputValue("");
    setIsHovering(false);
    setParamsMenuExpanded();
  }
  /** How far along the canvas a share of the part that's showing is. */
  const visibleCanvasX = (share) => {
    const scroller = GlobalVariables.canvasElement?.parentElement;
    return scroller ? scroller.scrollLeft + scroller.clientWidth * share : 0;
  };

  /**
   * Runs when a local atom option is clicked to place a new atom from the circular menu atoms.
   * @param {object} ev - The event triggered by clicking on a menu item.
   * @param {string} atomType - The type of atom to place.
   */
  function placeLocalAtom(e, atomType, position) {
    GlobalVariables.currentMolecule.placeAtom(
      {
        x: position
          ? position.x
          : GlobalVariables.pixelsToWidth(visibleCanvasX(0.75)),
        y: position
          ? position.y
          : GlobalVariables.pixelsToHeight(window.innerHeight * 0.37),
        parent: GlobalVariables.currentMolecule,
        atomType: atomType,
        uniqueID: GlobalVariables.generateUniqueID(),
      },
      true,
    );

    setInputValue("");
    //setIsShortcutTriggered(false);
    setIsHovering(false);
    setParamsMenuExpanded();
  }
  const handleMouseOver = (item, key) => {
    setPanelItem(item);
    setIsHovering(true);
  };
  const handleMouseOut = () => {
    setPanelItem({});
    setIsHovering(false);
  };

  let getGitListItems = () => {
    const localAtoms = getFilteredLocalAtoms(debouncedSearchTerm);

    if (isLoading || isError) {
      // Show local atoms even while loading GitHub results
      const items = [...localAtoms];

      // Add loading or error indicator
      if (isLoading && debouncedSearchTerm) {
        items.push({
          id: "loading-indicator",
          isLoading: true,
          message: "Searching GitHub molecules...",
        });
      } else if (isError && debouncedSearchTerm) {
        items.push({
          id: "error-indicator",
          isError: true,
          message: "Error loading GitHub results",
        });
      }

      if (items.length > 0) {
        return {
          type: "list",
          value: items,
          label: localAtoms.length > 0 ? "Local Results" : "",
          order: 1,
          itemRenderer: (item, idx) => {
            const isSelected = selectedIndex === idx;

            // Render loading indicator
            if (item.isLoading) {
              return (
                <div
                  key={item.id}
                  className="loading-item"
                  title="Searching for GitHub molecules"
                >
                  {item.message}
                </div>
              );
            }

            // Render error indicator
            if (item.isError) {
              return (
                <div
                  key={item.id}
                  className="error-item"
                  title="Failed to load GitHub results"
                >
                  {item.message}
                </div>
              );
            }

            // Render local atom
            return (
              <div
                key={item.id}
                className={`local-atom ${
                  isSelected ? "selected" : ""
                } disabled`}
                title={`Local Atom - ${item.atomCategory}`}
              >
                {item.atomType}{" "}
                <span className="atom-category">({item.atomCategory})</span>
              </div>
            );
          },
        };
      }
    }
    // Combine local atoms with GitHub results
    const combinedResults = [...localAtoms];
    if (data?.repos) {
      // Sort GitHub repos by ranking (descending, higher is better)
      const sortedRepos = [...data.repos].sort((a, b) => {
        // If ranking is missing, treat as 0
        const rankA = typeof a.ranking === "number" ? a.ranking : 0;
        const rankB = typeof b.ranking === "number" ? b.ranking : 0;
        return rankB - rankA;
      });
      combinedResults.push(
        ...sortedRepos.map((repo) => ({ ...repo, isLocal: false })),
      );
    }

    // Show "no results found" message if search completed with no results
    if (
      combinedResults.length === 0 &&
      debouncedSearchTerm &&
      !isLoading &&
      !isError
    ) {
      return {
        type: "list",
        value: [
          {
            id: "no-results-indicator",
            isNoResults: true,
            message: "No projects found",
          },
        ],
        order: 1,
        itemRenderer: (item, idx) => {
          return (
            <div
              key={item.id}
              className="loading-item"
              title="No GitHub molecules found for this search"
            >
              {item.message}
            </div>
          );
        },
      };
    }

    if (combinedResults.length === 0) {
      return {};
    }

    return {
      type: "list",
      value: [...combinedResults],

      order: 2,
      onItemClick: (item) => {
        handleItemClick(null, item);
      },
      onItemMouseOver: (item) => {
        // Don't show info panel for loading, error, or no results indicators
        if (!item.isLoading && !item.isError && !item.isNoResults) {
          handleMouseOver(item);
        }
      },
      onItemMouseOut: () => {
        handleMouseOut();
      },
      onItemKeyDown: (item, idx, event) => {
        if (event.key === "Enter") {
          handleItemClick(event, item);
        }
      },
      itemRenderer: (item, idx) => {
        const isSelected = false; //selectedIndex === idx;
        if (item.isLocal) {
          return (
            <div
              key={item.id}
              className={`local-atom ${isSelected ? "selected" : ""}`}
              title={`Local Atom - ${item.atomCategory}`}
            >
              {item.atomType}{" "}
              <span className="atom-category">({item.atomCategory})</span>
            </div>
          );
        } else {
          return (
            <div
              key={item.id}
              className={`github-repo ${isSelected ? "selected" : ""}`}
              title="GitHub Repository"
            >
              {item.repoName}
              <svg
                viewBox="0 0 16 16"
                xmlns="http://www.w3.org/2000/svg"
                title={`Ranking: ${item.ranking || 0}`}
                className="git-rank-star"
                fill={getRankingColor(item.ranking)}
                width="16"
                height="16"
              >
                <path d="M8 .2l4.9 15.2L0 6h16L3.1 15.4z" />
              </svg>
            </div>
          );
        }
      },
    };
  };
  const gitList = useMemo(() => {
    return getGitListItems();
  }, [data, debouncedSearchTerm]);

  const handleItemClick = (e, item) => {
    e?.stopPropagation(); // Prevent event propagation

    // Don't handle clicks on loading, error, or no results indicators
    if (item.isLoading || item.isError || item.isNoResults) {
      return;
    }
    setIsHovering(false);
    let position;
    if (
      activeAtom &&
      activeAtom.atomType == "GitHubMolecule" &&
      !activeAtom.parentRepo
    ) {
      position = { x: activeAtom.x, y: activeAtom.y };
      activeAtom.deleteNode();
    }
    if (item.isLocal) {
      placeLocalAtom(e, item.atomType, position);
    } else {
      placeGitHubMolecule(e, item, position);
    }
  };

  /**
   * Get the icon path for a local atom based on its type
   * @param {string} atomType - The type of the atom (e.g., "Circle", "Rectangle")
   * @returns {string} Path to the icon image
   */
  function getLocalAtomIconPath(atomType) {
    // Map atom types to their corresponding image files
    const iconMap = {
      Circle: "/imgs/circle.png",
      Rectangle: "/imgs/rectangle.png",
      RegularPolygon: "/imgs/RegularPolygon.png",
      Text: "/imgs/text.png",
      Assembly: "/imgs/Assembly.png",
      Fusion: "/imgs/fusion.png",
      Intersection: "/imgs/intersection.png",
      Difference: "/imgs/difference.png",
      ShrinkWrap: "/imgs/shrinkwrap.png",
      Loft: "/imgs/loft.png",
      Extrude: "/imgs/extrude.png",
      Move: "/imgs/move.png",
      Rotate: "/imgs/Rotate.png",
      Constant: "/imgs/Constant.png",
      Equation: "/imgs/Equation.png",
      Input: "/imgs/Input.png",
      Code: "/imgs/code.png",
      Gcode: "/imgs/gcode.png",
      Molecule: "/imgs/molecule.png",
      GitHubMolecule: "/imgs/githubmolecule.png",
      Import: "/imgs/Import_menu.svg",
      Export: "/imgs/Export_menu.svg",
      Tag: "/imgs/tag.png",
      Part: "/imgs/Bom.png",
      Readme: "/imgs/readme.png",
      Color: "/imgs/Color.png",
      KeepOut: "/imgs/keepout.svg",
      Label: "/imgs/label.png",
      ExtractTag: "/imgs/extracttag.png",
      PickParts: "/imgs/extracttag.png",
      CutLayout: "/imgs/cutlayout.png",
      CutOrient: "/imgs/cutorient.png",
      GeneticAlgorithm: "/imgs/genetic.svg",
    };

    // Return the icon path or a default thumbnail
    return iconMap[atomType] || "/imgs/defaultThumbnail.svg";
  }

  /**
   * Filters local atoms based on search term
   * @param {string} searchTerm - The search term to filter by
   * @returns {Array} Array of matching local atoms
   */
  function getFilteredLocalAtoms(searchTerm) {
    if (!searchTerm || searchTerm.length < 1) {
      return [];
    }

    const filteredAtoms = [];
    for (const key in GlobalVariables.availableTypes) {
      const atom = GlobalVariables.availableTypes[key];
      if (
        !atom.hidden &&
        atom.atomType?.toLowerCase().includes(searchTerm.toLowerCase()) &&
        atom.atomType?.toLowerCase() !== "box"
      ) {
        filteredAtoms.push({
          id: `local-${key}`,
          atomType: atom.atomType,
          atomCategory: atom.atomCategory || "General",
          isLocal: true,
          iconPath: getLocalAtomIconPath(atom.atomType),
        });
      }
    }
    return filteredAtoms;
  }

  let gitParams = {
    gitsearch: {
      type: "string",
      value: inputValue,
      placeholder: "Search for GitHub Molecules",
      order: 1,
      onChange: (value) => {
        handleSearchBarValueChange(value);
      },
    },
    gitList: gitList,
  };
  const [
    values,
    setControlValue,
    { controls, registerControl, removeControl },
  ] = useControls(gitParams, [inputChanged, gitList]);

  const infoLeft = panelRight + 8;
  const infoFits = infoLeft + 364 <= window.innerWidth;

  return (
    <>
      <SimpleControlPanel
        embedded
        id="atom-git-search-panel"
        controls={controls}
        ref={gitRef}
      />
      {isHovering && infoFits
        ? createPortal(
            <div className="git-project-info-panel" style={{ left: infoLeft }}>
              <div className="git-info-left">
                <img
                  src={
                    panelItem.isLocal
                      ? panelItem.iconPath
                      : panelItem.pngURL || panelItem.svgURL
                  }
                  onError={({ currentTarget }) => {
                    currentTarget.onerror = null; // prevents looping
                    currentTarget.src = "/imgs/defaultThumbnail.svg";
                  }}
                  alt={
                    panelItem.isLocal ? panelItem.atomType : panelItem.repoName
                  }
                />
                {!panelItem.isLocal && (
                  <div className="git-stats">
                    <div className="git-stat">
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        className="git-rank-star"
                        fill={getRankingColor(panelItem.ranking)}
                        width="16"
                        height="16"
                      >
                        <path d="M8 .2l4.9 15.2L0 6h16L3.1 15.4z" />
                      </svg>
                      <p>{getRankingCategory(panelItem.ranking)}</p>
                    </div>
                    <div className="git-stats-row">
                      {panelItem.userRanking !== undefined && (
                        <div className="git-stat">
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            className="git-stat-icon"
                            fill={
                              likeScore(panelItem) > 0 ? "#ef4444" : "#999999"
                            }
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                          >
                            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                          </svg>
                          <span>{likeScore(panelItem)}</span>
                        </div>
                      )}
                      {panelItem.parentRepo && (
                        <div className="git-stat git-stat--fork">
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            className="git-stat-icon"
                            fill="#999999"
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                          >
                            <path d="M6 3a3 3 0 0 0-3 3v2.5H1v2h2V18a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3V10.5h2v-2h-2V6a3 3 0 0 0-3-3H6zm0 2h12a1 1 0 0 1 1 1v2.5H5V6a1 1 0 0 1 1-1zm0 12a1 1 0 0 1-1-1v-6h14v6a1 1 0 0 1-1 1H6z" />
                          </svg>
                          <span title={`Fork of ${panelItem.parentRepo}`}>
                            Fork
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="git-info">
                {panelItem.isLocal ? (
                  // Display info for local atoms
                  <>
                    <div>
                      <strong>Atom Type: </strong>
                      <span>{panelItem.atomType}</span>
                    </div>
                    <div>
                      <strong>Category: </strong>
                      <span>{panelItem.atomCategory || "General"}</span>
                    </div>
                    <div>
                      <strong>Source: </strong>
                      <span>Local Atom (Circular Menu)</span>
                    </div>
                    <div>
                      <strong>Description: </strong>
                      <span>Click to place this atom on the canvas</span>
                    </div>
                  </>
                ) : (
                  // Display info for GitHub repos
                  <>
                    <div>
                      <strong>Project Name: </strong>
                      <span>{panelItem.repoName}</span>
                    </div>
                    <div>
                      <strong>Creator: </strong>
                      <span>{panelItem.owner}</span>
                    </div>
                    <div>
                      <strong>Description: </strong>
                      <span>{panelItem.description || null}</span>
                    </div>
                    <div>
                      <strong>Topics: </strong>
                      <span>{panelItem.topics}</span>
                    </div>
                    <div>
                      <strong>Created: </strong>
                      <span>{formatDate(panelItem.dateCreated)}</span>
                    </div>
                    {panelItem.projectInputs &&
                      panelItem.projectInputs.length > 0 && (
                        <div>
                          <strong>Molecule Inputs: </strong>
                          <div className="git-inputs">
                            {panelItem.projectInputs.map((input, idx) => (
                              <div key={idx} className="git-input">
                                <span>{input.name}</span>
                                <span className="git-input-type">
                                  ({input.type})
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                  </>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
