import React, { useEffect, useState, useRef } from "react";
import useWindowSize, { getWindowSize } from "../../hooks/useWindowSize.js";
import GlobalVariables from "../../js/globalvariables.js";
import PreviewBackButton from "../secondary/PreviewBackButton.jsx";
import FlowCanvas from "./flowCanvas.jsx";
import BomMenu from "../secondary/BomMenu.jsx";
import LowerHalf from "./lowerHalf.jsx";
import EditorPanel from "../secondary/EditorPanel.jsx";
import FabricateFlow from "../secondary/FabricateFlow.jsx";
import EditorViewButtons from "../secondary/EditorViewButtons.jsx";
import { fabricationIsOpen } from "../../molecules/fabrication.js";
import { useEditorPanel } from "../../hooks/useEditorPanel.js";
import { useViewFilter } from "../../hooks/useViewFilter.js";
import CodeWindow from "../secondary/codeWindow.jsx";
import { useParams, useNavigate } from "react-router-dom";
import TopBar from "../secondary/TopBar.jsx";
import CanvasSwitch from "../secondary/CanvasSwitch.jsx";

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
import { panelDockHeight, TOP_BAR_HEIGHT } from "../../js/editorLayout.js";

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
    projectLoadCount,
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
    GlobalVariables.isMobile() && !panelDockHeight(getWindowSize())
      ? "none"
      : "params",
  );

  const windowSize = useWindowSize();

  /** Checks if activeAtom is topLevel to render goUp button */
  useEffect(() => {
    if (activeAtom && activeAtom.atomType === "Molecule") {
      setTop(!activeAtom.topLevel);
    }
  }, [activeAtom]);

  const panelRef = useRef();

  const forwardKeyToPanel = (event) => {
    if (panelRef.current && panelRef.current.triggerPanelKeyDown) {
      panelRef.current.triggerPanelKeyDown(event);
    }
  };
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

    // The keys are for the bars there
    if (!GlobalVariables.ctrlDown && !fabricationIsOpen()) forwardKeyToPanel(e);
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

  // Opening it sets the active atom, which renders this again
  const inFabricate = fabricationIsOpen();
  const dockHeight = panelDockHeight(windowSize);
  const panel = useEditorPanel(
    windowSize,
    dockHeight,
    // There's nothing to add here
    expandedMenu === "git-search" ? "params" : expandedMenu,
    setExpandedMenu,
  );
  // Here, so that tags are kept in step whatever the panel shows
  const viewFilter = useViewFilter();

  return (
    <>
      <TopBar
        tag="Preview"
        back={
          <PreviewBackButton
            owner={owner}
            repoName={repoName}
            onLeave={() => {
              setIsReturningFromMode(true);
              setActiveAtom(GlobalVariables.topLevelMolecule);
            }}
          />
        }
        canvasSwitch={<CanvasSwitch setExpandedMenu={setExpandedMenu} />}
      />
      <EditorPanel {...{ panel, setExpandedMenu, activeAtom }}>
        {panel.tab === "params" ? (
          <ParamsMenu
            embedded
            suggestsAtoms={!inFabricate}
            panelRef={panelRef}
            viewFilter={viewFilter}
          />
        ) : (
          <BomMenu />
        )}
      </EditorPanel>
      <EditorViewButtons {...{ panel, dockHeight }} />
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
          panelWidth: panel.pane.taken,
          hidden: inFabricate,
          redirectType,
          saveProject: null,
          isPreview: true,
        }}
      />
      {inFabricate && (
        <FabricateFlow
          key={GlobalVariables.topLevelMolecule.uniqueID}
          project={GlobalVariables.topLevelMolecule}
          panelWidth={panel.pane.taken}
          setUserNotification={setNotification}
          {...{ windowSize, dockHeight, setExpandedMenu }}
        />
      )}
      <div className="parent flex-parent" id="lowerHalf">
        <LowerHalf
          windowSize={windowSize}
          dockHeight={dockHeight}
          panelWidth={panel.pane.taken}
          followsShown={inFabricate}
          projectLoadCount={projectLoadCount}
          ref={meshRef}
        />
      </div>
    </>
  );
}

export default PreviewCreateMode;
