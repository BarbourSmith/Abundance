import React, { useEffect, useState, useRef } from "react";
import useWindowSize from "../../hooks/useWindowSize.js";
import ThreeContext from "../render/ThreeContext.jsx";
import ReplicadMesh from "../render/ReplicadMesh.jsx";
import NonReplicadMesh from "../render/NonReplicadMesh.jsx";
import ReferenceMeshes from "../render/ReferenceMeshes.jsx";
import PartHighlight from "../render/PartHighlight.jsx";
import FrameToolpaths from "../render/FrameToolpaths.jsx";

import GlobalVariables from "../../js/globalvariables.js";

import RunTopBar from "../secondary/RunTopBar.jsx";
import RunParams from "../secondary/RunParams.jsx";
import RenderMenu from "../secondary/RenderMenu.jsx";
import MakeMenu from "../secondary/MakeMenu.jsx";
import ReadmePanel from "../secondary/ReadmePanel.jsx";
import { useParams, useNavigate } from "react-router-dom";

// Import contexts
import {
  useAuth,
  useAppState,
  useRendering,
  useProject,
} from "../../contexts/index.js";
import { useTutorial } from "../../tutorial/TutorialManager";
import { TutorialOverlay } from "../../tutorial/TutorialOverlay";
import { useProgressBar } from "../secondary/ProgressBarManager.jsx";
import { TOP_BAR_HEIGHT } from "../../js/editorLayout.js";

/**
 * Update document meta tags for social media link previews.
 * @param {object} project - The AWS project node with repoName, owner, description, svgURL
 */
function updateProjectMetaTags(project) {
  const setMeta = (attr, attrValue, content) => {
    let el = document.querySelector(`meta[${attr}="${attrValue}"]`);
    if (!el) {
      el = document.createElement("meta");
      el.setAttribute(attr, attrValue);
      document.head.appendChild(el);
    }
    el.setAttribute("content", content);
  };

  const title = project.repoName
    ? `${project.repoName} by ${project.owner} - Abundance®`
    : "Abundance® - BETA";
  const description =
    project.description ||
    `View ${project.repoName} in Abundance®, a web-based CAD platform.`;
  const imageUrl =
    project.pngURL || project.svgURL || "/public/imgs/abundance_logo.png";
  const pageUrl = window.location.href;

  document.title = title;
  setMeta("property", "og:title", title);
  setMeta("property", "og:description", description);
  setMeta("property", "og:image", imageUrl);
  setMeta("property", "og:url", pageUrl);
  setMeta("name", "twitter:title", title);
  setMeta("name", "twitter:description", description);
  setMeta("name", "twitter:image", imageUrl);
}

/**
 * Reset document meta tags back to default Abundance values.
 */
function resetMetaTags() {
  const setMeta = (attr, attrValue, content) => {
    const el = document.querySelector(`meta[${attr}="${attrValue}"]`);
    if (el) el.setAttribute("content", content);
  };

  document.title = "Abundance® - BETA";
  setMeta("property", "og:title", "Abundance® - BETA");
  setMeta(
    "property",
    "og:description",
    "A web-based CAD platform for cooperative design.",
  );
  setMeta("property", "og:image", "/public/imgs/abundance_logo.png");
  setMeta("property", "og:url", "https://abundance.maslowcnc.com/");
  setMeta("name", "twitter:title", "Abundance® - BETA");
  setMeta(
    "name",
    "twitter:description",
    "A web-based CAD platform for cooperative design.",
  );
  setMeta("name", "twitter:image", "/public/imgs/abundance_logo.png");
}

function runMode({ processing, setProcessing }) {
  // Get context values
  const { isRestoringSession } = useAuth();
  const { activeAtom, setActiveAtom, setErrorNotification, projectLoadCount } =
    useAppState();
  const {
    mesh,
    wireMesh,
    outdatedMesh,
    setOutdatedMesh,
    renderProgress,
    renderBarVisible,
    renderStage,
    gridParam,
    setGrid,
    axesParam,
    setAxes,
    wireParam,
    setWire,
    solidParam,
    setSolid,
  } = useRendering();
  const { loadProject, loadProjectManager } = useProject();

  const navigate = useNavigate();

  // Run mode doesn't expose uploadFile/deleteFile: a file picked for an
  // import input here is read in the browser and never committed to (or
  // deleted from) the project's repository.

  // Register render progress bar
  useProgressBar(
    "render-run",
    renderBarVisible,
    renderProgress,
    renderStage || "Rendering",
    true,
  );

  const { next, isActive } = useTutorial();

  // canvas to hide
  const canvasRef = useRef(500);

  const windowSize = useWindowSize();

  const { owner, repoName } = useParams();

  const [cameraZoom, setCameraZoom] = useState(1);

  /* Creates an element to check with Puppeteer if the molecule is fully loaded*/
  const createPuppeteerDiv = () => {
    // Check if the div already exists
    const existingDiv = document.getElementById(
      "molecule-fully-render-puppeteer",
    );
    if (!existingDiv) {
      // If it doesn't exist, create it
      const invisibleDiv = document.createElement("div");
      invisibleDiv.id = "molecule-fully-render-puppeteer";
      invisibleDiv.style.display = "none";
      document.body.appendChild(invisibleDiv);
    }
  };
  useEffect(() => {
    /*Reset the camera zoom to 1 when a new molecule is loaded*/
    setCameraZoom(1);
  }, [GlobalVariables.currentAWSnode]);

  useEffect(() => {
    if (cameraZoom == 1 && mesh[0]) {
      // Double the zoom ratio for run mode to make projects appear larger
      const runModeZoom = mesh[0].cameraZoom * 2;
      setCameraZoom(runModeZoom);
    }
  }, [mesh]);

  // Create Puppeteer element when render is complete
  useEffect(() => {
    if (renderProgress >= 100 && !renderBarVisible) {
      // Wait a bit to ensure everything is settled
      const timer = setTimeout(() => {
        createPuppeteerDiv();
      }, 2000);
      return () => clearTimeout(timer);
    }
  }, [renderProgress, renderBarVisible]);

  // Fallback: Create Puppeteer element after project loads and mesh is available
  useEffect(() => {
    if (wireMesh && mesh) {
      // Wait for the project to settle, then create the element
      const timer = setTimeout(() => {
        createPuppeteerDiv();
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [wireMesh, mesh]);

  useEffect(() => {
    const handler = (e) => {
      setErrorNotification(e.detail.message, e.detail.type || "error");
    };
    window.addEventListener("user-notification", handler);
    return () => window.removeEventListener("user-notification", handler);
  }, []);

  // What the visitor is doing: "change" the project, or "make" it
  const [view, setView] = useState("change");

  /** State for menu content collapsing */
  // Which menu is expanded: "params", "make", "render", "readme", or "none"
  const [expandedMenu, setExpandedMenu] = useState(
    GlobalVariables.isMobile() ? "none" : "params",
  );

  /** Show "Change it" or "Make it", with its panel open. */
  const showView = (next) => {
    setView(next);
    setExpandedMenu(next === "make" ? "make" : "params");
  };

  // Open the controls when the project can't run until the visitor picks a
  // file: an import input with no file saved, or one whose file failed to load.
  useEffect(() => {
    const openIfFileNeeded = () => {
      const molecule = GlobalVariables.topLevelMolecule;
      const needsFile = molecule?.nodesOnTheScreen?.some(
        (atom) => atom.atomType === "Input" && atom.needsFile?.(),
      );
      if (needsFile) showView("change");
    };
    openIfFileNeeded();
    window.addEventListener("import-file-needed", openIfFileNeeded);
    return () =>
      window.removeEventListener("import-file-needed", openIfFileNeeded);
  }, [projectLoadCount]);

  useEffect(() => {
    console.log("Initializing canvas and context in RunMode.jsx");
    GlobalVariables.canvas = canvasRef;
    GlobalVariables.c = canvasRef.current.getContext("2d");

    return () => {
      if (GlobalVariables.canvas === canvasRef) {
        GlobalVariables.canvas = null;
        GlobalVariables.c = null;
      }
    };
  }, []);

  useEffect(() => {
    if (isRestoringSession) {
      return;
    }

    // Load project using centralized context-based loading
    loadProjectManager(owner, repoName)
      .then(() => {
        setActiveAtom(GlobalVariables.topLevelMolecule);
      })
      .catch((e) => {
        console.error("Error loading project:", e);
        setErrorNotification(
          "Can't load/find project: " + (e.message || e),
          "error",
        );
        navigate("/");
      });

    return () => {
      resetMetaTags();
    };
  }, [owner, repoName, isRestoringSession]);

  // The column of side menus: below the top bar, against the right edge. An open
  // menu goes beside it, level with the first.
  const menuSpot = (row) => ({
    position: {
      top: TOP_BAR_HEIGHT + 12 + row * 45,
      left: windowSize.width - 50,
    },
    collapsedOffset: [-315, row * -45],
  });

  /* Since we can't see current atoms processing status, set outdated mesh when active atom goes to waiting */
  if (activeAtom) {
    activeAtom.onStatusChange = (status) => {
      if (status === "waiting") {
        setOutdatedMesh(true);
        setProcessing(true);
      }
    };
  }

  const isOwner = owner === GlobalVariables.currentUser;

  return (
    <>
      <RunTopBar
        owner={owner}
        repoName={repoName}
        isOwner={isOwner}
        view={view}
        setView={showView}
      />
      {view === "make" ? (
        <MakeMenu
          id="atom-run-make-panel"
          {...menuSpot(0)}
          isOwner={isOwner}
          readme={GlobalVariables.currentRepo?.readme || ""}
          contentCollapsed={expandedMenu !== "make"}
          setContentCollapsed={() => setExpandedMenu("make")}
          closeMenu={() => setExpandedMenu("none")}
        />
      ) : (
        <RunParams
          activeAtom={activeAtom}
          {...menuSpot(0)}
          id={"atom-run-params-panel"}
          contentCollapsed={expandedMenu !== "params"}
          setContentCollapsed={() => setExpandedMenu("params")}
          closeMenu={() => setExpandedMenu("none")}
          initialCollapsed={true}
        />
      )}
      <RenderMenu
        {...{
          runMode: true,
          activeAtom,
          gridParam,
          axesParam,
          wireParam,
          solidParam,
          setGrid,
          setAxes,
          setWire,
          setSolid,
          contentCollapsed: expandedMenu !== "render",
          setContentCollapsed: () => setExpandedMenu("render"),
          closeMenu: () => setExpandedMenu("none"),
          ...menuSpot(1),
        }}
        id={"atom-run-render-panel"}
      />

      {/* "Make it" ends with the readme, so there it needs no panel */}
      {view === "change" && (
        <ReadmePanel
          readme={GlobalVariables.currentRepo?.readme || ""}
          id="atom-run-readme-panel"
          {...menuSpot(2)}
          initialCollapsed={true}
          contentCollapsed={expandedMenu !== "readme"}
          setContentCollapsed={() => setExpandedMenu("readme")}
          closeMenu={() => setExpandedMenu("none")}
          activeAtom={activeAtom}
        />
      )}
      <canvas
        style={{ display: "none" }}
        ref={canvasRef}
        id="flow-canvas"
        className="flow-canvas"
        tabIndex={0}
      ></canvas>
      {isActive ? <TutorialOverlay /> : null}
      <div className="run-container">
        <div
          className="jscad-container"
          style={{
            width: windowSize.width,
            height: windowSize.height - TOP_BAR_HEIGHT,
          }}
        >
          <section
            id="threeDView"
            style={{
              // width: windowSize.width*.6,
              height: windowSize.height - TOP_BAR_HEIGHT,
              position: "relative",
            }}
          >
            {wireMesh ? (
              <ThreeContext
                {...{ cameraZoom, gridParam, axesParam, outdatedMesh }}
              >
                <NonReplicadMesh />
                <ReferenceMeshes />
                <ReplicadMesh
                  {...{
                    mesh,
                    isSolid: solidParam,
                    setOutdatedMesh,
                    setProcessing,
                  }}
                />
                <PartHighlight />
                <FrameToolpaths />
              </ThreeContext>
            ) : (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  fontSize: "1em",
                }}
              >
                Loading...
              </div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

export default runMode;
