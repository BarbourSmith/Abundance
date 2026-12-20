import React, { useEffect, useState, useRef } from "react";
import GlobalVariables from "../../js/globalvariables.js";
import ChangeMode from "../secondary/ChangeMode.jsx";
import FlowCanvas from "./flowCanvas.jsx";
import BomMenu from "../secondary/BomMenu.jsx";
import LowerHalf from "./lowerHalf.jsx";
import ReadmePanel from "../secondary/ReadmePanel.jsx";
import CodeWindow from "../secondary/codeWindow.jsx";
import { useParams, useNavigate } from "react-router-dom";
import TopBar from "../secondary/TopBar.jsx";

import ParamsMenu from "../secondary/ParamsMenu.jsx";
import { useProgressBar } from "../secondary/ProgressBarManager.jsx";

// Import contexts
import {
  useAuth,
  useAppState,
  useRendering,
  useProject,
  useFileImport,
} from "../../contexts/index.js";
import {
  panelDockHeight,
  sideMenuSpot,
  TOP_BAR_HEIGHT,
} from "../../js/editorLayout.js";
import PanelDock from "../secondary/PanelDock.jsx";

import "../../styles/PreviewCreateMode.css";
/**
 * Preview Create Mode component - displays the flow canvas and nodes for a project
 * that the current user does not own. The TopMenu and save functionality are hidden
 * so the user can explore the project structure without modifying it.
 */
function PreviewCreateMode() {
  // Get context values
  const {
    authorizedUserOcto,
    authRedirectHandler,
    setIsReturningFromMode,
    isRestoringSession,
  } = useAuth();
  const {
    activeAtom,
    setActiveAtom,
    exportPopUp,
    redirectType,
    setNotification,
  } = useAppState();
  const {
    setMesh,
    setWireMesh,
    renderProgress,
    renderBarVisible,
    renderStage,
    solidParam,
    setSolid,
    showTopLevelWireframe,
    setShowTopLevelWireframe,
  } = useRendering();

  const { cad, loadProject, loadProjectManager } = useProject();
  const { fetchFileContent, fetchRawFileContent } = useFileImport();
  const meshRef = useRef();

  // Make meshRef and read-only file functions available globally
  useEffect(() => {
    GlobalVariables.meshRef = meshRef;
    GlobalVariables.fetchFileContent = fetchFileContent;
    GlobalVariables.fetchRawFileContent = fetchRawFileContent;

    return () => {
      GlobalVariables.meshRef = null;
      GlobalVariables.fetchFileContent = null;
      GlobalVariables.fetchRawFileContent = null;
    };
  }, [fetchFileContent, fetchRawFileContent]);

  const navigate = useNavigate();
  const { owner, repoName } = useParams();

  // Register render progress bar
  useProgressBar(
    "render",
    renderBarVisible,
    renderProgress,
    renderStage || "Rendering",
    false,
  );

  const [recomputeProgress, setRecomputeProgress] = useState(0);
  const [recomputeVisible, setRecomputeVisible] = useState(false);

  useProgressBar(
    "recompute",
    recomputeVisible,
    recomputeProgress,
    "Recomputing",
    false,
  );

  /** State for top level molecule */
  const [currentMoleculeTop, setTop] = useState(false);

  /** Load project when URL params change */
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
        setNotification(
          "Can't load/find project: " + (e.message || e),
          "error",
        );
        navigate("/");
      });
  }, [owner, repoName, isRestoringSession]);

  const solidParamRef = useRef(solidParam);
  useEffect(() => {
    solidParamRef.current = solidParam;
  }, [solidParam]);

  const showTopLevelWireframeRef = useRef(showTopLevelWireframe);
  useEffect(() => {
    showTopLevelWireframeRef.current = showTopLevelWireframe;
  }, [showTopLevelWireframe]);

  /** State for menu content collapsing */
  const [expandedMenu, setExpandedMenu] = useState(
    // Where it would cover the model on a small screen, start with it closed
    GlobalVariables.isMobile() &&
      !panelDockHeight({ width: window.innerWidth, height: window.innerHeight })
      ? "none"
      : "params",
  );

  // Initialize state with undefined width/height so server and client renders match
  const [windowSize, setWindowSize] = useState({
    width: 0,
    height: 0,
  });
  useEffect(() => {
    function handleResize() {
      setWindowSize({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    }
    window.addEventListener("resize", handleResize);
    handleResize();
    return () => {
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  /** Checks if activeAtom is topLevel to render goUp button */
  useEffect(() => {
    if (activeAtom && activeAtom.atomType === "Molecule") {
      setTop(!activeAtom.topLevel);
    }
  }, [activeAtom]);

  const panelRef = useRef();
  const gitRef = useRef();

  const forwardKeyToPanel = (event) => {
    if (panelRef.current && panelRef.current.triggerPanelKeyDown) {
      panelRef.current.triggerPanelKeyDown(event);
    }
  };
  const forwardKeyToGitPanel = (event) => {
    if (gitRef.current && gitRef.current.triggerPanelKeyDown) {
      gitRef.current.triggerPanelKeyDown(event);
    }
  };

  const expandedMenuRef = useRef(expandedMenu);
  useEffect(() => {
    expandedMenuRef.current = expandedMenu;
  }, [expandedMenu]);

  /**
   * Handles keydown events (no save shortcut in preview mode).
   */
  const handleKeyDown = (e) => {
    if (!document.getElementById("code-window").classList.contains("code-off"))
      return;

    if (e.key === "Control" || e.key === "Meta") {
      GlobalVariables.ctrlDown = true;
    }

    const shortcutCombos = [
      {
        key: "U",
        action: () => {
          GlobalVariables.currentMolecule.goToParentMolecule();
          setActiveAtom(GlobalVariables.currentMolecule);
        },
      },
      {
        key: "W",
        action: () => {
          setSolid(!solidParamRef.current);
        },
      },
      {
        key: "A",
        action: () => {
          setShowTopLevelWireframe(!showTopLevelWireframeRef.current);
        },
      },
    ];
    if ((e.ctrlKey || e.metaKey) && e.shiftKey) {
      for (const combo of shortcutCombos) {
        if (e.key === combo.key) {
          e.preventDefault();
          combo.action();
          return;
        }
      }
    }

    if (
      (e.key === "Alt" || e.key === "AltGraph") &&
      !GlobalVariables.ctrlDown
    ) {
      setExpandedMenu(
        expandedMenuRef.current === "git-search" ? "params" : "git-search",
      );
    } else {
      if (
        expandedMenuRef.current === "git-search" &&
        !GlobalVariables.ctrlDown
      ) {
        forwardKeyToGitPanel(e);
      }
      if (
        expandedMenuRef.current !== "git-search" &&
        !GlobalVariables.ctrlDown
      ) {
        forwardKeyToPanel(e);
      }
    }
  };

  const handleKeyUp = (e) => {
    if (e.key === "Control" || e.key === "Meta") {
      GlobalVariables.ctrlDown = false;
    }
  };

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  useEffect(() => {
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, []);

  const screenHeight = window.innerHeight;
  const dockHeight = panelDockHeight(windowSize);

  return (
    <>
      <TopBar tag="Preview" setExpandedMenu={setExpandedMenu} />
      <PanelDock height={dockHeight}>
        <ParamsMenu
          position={sideMenuSpot(windowSize, 0)}
          id={"atom-create-params-panel"}
          contentCollapsed={expandedMenu !== "params"}
          setContentCollapsed={() => setExpandedMenu("params")}
          panelRef={panelRef}
          closeMenu={() => setExpandedMenu("none")}
          initialCollapsed={true}
          collapsedOffset={[45, 0]}
        />
        <BomMenu
          id="atom-bom-panel"
          position={sideMenuSpot(windowSize, 1)}
          contentCollapsed={expandedMenu !== "bom"}
          setContentCollapsed={() => setExpandedMenu("bom")}
          closeMenu={() => setExpandedMenu("none")}
          collapsedOffset={[45, -45]}
        />
        <ReadmePanel
          activeAtom={activeAtom}
          id="atom-readme-panel"
          position={sideMenuSpot(windowSize, 2)}
          contentCollapsed={expandedMenu !== "readme"}
          setContentCollapsed={() => setExpandedMenu("readme")}
          closeMenu={() => setExpandedMenu("none")}
          initialCollapsed={true}
          maxHeight={screenHeight / 2}
          collapsedOffset={[45, -90]}
        />
      </PanelDock>
      <ChangeMode
        setActiveAtom={setActiveAtom}
        buttons={[
          {
            key: "preview-to-run",
            action: "preview-back",
            id: "back-to-run-mode-btn",
            wrapperClassName: "back-to-runmode",
            iconRotation: -90,
          },
        ]}
        setIsReturningFromMode={setIsReturningFromMode}
      />
      <CodeWindow {...{ activeAtom }} />
      <FlowCanvas
        {...{
          activeAtom,
          authorizedUserOcto,
          setActiveAtom,
          setSavePopUp: () => {},
          setSaveState: () => {},
          setTop,
          shortCuts: {},
          setMesh,
          cad,
          setWireMesh,
          setUserNotification: setNotification,
          setExpandedMenu,
          windowSize,
          topInset: TOP_BAR_HEIGHT,
          dockHeight,
          redirectType,
          saveProject: null,
          isPreview: true,
        }}
      />
      <div className="parent flex-parent" id="lowerHalf">
        <LowerHalf
          windowSize={windowSize}
          dockHeight={dockHeight}
          ref={meshRef}
        />
      </div>
    </>
  );
}

export default PreviewCreateMode;
