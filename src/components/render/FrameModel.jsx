import { useEffect, useLayoutEffect, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { useRendering } from "../../contexts/RenderingContext.jsx";
import { fitsWell, look, meshBounds, viewOf } from "../../js/frameView.js";

const SHARE = 0.75; // how much of the view the model fills

/**
 * Puts the model in the middle of the view when it opens, when the view
 * changes size, and when a change makes it too big or too small for the view. Once someone has
 * moved the view it stays where they put it.
 * @prop {number} cameraZoom - The view's own zoom, which this replaces
 * @prop {number} opened - Changes when a project opens
 */
export default function FrameModel({ cameraZoom, opened }) {
  const { mesh, nonReplicadGeometry } = useRendering();
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls);
  const size = useThree((state) => state.size);
  const invalidate = useThree((state) => state.invalidate);
  const toolpathsShown = Boolean(nonReplicadGeometry?.hideMainMesh);

  const moved = useRef(false);
  const framedFor = useRef(null);

  useLayoutEffect(() => {
    moved.current = false;
    framedFor.current = null;
  }, [opened]);

  useEffect(() => {
    if (!controls || toolpathsShown) return;
    const onStart = () => (moved.current = true);
    controls.addEventListener("start", onStart);
    return () => controls.removeEventListener("start", onStart);
  }, [controls, toolpathsShown]);

  useLayoutEffect(() => {
    if (!controls || toolpathsShown || moved.current) return;
    const box = meshBounds(mesh);
    if (box.isEmpty()) return;
    const view = { camera, controls, size };
    const framing = [cameraZoom, size.width, size.height].join();
    if (framedFor.current === framing && fitsWell(view, box)) return;
    framedFor.current = framing;
    look(view, viewOf(view, box, SHARE));
    invalidate();
  }, [mesh, controls, camera, size, cameraZoom, toolpathsShown, opened]);

  return null;
}
