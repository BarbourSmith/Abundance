import React, {
  memo,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
} from "react";
import GlobalVariables from "../../js/globalvariables.js";
import { ObservableEntity } from "../../prototypes/observableEntity.js";
import { createCMenu, cmenu } from "../../js/NewMenu.js";
import { DeleteAtomsCommand } from "../../js/undoCommands.js";
import { useNavigate } from "react-router-dom";
import NavigateToMoleculeDialog from "../secondary/NavigateToMoleculeDialog.jsx";
import PreviewMoleculeDialog from "../secondary/PreviewMoleculeDialog.jsx";
import {
  flowCanvasPane,
  flowCanvasWidth,
  isSideBySide,
} from "../../js/editorLayout.js";
import { sizeCanvas, watchPixelRatio } from "../../js/canvasResolution.js";
import { drawMarkedAtoms } from "../../js/changeMarks.js";
import {
  setViewExpanded,
  useViewExpanded,
} from "../../hooks/useViewExpanded.js";

import "../../styles/flowCanvas.css";

// Dragging this close to the side of a canvas that scrolls, in pixels,
// scrolls it by this much a frame
const EDGE = 36;
const EDGE_STEP = 7;

export default memo(function FlowCanvas({
  setActiveAtom,
  shortCuts,
  authorizedUserOcto,
  setUserNotification,
  setExpandedMenu,
  windowSize,
  topInset = 0,
  dockHeight = 0,
  panelWidth = 0, // what a panel at the 3D view's left takes
  redirectType,
  saveProject,
  setSaveState,
  setSavePopUp,
  isPreview = false,
  marks = null, // what a comparison marks on the atoms (see changeMarks.js)
}) {
  /** State for github molecule search input */
  const [isHovering, setIsHovering] = useState(false);
  const [search, setSearch] = useState("");

  const [isShortcut, setIsShortcutTriggered] = useState(false);

  /** State for GitHub molecule dialogs */
  const [navigateDialogOpen, setNavigateDialogOpen] = useState(false);
  const [previewDialogOpen, setPreviewDialogOpen] = useState(false);
  const [moleculeDialogData, setMoleculeDialogData] = useState({
    owner: "",
    repoName: "",
    moleculeName: "",
  });

  const [projectEmpty, setProjectEmpty] = useState(false);

  const canvasRef = useRef(null);
  const circleMenu = useRef(null);
  const navigate = useNavigate();
  let lastTouchMove = null;
  let longPressTimer = useRef(null);
  let touchStartPos = useRef({ x: 0, y: 0 });
  const size = windowSize ?? { width: 0, height: 0 };
  const pane = flowCanvasPane(size, topInset, dockHeight, panelWidth);
  const canvasHeight = pane.height;
  // Wider than its place on a phone, where it scrolls sideways
  const canvasWidth = flowCanvasWidth(pane.width, canvasHeight);
  const scrollerRef = useRef(null);
  // Where the pointer is while it drags an atom or a wire, else null
  const dragRef = useRef(null);
  // How far each molecule was scrolled, and the one showing
  const scrolledRef = useRef({ molecule: null, left: new WeakMap() });

  const viewExpanded = useViewExpanded();
  // A project always opens with the canvas showing
  useEffect(() => () => setViewExpanded(false), []);

  // Double tap detection
  let lastTapTime = useRef(0);
  let lastTapPosition = useRef({ x: 0, y: 0 });
  let doubleTapDelay = 300; // milliseconds
  let doubleTapRadius = 20; // pixel radius for considering taps to be at the same position

  useEffect(() => {
    GlobalVariables.canvas = canvasRef;
    GlobalVariables.c = canvasRef.current.getContext("2d");

    // Initialize all atoms with the canvas context so they can measure text
    if (GlobalVariables.currentAWSnode && GlobalVariables.currentMolecule) {
      GlobalVariables.currentMolecule?.nodesOnTheScreen.forEach((atom) => {
        atom.update();
      });
    }
  }, []);

  useEffect(() => {
    // Scroll the canvas with a finger, unless it's dragging something. React's
    // own touch listeners can't stop the scrolling.
    const onTouchMove = (event) => {
      if (dragRef.current && event.cancelable) event.preventDefault();
    };
    const canvas = canvasRef.current;
    canvas.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => canvas.removeEventListener("touchmove", onTouchMove);
  }, []);

  useLayoutEffect(() => {
    if (!canvasRef.current || !windowSize) return;
    const resize = () => {
      sizeCanvas(canvasRef.current, canvasWidth, canvasHeight);
      canvasDirtyRef.current = true;
    };
    resize();
    return watchPixelRatio(resize);
  }, [windowSize, canvasWidth, canvasHeight]);

  /** Handle GitHub molecule navigation and preview dialogs */
  useEffect(() => {
    const handleNavigateRequest = (event) => {
      setMoleculeDialogData({
        owner: event.detail.owner,
        repoName: event.detail.repoName,
        moleculeName: event.detail.moleculeName,
      });
      setNavigateDialogOpen(true);
    };

    const handlePreviewRequest = (event) => {
      setMoleculeDialogData({
        owner: event.detail.owner,
        repoName: event.detail.repoName,
        moleculeName: event.detail.moleculeName,
      });
      setPreviewDialogOpen(true);
    };

    window.addEventListener(
      "github-molecule-navigate-request",
      handleNavigateRequest,
    );
    window.addEventListener(
      "github-molecule-preview-request",
      handlePreviewRequest,
    );

    return () => {
      window.removeEventListener(
        "github-molecule-navigate-request",
        handleNavigateRequest,
      );
      window.removeEventListener(
        "github-molecule-preview-request",
        handlePreviewRequest,
      );
    };
  }, [GlobalVariables.currentAWSnode]);

  const draw = () => {
    const canvasSize = GlobalVariables.canvasSize;
    if (!canvasSize) return; // this view is going away, or the next one coming up

    // Open a molecule at its start, and come back to where it was left
    const scrolled = scrolledRef.current;
    const molecule = GlobalVariables.currentMolecule;
    if (molecule && molecule !== scrolled.molecule && scrollerRef.current) {
      if (scrolled.molecule) {
        scrolled.left.set(scrolled.molecule, scrollerRef.current.scrollLeft);
      }
      scrolled.molecule = molecule;
      scrollerRef.current.scrollLeft = scrolled.left.get(molecule) ?? 0;
    }

    GlobalVariables.c.clearRect(0, 0, canvasSize.width, canvasSize.height);

    if (marks) {
      drawMarkedAtoms(molecule, marks);
      return;
    }
    molecule?.nodesOnTheScreen.forEach((atom) => {
      atom.update();
    });
  };

  /**
   * Helper function to convert viewport coordinates to canvas-relative coordinates
   * This is necessary because when the on-screen keyboard appears, the page can scroll
   * and touch coordinates (clientX/clientY) are relative to the viewport, not the canvas
   */
  const getCanvasCoordinates = (clientX, clientY) => {
    if (!canvasRef.current) {
      return { x: clientX, y: clientY };
    }
    // Trigger layout reflow to ensure getBoundingClientRect returns current values
    void canvasRef.current.offsetHeight;

    const rect = canvasRef.current.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  };

  const mouseMove = (e) => {
    if (e.touches && e.touches.length > 0) {
      // Set touchInterface flag to true when touch is detected
      GlobalVariables.touchInterface = true;

      lastTouchMove = e;
      e.clientX = e.touches[0].clientX;
      e.clientY = e.touches[0].clientY;

      // Cancel long press if finger moved significantly (more than 10 pixels)
      if (longPressTimer.current && touchStartPos.current) {
        const moveDistance = Math.sqrt(
          Math.pow(e.clientX - touchStartPos.current.x, 2) +
            Math.pow(e.clientY - touchStartPos.current.y, 2),
        );

        if (moveDistance > 10) {
          clearTimeout(longPressTimer.current);
          longPressTimer.current = null;
        }
      }
    }

    // Skip if clientX/Y are not defined (can happen when touchend fires with no coordinates)
    if (e.clientX === undefined || e.clientY === undefined) {
      return;
    }

    if (dragRef.current) dragRef.current = { x: e.clientX, y: e.clientY };
    moveTo(e.clientX, e.clientY);
  };

  const moveTo = (clientX, clientY) => {
    // Convert viewport coordinates to canvas-relative coordinates
    const canvasCoords = getCanvasCoordinates(clientX, clientY);

    // There's none for a moment when versions are compared
    GlobalVariables.currentMolecule?.nodesOnTheScreen.forEach((molecule) => {
      molecule.mouseMove(canvasCoords.x, canvasCoords.y);
    });
  };

  /** Scroll towards the side of the canvas that something is dragged to. */
  const scrollAtEdge = () => {
    const scroller = scrollerRef.current;
    const drag = dragRef.current;
    if (!drag || !scroller) return;
    const { left, right } = scroller.getBoundingClientRect();
    const before = scroller.scrollLeft;
    if (drag.x < left + EDGE) scroller.scrollLeft -= EDGE_STEP;
    else if (drag.x > right - EDGE) scroller.scrollLeft += EDGE_STEP;
    if (scroller.scrollLeft !== before) {
      moveTo(drag.x, drag.y);
      canvasDirtyRef.current = true;
    }
  };

  /* Paste function to handle atom and connector pasting logic */
  const Paste = () => {
    // Deselect all currently selected atoms before pasting
    GlobalVariables.currentMolecule.nodesOnTheScreen.forEach((atom) => {
      atom.selected = false;
    });

    GlobalVariables.currentMolecule.placeCopies({
      allAtoms: GlobalVariables.atomsSelected,
      allConnectors: GlobalVariables.connectorsSelected,
    });
  };

  const keyDown = async (e) => {
    if (GlobalVariables.readOnlyReason) return;
    if (e.key == "Backspace" || e.key == "Delete") {
      e.stopPropagation();

      // Capture selected atoms and their external connectors before deletion
      const selectedAtoms =
        GlobalVariables.currentMolecule.nodesOnTheScreen.filter(
          (a) => a.selected,
        );
      if (selectedAtoms.length > 0) {
        const atomSnapshots = selectedAtoms.map((a) => a.serialize());
        const connectorSnapshots = [];
        selectedAtoms.forEach((atom) => {
          // Outgoing connectors to non-selected atoms
          if (atom.output) {
            atom.output.connectors.forEach((conn) => {
              if (
                !selectedAtoms.includes(conn.attachmentPoint2.parentMolecule)
              ) {
                connectorSnapshots.push({
                  ap1ID: atom.uniqueID,
                  ap2ID: conn.attachmentPoint2.parentMolecule.uniqueID,
                  ap2Name: conn.attachmentPoint2.name,
                });
              }
            });
          }
          // Incoming connectors from non-selected atoms
          atom.inputs.forEach((input) => {
            input.connectors.forEach((conn) => {
              if (
                !selectedAtoms.includes(conn.attachmentPoint1.parentMolecule)
              ) {
                connectorSnapshots.push({
                  ap1ID: conn.attachmentPoint1.parentMolecule.uniqueID,
                  ap2ID: atom.uniqueID,
                  ap2Name: input.name,
                });
              }
            });
          });
        });
        GlobalVariables.pushUndoCommand(
          new DeleteAtomsCommand(
            atomSnapshots,
            connectorSnapshots,
            GlobalVariables.currentMolecule,
          ),
        );
      }

      // Delete selected atoms without clearing the clipboard (atomsSelected)
      // Use a local variable instead of reusing atomsSelected which stores copied atoms
      const atomsToDelete = [];
      GlobalVariables.currentMolecule.nodesOnTheScreen.forEach((atom) => {
        if (atom.selected) {
          atomsToDelete.push(atom);
        }
      });
      atomsToDelete.forEach((item) => {
        item.deleteByUser();
      });
      //every time a key is pressed
      GlobalVariables.currentMolecule.nodesOnTheScreen.forEach((molecule) => {
        molecule.keyPress(e.key);
      });
      setActiveAtom(GlobalVariables.currentMolecule);
    }

    if (GlobalVariables.ctrlDown && shortCuts.hasOwnProperty([e.key])) {
      e.preventDefault();
      // Undo
      if (e.key == "z") {
        const notifyUndo = (message) =>
          setUserNotification?.(message, "notice", 3000);
        const hadUndoHistory = GlobalVariables.undoCommandStack.length > 0;

        const command = await GlobalVariables.currentMolecule.undo();

        if (command) {
          notifyUndo(`Undone: ${command.description}`);
        } else if (hadUndoHistory) {
          notifyUndo("Undone: Previous action");
        } else {
          notifyUndo("No action to undo");
        }
      }
      //Copy & Paste
      else if (e.key == "c") {
        GlobalVariables.atomsSelected = [];
        GlobalVariables.connectorsSelected = [];
        // Ctrl+C: Enhanced copy with connectors
        GlobalVariables.currentMolecule.copyWithConnectors();
      } else if (e.key == "v") {
        Paste();
      }

      // Move selected atoms to new molecule with connectors
      else if (e.key == "m") {
        GlobalVariables.currentMolecule.moveSelectedAtomsToMolecule();
      }
      //Opens menu to search for github molecule
      else if (e.key == "g") {
        setExpandedMenu("git-search");
        setIsShortcutTriggered(true); // Set the shortcut flag
        GlobalVariables.ctrlDown = false;
      } else {
        GlobalVariables.currentMolecule.placeAtom(
          {
            parentMolecule: GlobalVariables.currentMolecule,
            x: 0.5,
            y: 0.5,
            parent: GlobalVariables.currentMolecule,
            atomType: `${shortCuts[e.key]}`,
            uniqueID: GlobalVariables.generateUniqueID(),
          },
          true,
        );
      }
    }
  };

  const keyUp = (e) => {
    if (e.key == "Shift") {
      GlobalVariables.shiftDown = false;
    }
  };

  /**
   * Called by mouse down
   */
  const onMouseDown = (event) => {
    // Clear any existing long press timer
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }

    if (event.touches) {
      // Set touchInterface flag to true when touch is detected
      GlobalVariables.touchInterface = true;

      // Store the initial touch position
      touchStartPos.current = {
        x: event.touches[0].clientX,
        y: event.touches[0].clientY,
      };

      // Set clientX/Y for event handling
      event.clientX = event.touches[0].clientX;
      event.clientY = event.touches[0].clientY;

      // Double tap detection
      const currentTime = new Date().getTime();
      const tapTimeDiff = currentTime - lastTapTime.current;

      // Check if this tap is within time and distance thresholds of last tap
      if (tapTimeDiff < doubleTapDelay) {
        // Calculate distance between current tap and last tap
        const tapDistance = Math.sqrt(
          Math.pow(event.clientX - lastTapPosition.current.x, 2) +
            Math.pow(event.clientY - lastTapPosition.current.y, 2),
        );

        // If within radius, consider it a double tap
        if (tapDistance < doubleTapRadius) {
          // This is a double tap
          onDoubleClick(event);
          lastTapTime.current = 0; // Reset the timer
          return;
        }
      }

      // Save this tap's time and position for potential double tap detection
      lastTapTime.current = currentTime;
      lastTapPosition.current = { x: event.clientX, y: event.clientY };

      // Start a long press timer for touch events (700ms is a common duration for long press)
      longPressTimer.current = setTimeout(() => {
        longPressTimer.current = null;
        if (isPreview) return; // as for a right click below
        // When timer completes, show the circular menu at touch position
        cmenu.show([touchStartPos.current.x, touchStartPos.current.y], false);
      }, 500);
    } else {
      // For mouse events, don't start a long press timer
      longPressTimer.current = null;
    }

    // if it's a right click show the circular menu (disabled in preview mode)
    var isRightMB;
    if ("which" in event) {
      // Gecko (Firefox), WebKit (Safari/Chrome) & Opera
      isRightMB = event.which == 3;
    } else if ("button" in event) {
      // IE, Opera
      isRightMB = event.button == 2;
    }
    // if it's a right click show the circular menu
    if (isRightMB) {
      // In preview mode, disable the circular menu
      if (isPreview) {
        return;
      }
      var doubleClick = false;
      cmenu.show([event.clientX, event.clientY], doubleClick);
      return;
    } else {
      cmenu.hide();

      setIsShortcutTriggered(false);
      setIsHovering(false);
      setSearch("");

      // Convert viewport coordinates to canvas-relative coordinates
      const canvasCoords = getCanvasCoordinates(event.clientX, event.clientY);

      var clickHandledByMolecule = false;
      var activeAtom = null;
      /*Run through all the atoms on the screen and decide if one was clicked*/
      // Iterate in reverse order to give priority to newer atoms
      for (
        let i = GlobalVariables.currentMolecule.nodesOnTheScreen.length - 1;
        i >= 0;
        i--
      ) {
        const molecule = GlobalVariables.currentMolecule.nodesOnTheScreen[i];
        let atomClicked;

        atomClicked = molecule.clickDown(
          canvasCoords.x,
          canvasCoords.y,
          clickHandledByMolecule,
        );
        if (atomClicked !== undefined && !clickHandledByMolecule) {
          activeAtom = atomClicked;
          /* Clicked atom is now the active atom */
          GlobalVariables.currentMolecule.selected = false;
          clickHandledByMolecule = true;
        }
      }

      const dragging = GlobalVariables.currentMolecule.nodesOnTheScreen.some(
        (atom) =>
          atom.isMoving ||
          atom.output?.connectors?.some((connector) => connector.isMoving),
      );
      dragRef.current = dragging
        ? { x: event.clientX, y: event.clientY }
        : null;

      // Clicking away from the atom that's picking on the model (an Input's
      // part/edge/face selection, a Label's pick) ends the pick. Done here,
      // once the clicked atom is known, so leaving selection mode can't redraw
      // the old atom over the one just clicked.
      const picking = GlobalVariables.selectionModeAtom;
      if (
        picking &&
        !GlobalVariables.ctrlDown &&
        picking.parent !== activeAtom
      ) {
        GlobalVariables.exitSelectionMode();
        activeAtom?.sendToRender();
      }

      // Set the active atom after all atoms have been processed
      if (activeAtom) {
        /* If it's an unloaded GitHub molecule, show GitHub search menu otherwise show params */
        if (
          activeAtom.atomType == "GitHubMolecule" &&
          activeAtom.parentRepo == null
        ) {
          // Show GitHub-specific options
          setExpandedMenu("git-search");
        } else if (activeAtom.atomType === "FinishedDesign") {
          setExpandedMenu("bom"); // it stands for the whole project
        } else {
          setExpandedMenu("params");
        }
        setActiveAtom(activeAtom);
      }
      //
      //Draw the selection box
      if (
        !clickHandledByMolecule &&
        GlobalVariables.ctrlDown &&
        !GlobalVariables.readOnlyReason
      ) {
        GlobalVariables.currentMolecule
          .placeAtom(
            {
              parentMolecule: GlobalVariables.currentMolecule,
              x: GlobalVariables.pixelsToWidth(canvasCoords.x),
              y: GlobalVariables.pixelsToHeight(canvasCoords.y),
              parent: GlobalVariables.currentMolecule,
              name: "Box",
              atomType: "Box",
            },
            false, // Don't pass to undo
          )
          .then((newAtom) => {});
      }

      // A finger on the background may be about to scroll. If it only taps, the
      // browser sends a mouse click after it.
      if (!clickHandledByMolecule && !event.touches) {
        /* Background click - molecule is active atom */
        setActiveAtom(GlobalVariables.currentMolecule);
        setExpandedMenu(
          GlobalVariables.currentMolecule.isFabrication ? "bom" : "params",
        );
        GlobalVariables.currentMolecule.selected = true;
        GlobalVariables.currentMolecule.sendToRender();
      }
    }
  };

  /*Handles click on a molecule - go down level*/
  const onDoubleClick = (event) => {
    // Cancel long press timer on double click
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }

    // Handle touch events
    if (event.touches && event.touches.length > 0) {
      event.clientX = event.touches[0].clientX;
      event.clientY = event.touches[0].clientY;
    } else if (event.changedTouches && event.changedTouches.length > 0) {
      event.clientX = event.changedTouches[0].clientX;
      event.clientY = event.changedTouches[0].clientY;
    }

    // Convert viewport coordinates to canvas-relative coordinates
    const canvasCoords = getCanvasCoordinates(event.clientX, event.clientY);

    // Snapshot the nodes so diving into a molecule doesn't make the loop
    // continue over the new molecule's children (entering two levels at once)
    const startingMolecule = GlobalVariables.currentMolecule;
    const nodes = [...startingMolecule.nodesOnTheScreen];

    // Iterate in reverse order to give priority to newer atoms
    for (let i = nodes.length - 1; i >= 0; i--) {
      nodes[i]?.doubleClick(canvasCoords.x, canvasCoords.y);
      if (GlobalVariables.currentMolecule !== startingMolecule) {
        break;
      }
    }
  };

  /**
   * Called by mouse up
   */
  const onMouseUp = (event) => {
    dragRef.current = null;
    // Clear long press timer when touch ends
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }

    if (
      lastTouchMove &&
      lastTouchMove.touches &&
      lastTouchMove.touches.length > 0
    ) {
      event.clientX = lastTouchMove.touches[0].clientX;
      event.clientY = lastTouchMove.touches[0].clientY;
    } else if (event.changedTouches && event.changedTouches.length > 0) {
      // For touchend events, touches array is empty, but changedTouches contains the touch that ended
      event.clientX = event.changedTouches[0].clientX;
      event.clientY = event.changedTouches[0].clientY;
    }

    // If no coordinates were set, skip further processing
    if (event.clientX === undefined || event.clientY === undefined) {
      return;
    }

    // Convert viewport coordinates to canvas-relative coordinates
    const canvasCoords = getCanvasCoordinates(event.clientX, event.clientY);

    //every time the mouse button goes up
    GlobalVariables.currentMolecule.nodesOnTheScreen.forEach((molecule) => {
      molecule.clickUp(canvasCoords.x, canvasCoords.y);
    });
    GlobalVariables.currentMolecule.clickUp(canvasCoords.x, canvasCoords.y);
  };

  // The render loop reads the latest draw function through a ref, so it is
  // started once instead of being torn down and restarted on every render.
  const drawRef = useRef(draw);
  drawRef.current = draw;
  // Any React re-render may have changed what the canvas shows.
  const canvasDirtyRef = useRef(true);
  canvasDirtyRef.current = true;

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d");
    let frameCount = 0;
    let animationFrameId;
    let lastEpoch = -1;
    let lastDrawAt = 0;
    // Redrawing every atom at 60fps competes with the rest of the UI on large
    // projects. Redraw only when the user interacted, an atom's status changed,
    // or React re-rendered, plus a slow periodic redraw as a safety net for
    // state changed by other code paths.
    const SAFETY_REDRAW_MS = 250;
    const markDirty = () => {
      canvasDirtyRef.current = true;
    };
    const inputEvents = [
      "pointermove",
      "pointerdown",
      "pointerup",
      "mousemove",
      "mousedown",
      "mouseup",
      "wheel",
      "keydown",
      "keyup",
      "touchstart",
      "touchmove",
      "touchend",
      "resize",
    ];
    inputEvents.forEach((type) =>
      window.addEventListener(type, markDirty, {
        capture: true,
        passive: true,
      }),
    );

    const render = (now = performance.now()) => {
      scrollAtEdge();
      const epoch = ObservableEntity.statusEpoch;
      if (
        canvasDirtyRef.current ||
        epoch !== lastEpoch ||
        now - lastDrawAt >= SAFETY_REDRAW_MS
      ) {
        canvasDirtyRef.current = false;
        lastEpoch = epoch;
        lastDrawAt = now;
        frameCount++;
        drawRef.current(context, frameCount);
        const mol = GlobalVariables.currentMolecule;
        setProjectEmpty(
          !!mol?.topLevel &&
            mol.nodesOnTheScreen.every(
              (a) => a.atomType === "Output" || a.isFabrication,
            ),
        );
      }
      animationFrameId = window.requestAnimationFrame(render);
    };
    render();

    return () => {
      window.cancelAnimationFrame(animationFrameId);
      inputEvents.forEach((type) =>
        window.removeEventListener(type, markDirty, { capture: true }),
      );
    };
  }, []);

  useEffect(() => {
    createCMenu(circleMenu, setExpandedMenu, shortCuts);
  }, []);

  return (
    <>
      <div
        ref={scrollerRef}
        className="flow-canvas-scroller"
        style={{
          width: pane.width,
          marginLeft: pane.left,
          // Unlike display: none, keeps where it's scrolled to
          height: viewExpanded ? 0 : undefined,
        }}
      >
        <canvas
          ref={canvasRef}
          id="flow-canvas"
          className="flow-canvas"
          tabIndex={0}
          style={{
            width: canvasWidth,
            height: canvasHeight,
            visibility: viewExpanded ? "hidden" : undefined,
          }}
          onMouseMove={mouseMove}
          onTouchMove={mouseMove}
          onTouchStart={onMouseDown}
          onMouseDown={onMouseDown}
          onMouseUp={onMouseUp}
          onTouchEnd={onMouseUp}
          onTouchCancel={onMouseUp}
          onDoubleClick={onDoubleClick}
          onKeyUp={keyUp}
          onKeyDown={keyDown}
        ></canvas>
      </div>
      {projectEmpty && !isPreview && !viewExpanded && (
        <div
          className="getting-started-banner"
          role="status"
          style={
            isSideBySide(size) || dockHeight
              ? {
                  top: topInset + canvasHeight / 2,
                  left: pane.left + pane.width / 2,
                }
              : undefined
          }
        >
          {GlobalVariables.isMobile()
            ? "Press and hold to get started"
            : "Right click to get started"}
        </div>
      )}
      <div>
        <div id="circle-menu1" className="cn-menu1" ref={circleMenu}></div>
      </div>

      {/* GitHub molecule dialogs */}
      <NavigateToMoleculeDialog
        isOpen={navigateDialogOpen}
        onClose={() => setNavigateDialogOpen(false)}
        owner={moleculeDialogData.owner}
        repoName={moleculeDialogData.repoName}
        moleculeName={moleculeDialogData.moleculeName}
      />
      <PreviewMoleculeDialog
        isOpen={previewDialogOpen}
        onClose={() => setPreviewDialogOpen(false)}
        owner={moleculeDialogData.owner}
        repoName={moleculeDialogData.repoName}
        moleculeName={moleculeDialogData.moleculeName}
      />
    </>
  );
});
