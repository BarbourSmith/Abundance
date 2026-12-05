import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "react-query";
import { SimpleControlPanel } from "./SimpleControlPanel";
import { useControls } from "../../hooks/useControls";
import GlobalVariables from "../../js/globalvariables";
import useDebounce from "../../hooks/useDebounce.js";
import { useAuth } from "../../contexts/AuthContext";
import {
  createIndex,
  search,
  searchCatalog,
  mostUsed,
  longestWord,
  highlightParts,
} from "../../js/moleculeSearch.js";
import {
  fetchPublicProjects,
  fetchProjectsContaining,
  catalogOf,
} from "../../js/moleculeCatalog.js";

/** GitHub results listed for one query; past this it needs another word. */
const RESULT_LIMIT = 30;

/** Molecules offered before anything is typed. */
const SUGGESTION_COUNT = 12;

/** Wide enough for a name, its owner and a line of description. */
const PANEL_WIDTH = 340;

/**
 * How old the downloaded list of projects may be before opening the menu, or
 * coming back to the window with it open, fetches it again. Short, so that a
 * project made a few minutes ago in another tab can be found.
 */
const CATALOG_FRESH_MS = 2 * 60 * 1000;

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
    "Add-BOM-Tag": "/imgs/Bom.png",
    Readme: "/imgs/readme.png",
    Color: "/imgs/Color.png",
    ExtractTag: "/imgs/extracttag.png",
    CutLayout: "/imgs/cutlayout.png",
    CutOrient: "/imgs/cutorient.png",
    GeneticAlgorithm: "/imgs/genetic.svg",
  };

  // Return the icon path or a default thumbnail
  return iconMap[atomType] || "/imgs/defaultThumbnail.svg";
}

/** Text with the parts that matched the search marked. */
function Highlighted({ text, needles, anywhere = false }) {
  return highlightParts(text, needles, { anywhere }).map((part, i) =>
    part.hit ? (
      <mark key={i} className="git-search-hit">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}

/** The star whose colour says how much other projects use a molecule. */
function UsageStar({ tier, size = 11 }) {
  return (
    <svg
      className="git-search-star"
      viewBox="0 0 16 16"
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      style={{ fill: getRankingColor(tier) }}
    >
      <path d="M8 .2l4.9 15.2L0 6h16L3.1 15.4z" />
    </svg>
  );
}

/**
 * One GitHub project in the list: its name, whose it is, how much it is
 * used, and under that what it is, so the right one can be picked without
 * hovering over each.
 */
function ProjectRow({ item, onMouseMove }) {
  const { doc, record, needles } = item;
  const summary =
    doc.description ||
    (doc.inputs.length ? `Inputs: ${doc.inputs.join(", ")}` : "");
  return (
    <div className="git-search-row github-repo" onMouseMove={onMouseMove}>
      <div className="git-search-row-top">
        <span className="git-search-name">
          <Highlighted text={record.repoName} needles={needles} anywhere />
        </span>
        <span className="git-search-owner">
          {doc.copyOf ? `${record.owner} (your copy)` : record.owner}
        </span>
        <UsageStar tier={doc.tier} />
      </div>
      {summary ? (
        <div className="git-search-summary">
          <Highlighted text={summary} needles={needles} />
        </div>
      ) : null}
    </div>
  );
}

export default function GitSearchMenu({
  activeAtom,
  id,
  contentCollapsed,
  setContentCollapsed,
  setParamsMenuExpanded,
  position,
  collapsedOffset,
  gitRef,
  setUserNotification,
  closeMenu,
}) {
  const [inputValue, setInputValue] = useState("");
  // The row under the pointer, and the row the arrow keys have highlighted
  const [hoveredItem, setHoveredItem] = useState(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const { authorizedUserOcto, userScopes } = useAuth();
  const query = inputValue.trim();
  const currentUser = GlobalVariables.currentUser;

  // The list of public projects is a large download, so it waits until the
  // menu is first opened.
  const [wanted, setWanted] = useState(false);
  const projects = useQuery({
    queryKey: ["moleculeCatalog"],
    queryFn: ({ signal }) => fetchPublicProjects({ signal }),
    enabled: wanted,
    staleTime: CATALOG_FRESH_MS,
    cacheTime: 30 * 60 * 1000,
    // Refreshed below instead, and only while the menu is open.
    refetchOnWindowFocus: false,
    retry: 1,
  });
  const listComplete = Boolean(projects.data?.complete);

  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  useEffect(() => {
    if (contentCollapsed) return undefined;
    setWanted(true);
    const refresh = () => {
      const { data, dataUpdatedAt, isFetching, refetch } = projectsRef.current;
      const age = Date.now() - dataUpdatedAt;
      if (data && !isFetching && age > CATALOG_FRESH_MS) refetch();
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [contentCollapsed]);

  // Until that list is here, and for good if it can't be had whole, the
  // search service is asked for the projects containing the query's longest
  // word, and those are searched the same way.
  const settledQuery = useDebounce(query, 250);
  const serviceWord = longestWord(settledQuery);
  const service = useQuery({
    queryKey: ["moleculeSearchService", serviceWord],
    queryFn: ({ signal }) => fetchProjectsContaining(serviceWord, { signal }),
    enabled: wanted && Boolean(serviceWord) && !listComplete,
    staleTime: CATALOG_FRESH_MS,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  const catalog = useMemo(() => {
    const listed = projects.data?.repos;
    const extra = listComplete ? null : service.data;
    if (!listed && !extra) return null;
    return catalogOf([...(listed || []), ...(extra || [])], {
      currentUser,
      complete: listComplete,
    });
  }, [projects.data, service.data, listComplete, currentUser]);

  // The built-in atoms, searched the same way as the projects. Box is the
  // editor's selection rectangle, not something to place.
  const atomIndex = useMemo(
    () =>
      createIndex(
        Object.entries(GlobalVariables.availableTypes || {})
          .filter(
            ([, atom]) =>
              atom.atomType && atom.atomType.toLowerCase() !== "box",
          )
          .map(([key, atom]) => ({
            key,
            name: atom.atomType,
            atomCategory: atom.atomCategory || "General",
            trusted: true,
          })),
      ),
    [],
  );

  /**
   * Runs when a menu option is clicked to place a new atom from searching on GitHub.
   * @param {object} record - The project's record from the projects list.
   * @param {object} placeAt - Where to put it, if not the default spot.
   */
  function placeGitHubMolecule(record, placeAt) {
    GlobalVariables.currentMolecule
      .loadGithubMoleculeByName(
        // A copy: the molecule keeps this object, and saves it.
        { ...record },
        {},
        [],
        placeAt,
        authorizedUserOcto,
        userScopes,
      )
      .catch((err) => {
        setUserNotification(
          err.message ? err.message : `Error: Project Missing`,
          "error",
        );
      });
    setInputValue("");
    setHoveredItem(null);
    setParamsMenuExpanded();
  }

  /**
   * Runs when a local atom option is clicked to place a new atom from the circular menu atoms.
   * @param {string} atomType - The type of atom to place.
   * @param {object} placeAt - Where to put it, if not the default spot.
   */
  function placeLocalAtom(atomType, placeAt) {
    GlobalVariables.currentMolecule.placeAtom(
      {
        x: placeAt
          ? placeAt.x
          : GlobalVariables.pixelsToWidth(window.innerWidth * 0.75),
        y: placeAt
          ? placeAt.y
          : GlobalVariables.pixelsToHeight(window.innerHeight * 0.37),
        parent: GlobalVariables.currentMolecule,
        atomType: atomType,
        uniqueID: GlobalVariables.generateUniqueID(),
      },
      true,
    );

    setInputValue("");
    setHoveredItem(null);
    setParamsMenuExpanded();
  }

  const handleItemClick = (e, item) => {
    e?.stopPropagation(); // Prevent event propagation

    // Notes in the list (searching, no results, and so on) aren't choices
    if (item.isNote) return;

    let placeAt;
    if (
      activeAtom &&
      activeAtom.atomType == "GitHubMolecule" &&
      !activeAtom.parentRepo
    ) {
      placeAt = { x: activeAtom.x, y: activeAtom.y };
      activeAtom.deleteNode();
    }
    if (item.isLocal) {
      placeLocalAtom(item.atomType, placeAt);
    } else {
      placeGitHubMolecule(item.record, placeAt);
    }
  };
  // The list below is only rebuilt when the search changes, so it reaches
  // the click handler through a ref to get the current atom and sign-in.
  const clickRef = useRef(handleItemClick);
  clickRef.current = handleItemClick;

  const results = useMemo(() => {
    const note = (kind, message) => ({
      id: `note-${kind}`,
      isNote: true,
      kind,
      message,
    });
    const projectItem = ({ doc, needles }) => ({
      id: doc.key,
      isLocal: false,
      doc,
      record: doc.record,
      needles,
    });

    const items = [];
    let label = "";
    if (query) {
      const atoms = search(atomIndex, query, { allowPartial: false });
      for (const { doc, needles } of atoms.results) {
        items.push({
          id: `local-${doc.key}`,
          isLocal: true,
          atomType: doc.name,
          atomCategory: doc.atomCategory,
          iconPath: getLocalAtomIconPath(doc.name),
          needles,
        });
      }

      // When the query names a built-in atom, projects that only have some
      // of its words would be noise under it.
      const found = catalog
        ? searchCatalog(catalog, query, {
            limit: RESULT_LIMIT,
            allowPartial: !items.length,
          })
        : { results: [], total: 0, partial: false };
      if (found.partial && found.results.length) {
        items.push(note("closest", "Nothing has all of those words. Closest:"));
      }
      items.push(...found.results.map(projectItem));
      if (found.total > found.results.length) {
        items.push(
          note(
            "more",
            `${found.total - found.results.length} more. Add a word to narrow it down.`,
          ),
        );
      }

      if (!found.results.length) {
        // More may still be on its way: the list of projects, a newer copy
        // of it, or the search service's answer for what was just typed.
        const waiting =
          projects.isFetching ||
          (!listComplete &&
            Boolean(longestWord(query)) &&
            (service.isLoading || settledQuery !== query));
        const failed =
          projects.isError && (service.isError || !longestWord(query));
        if (failed) {
          items.push(note("error", "Error loading GitHub results"));
        } else if (waiting) {
          items.push(note("loading", "Searching GitHub molecules..."));
        } else if (!items.length) {
          items.push(note("none", "No projects found"));
        }
      }
    } else if (catalog && projects.data) {
      label = "Most used";
      for (const doc of mostUsed(catalog, SUGGESTION_COUNT)) {
        items.push(projectItem({ doc, needles: [] }));
      }
    }

    if (!items.length) return {};

    return {
      type: "list",
      value: items,
      label,
      order: 2,
      onItemClick: (item) => clickRef.current(null, item),
      onItemMouseOver: (item) => {
        // Notes have nothing more to show
        if (!item.isNote) setHoveredItem(item);
      },
      onItemMouseOut: () => setHoveredItem(null),
      onItemKeyDown: (item, idx, event) => {
        if (event.key === "Enter") clickRef.current(event, item);
      },
      itemRenderer: (item) => {
        // Moving the pointer over a row takes over from the arrow keys. A
        // row that merely scrolled under a resting pointer doesn't.
        const onMouseMove = () => setActiveIndex(-1);
        if (item.isNote) {
          return (
            <div
              key={item.id}
              className={`git-search-note ${
                item.kind === "error" ? "error-item" : "loading-item"
              }`}
            >
              {item.message}
            </div>
          );
        }
        if (item.isLocal) {
          return (
            <div
              key={item.id}
              className="local-atom"
              title={`Local Atom - ${item.atomCategory}`}
              onMouseMove={onMouseMove}
              style={{
                borderLeft: "3px solid var(--abundance-color-brightPurple)",
                backgroundColor: "rgba(124, 77, 255, 0.1)",
                paddingLeft: "5px",
              }}
            >
              <Highlighted
                text={item.atomType}
                needles={item.needles}
                anywhere
              />{" "}
              <span className="atom-category">({item.atomCategory})</span>
            </div>
          );
        }
        return (
          <ProjectRow key={item.id} item={item} onMouseMove={onMouseMove} />
        );
      },
    };
  }, [
    query,
    settledQuery,
    catalog,
    atomIndex,
    listComplete,
    projects.data,
    projects.isFetching,
    projects.isError,
    service.isLoading,
    service.isError,
  ]);

  // The arrow keys in the search box move a highlight through the results
  // and Enter places the highlighted one, without leaving the box. Nothing
  // is highlighted until an arrow is pressed, or once the results change,
  // so Enter on its own places nothing.
  const rows = results.value || [];
  useEffect(() => {
    setActiveIndex(-1);
  }, [results]);
  // The details shown beside the menu are the highlighted row's, or else
  // those of the row under the pointer.
  const panelItem =
    activeIndex >= 0 ? rows[activeIndex] || null : hoveredItem;

  const handleSearchKeyDown = (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      // Up with nothing highlighted is the text box's own, to move the caret
      if (step === -1 && activeIndex === -1) return;
      // The next row that way which can be chosen: a note can't be
      let next = activeIndex + step;
      while (rows[next]?.isNote) next += step;
      if (next >= rows.length) next = activeIndex;
      setActiveIndex(Math.max(next, -1));
      event.preventDefault();
    } else if (event.key === "Enter" && rows[activeIndex]) {
      handleItemClick(event, rows[activeIndex]);
      event.preventDefault();
    }
  };
  // Through a ref for the same reason as the click handler
  const keyRef = useRef(handleSearchKeyDown);
  keyRef.current = handleSearchKeyDown;

  const gitList = useMemo(
    () => (results.type ? { ...results, activeIndex } : results),
    [results, activeIndex],
  );

  let gitParams = {
    gitsearch: {
      type: "string",
      value: inputValue,
      placeholder: "Search for GitHub Molecules",
      order: 1,
      // Results follow each keystroke. onChange, which fires on Enter or on
      // leaving the box, covers text that arrived any other way.
      onInput: (value) => setInputValue(value),
      onChange: (value) => setInputValue(value),
      onKeyDown: (event) => keyRef.current(event),
    },
    gitList: gitList,
  };
  const [, , { controls }] = useControls(gitParams, [inputValue, gitList]);

  const screenHeight = window.innerHeight;
  const panelPosition = position || { top: screenHeight / 2 - 10, left: 55 };
  // Two-line rows need more room than the old list of names, where the
  // window has it below the panel's top edge.
  const panelTop = panelPosition.top + (collapsedOffset?.[1] || 0);
  const maxHeight = Math.max(350, Math.min(480, screenHeight - panelTop - 16));
  const panelWidth = gitRef?.current?.getPanelSize?.().width || PANEL_WIDTH;
  const shown = panelItem && !panelItem.isLocal ? panelItem.record : null;

  // GitHub logo icon, scaled for 20x20 viewBox
  const GitHubIcon = ({ size = 14 }) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <g transform="scale(0.0083, -0.0083) translate(0, -2400)">
        <path
          d="M970 2301 c-305 -68 -555 -237 -727 -493 -301 -451 -241 -1056 143-1442 115 -116 290 -228 422 -271 49 -16 55 -16 77 -1 24 16 25 20 25 135 l0 118 -88 -5 c-103 -5 -183 13 -231 54 -17 14 -50 62 -73 106 -38 74 -66 108-144 177 -26 23 -27 24 -9 37 43 32 130 1 185 -65 96 -117 133 -148 188 -160 49 -10 94 -6 162 14 9 3 21 24 27 48 6 23 22 58 35 77 l24 35 -81 16 c-170 35-275 96-344 200 -64 96-85 179-86 334 0 146 16 206 79 288 28 36 31 47 23 68 -15 36 -11 188 5 234 13 34 20 40 47 43 45 5 129 -24 214 -72 l73 -42 64 15 c91 21 364 20 446 0 l62 -16 58 35 c77 46 175 82 224 82 39 0 39 -1 55 -52 17 -59 20 -166 5 -217 -8 -30 -6 -39 16 -68 109 -144 121 -383 29 -579 -62-129 -193-219 -369-252 l-84 -16 31 -55 32 -56 3 -223 4 -223 25 -16 c23-15 28-15 76 2 80 27 217 101 292 158 446 334 590 933 343 1431 -145 293-419 518-733 602 -137 36 -395 44 -525 15z"
          fill="var(--control-text-muted)"
        />
      </g>
    </svg>
  );

  return (
    <>
      <div>
        <SimpleControlPanel
          controls={controls}
          id={id}
          position={panelPosition}
          title={"Github Molecule Search"}
          initialCollapsed={true}
          minWidth={PANEL_WIDTH}
          maxHeight={maxHeight}
          collapsedIcon={GitHubIcon}
          collapsedOffset={collapsedOffset} // shifts expanded panel by 45px right, 45px down
          contentCollapsed={contentCollapsed}
          setContentCollapsed={setContentCollapsed}
          ref={gitRef}
          closeMenu={closeMenu}
        />
      </div>
      {panelItem ? (
        <div
          className="GitProjectInfoPanel"
          height={screenHeight / 2}
          style={{
            position: "absolute",
            top: position?.top - 85 || 0,
            // To the right of the search panel, wherever it was resized to
            left:
              panelPosition.left +
              (collapsedOffset?.[0] || 0) +
              panelWidth +
              16,
          }}
        >
          <div className="GitInfoLeft">
            <img
              src={
                panelItem.isLocal
                  ? panelItem.iconPath
                  : shown.pngURL || shown.svgURL
              }
              onError={({ currentTarget }) => {
                currentTarget.onerror = null; // prevents looping
                currentTarget.src = "/imgs/defaultThumbnail.svg";
              }}
              alt={panelItem.isLocal ? panelItem.atomType : shown.repoName}
            />
            {shown && (
              <div
                style={{ display: "flex", flexDirection: "column", gap: "8px" }}
              >
                <div
                  style={{ display: "flex", alignItems: "center", gap: "4px" }}
                >
                  <UsageStar tier={panelItem.doc.tier} />
                  <p style={{ fontSize: "0.75em", margin: 0 }}>
                    {getRankingCategory(panelItem.doc.tier)}
                  </p>
                </div>
                <div
                  style={{ display: "flex", alignItems: "center", gap: "8px" }}
                >
                  {shown.userRanking !== undefined && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "4px",
                      }}
                    >
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        style={{
                          transform: "scale(.65)",
                          fill: shown.userRanking > 0 ? "#ef4444" : "#999999",
                        }}
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                      >
                        <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                      </svg>
                      <span style={{ fontSize: "0.75em" }}>
                        {shown.userRanking}
                      </span>
                    </div>
                  )}
                  {shown.parentRepo && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "2px",
                      }}
                    >
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        style={{
                          transform: "scale(.65)",
                          fill: "#999999",
                        }}
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                      >
                        <path d="M6 3a3 3 0 0 0-3 3v2.5H1v2h2V18a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3V10.5h2v-2h-2V6a3 3 0 0 0-3-3H6zm0 2h12a1 1 0 0 1 1 1v2.5H5V6a1 1 0 0 1 1-1zm0 12a1 1 0 0 1-1-1v-6h14v6a1 1 0 0 1-1 1H6z" />
                      </svg>
                      <span
                        style={{
                          fontSize: "0.7em",
                          color: "#999",
                        }}
                        title={`Fork of ${shown.parentRepo}`}
                      >
                        Fork
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="GitInfo">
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
                  <span>{shown.repoName}</span>
                </div>
                <div>
                  <strong>Creator: </strong>
                  <span>{shown.owner}</span>
                </div>
                <div>
                  <strong>Description: </strong>
                  <span>{shown.description || null}</span>
                </div>
                <div>
                  <strong>Topics: </strong>
                  <span>{(shown.topics || []).join(", ")}</span>
                </div>
                <div>
                  <strong>Created: </strong>
                  <span>{formatDate(shown.dateCreated)}</span>
                </div>
                {panelItem.doc.copies > 0 && (
                  <div>
                    <strong>Copies by others: </strong>
                    <span>{panelItem.doc.copies}</span>
                  </div>
                )}
                {shown.projectInputs && shown.projectInputs.length > 0 && (
                  <div>
                    <strong>Molecule Inputs: </strong>
                    <div style={{ marginLeft: "10px", marginTop: "4px" }}>
                      {shown.projectInputs.map((input, idx) => (
                        <div
                          key={idx}
                          style={{ fontSize: "0.9em", marginBottom: "4px" }}
                        >
                          <span>{input.name}</span>
                          <span style={{ color: "#999", marginLeft: "4px" }}>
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
        </div>
      ) : null}
    </>
  );
}
