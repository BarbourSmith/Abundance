import React, { Suspense, useRef, useEffect, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { Grid, OrthographicCamera } from "@react-three/drei";
import * as THREE from "three";
import Controls from "./ThreeControls.jsx";
import { useRendering } from "../../contexts/index.js";
import ScreenshotCaptureComponent from "./ScreenshotCaptureComponent.jsx";
import CameraClipping from "./CameraClipping.jsx";

// We change the default orientation - threejs tends to use Y are the height,
// while replicad uses Z. This is mostly a representation default.

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

// Run mode picks its zoom to fit the model, and at some zooms every line
// thinner than a pixel falls between the pixels. Lighter, so it looks the same.
const WHOLE_PIXEL_LINES = {
  cellThickness: 1,
  sectionThickness: 1,
  cellColor: "#bdb6c4",
  sectionColor: "#9b9b9a",
};

/** `orbitControl` keeps the X, Y, Z control when the axes are hidden. */
export default function ext({ children, cameraZoom, orbitControl = false }) {
  const { outdatedMesh, gridParam, axesParam } = useRendering();

  const dpr = Math.min(window.devicePixelRatio, 2);
  let backColor = outdatedMesh ? "#ababab" : "#f5f5f5";

  const cameraRef = useRef();
  const [gridScale, setGridScale] = useState(10 / cameraZoom);

  const [cellSection, setCellSection] = useState(100);
  const [axesScale, setAxesScale] = useState(0.3);

  useEffect(() => {
    if (gridScale < 10) {
      setCellSection(1);
    } else if (gridScale < 100) {
      setCellSection(10);
    } else if (gridScale < 1000) {
      setCellSection(100);
    }
    setAxesScale(gridScale / 2);
  }, [gridScale, cameraZoom]);

  // Registered once per mount. This used to be added on every render without
  // ever being removed, so each re-render stacked another wheel handler.
  useEffect(() => {
    let previousZoomLevel = cameraZoom;
    const onWheel = () => {
      if (cameraRef.current) {
        // Check if the zoom level change is greater than 3 points
        if (Math.abs(cameraRef.current.zoom - previousZoomLevel) > 3) {
          previousZoomLevel = cameraRef.current.zoom; // Update the previous zoom level
          setGridScale(50 / cameraRef.current.zoom);
        }
      }
    };
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => window.removeEventListener("wheel", onWheel);
  }, [cameraZoom]);

  return (
    <Suspense fallback={null}>
      <Canvas
        id="threeCanvas"
        style={{
          backgroundColor: backColor,
        }}
        dpr={dpr}
        // Render only when something changed. Controls, prop updates, and
        // the mesh components call invalidate() to request a frame.
        frameloop="demand"
        shadows={true}
        raycaster={{ params: { Line: { threshold: 0.02 } } }}
        onCreated={({ gl, invalidate }) => {
          // The browser can drop the WebGL context (sleep, a GPU reset) and
          // give it back with an empty canvas, which nothing else redraws.
          gl.domElement.addEventListener("webglcontextrestored", () =>
            invalidate(),
          );
        }}
      >
        <OrthographicCamera
          ref={cameraRef}
          makeDefault={true}
          near={0.1}
          pov={1000}
          far={90000}
          zoom={cameraZoom}
          position={[0, -5000, 3000]}
        />
        <CameraClipping />
        {gridParam ? (
          <Grid
            name="grid"
            position={[0, 0, 0]}
            cellSize={cellSection}
            args={[10000, 10000]}
            cellColor={"#726482"}
            fadeFrom={0}
            lineColor={"#3b3a39"}
            sectionColor={"#3b3a39"}
            sectionThickness={0.5}
            fadeDistance={9000}
            rotation={[Math.PI / 2, 0, 0]}
            sectionSize={cellSection * 10}
            {...(orbitControl ? WHOLE_PIXEL_LINES : {})}
          />
        ) : null}

        <Controls
          name="controls"
          axesParam={axesParam}
          showGizmo={orbitControl || axesParam}
          enableDamping={false}
        ></Controls>

        {!outdatedMesh ? (
          <ambientLight intensity={0.9} />
        ) : (
          <ambientLight intensity={0.4} />
        )}

        <ScreenshotCaptureComponent />

        {children}
      </Canvas>
    </Suspense>
  );
}
