import React, { memo, useEffect, forwardRef } from "react";
import ThreeContext from "../render/ThreeContext.jsx";
import ReplicadMesh from "../render/ReplicadMesh.jsx";
import WireframeMesh from "../render/WireframeMesh.jsx";
import TopLevelWireframeMesh from "../render/TopLevelWireframeMesh.jsx";
import { useRendering } from "../../contexts/index.js";
import PartHighlight from "../render/PartHighlight.jsx";
import NonReplicadMesh from "../render/NonReplicadMesh.jsx";
import FrameProject from "../render/FrameProject.jsx";
import FrameToolpaths from "../render/FrameToolpaths.jsx";
import ReferenceMeshes from "../render/ReferenceMeshes.jsx";
import { threeDViewPane, TOP_BAR_HEIGHT } from "../../js/editorLayout.js";
import { useViewExpanded } from "../../hooks/useViewExpanded.js";
import ExpandViewButton from "../secondary/ExpandViewButton.jsx";

const LowerHalf = forwardRef(function LowerHalf(
  {
    windowSize,
    fullHeight = false,
    dockHeight = 0,
    panelWidth = 0, // what a panel at its left side takes
    canExpand = true,
    followsShown = false, // fits each thing that is shown, as Fabricate does
    projectLoadCount, // the view is fitted again when it changes
    comparesVersions = false, // shows versions in place of the open project
  },
  ref,
) {
  // With the flow canvas hidden, the 3D view gets the whole window
  const viewExpanded = useViewExpanded();
  const whole = fullHeight
    ? windowSize
    : threeDViewPane(windowSize, viewExpanded, dockHeight, panelWidth);
  const pane = { ...whole, width: whole.width - panelWidth };
  const { wireMesh, wireParam, solidParam, isViewingOutputMesh, selectionModeAtom } =
    useRendering();

  // Where the buttons over the 3D view go (ExpandViewButton.css): from the
  // window's sides, and from its top
  const { buttonsTop } = pane;
  const right = window.innerWidth - whole.width;
  useEffect(() => {
    const { style } = document.documentElement;
    style.setProperty("--view-right", `${right}px`);
    style.setProperty("--view-left", `${panelWidth}px`);
    if (buttonsTop) style.setProperty("--view-buttons-top", `${buttonsTop}px`);
    return () => {
      style.removeProperty("--view-right");
      style.removeProperty("--view-left");
      style.removeProperty("--view-buttons-top");
    };
  }, [right, panelWidth, buttonsTop]);

  return (
    <>
      <div
        className="jscad-container"
        style={{
          width: pane.width,
          height: pane.height,
          marginLeft: panelWidth,
          ...(pane.beside && {
            position: "absolute",
            top: TOP_BAR_HEIGHT,
            left: 0,
          }),
        }}
      >
        <section
          id="threeDView"
          style={{
            width: pane.width,
            height: pane.height,
            position: "relative",
          }}
        >
          {!fullHeight && canExpand && <ExpandViewButton />}
          {selectionModeAtom && (
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                zIndex: 1,
                background: "#1a73e8",
                color: "#fff",
                padding: "6px 12px",
                fontSize: "13px",
                textAlign: "center",
                pointerEvents: "none",
                userSelect: "none",
              }}
            >
              Click parts to select them
            </div>
          )}
          {wireMesh ? (
            <ThreeContext cameraZoom={1}>
              <FrameProject
                hasProject={!comparesVersions}
                opened={projectLoadCount}
                followsShown={followsShown}
              />
              {wireParam && !isViewingOutputMesh && !selectionModeAtom ? (
                <WireframeMesh />
              ) : null}
              <TopLevelWireframeMesh />
              <NonReplicadMesh />
              <ReferenceMeshes />
              <ReplicadMesh isSolid={solidParam} ref={ref} />
              <PartHighlight />
              {/* After it, which puts the view back when it's done */}
              <FrameToolpaths />
            </ThreeContext>
          ) : (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                fontSize: "2em",
              }}
            >
              Loading...
            </div>
          )}
        </section>
      </div>
      <div id="bottom_bar"></div>
    </>
  );
});
export default memo(LowerHalf);
