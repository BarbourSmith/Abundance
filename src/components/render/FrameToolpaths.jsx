import { useLayoutEffect } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import { useRendering } from "../../contexts/RenderingContext.jsx";
import { look, viewOf } from "../../js/frameView.js";

const SHARE = 0.8; // how much of the view the toolpaths fill

/**
 * Brings a cut file's toolpaths into view while they are shown, and then puts
 * the view back. The parts can be anywhere on a sheet many times the size of
 * the model, so a view that fits the model can show none of them.
 */
export default function FrameToolpaths() {
  const { nonReplicadGeometry } = useRendering();
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls);
  const size = useThree((state) => state.size);
  const invalidate = useThree((state) => state.invalidate);
  const shown = nonReplicadGeometry?.hideMainMesh
    ? nonReplicadGeometry.geometry
    : null;
  const toolpaths = shown?.length ? shown : null;

  useLayoutEffect(() => {
    if (!toolpaths || !controls) return;
    const box = new THREE.Box3();
    toolpaths.forEach(
      (object) => object.isObject3D && box.expandByObject(object),
    );
    if (box.isEmpty()) return;

    const view = { camera, controls, size };
    const before = {
      position: camera.position.clone(),
      target: controls.target.clone(),
      zoom: camera.zoom,
    };
    look(view, viewOf(view, box, SHARE));
    invalidate();
    return () => {
      look(view, before);
      invalidate();
    };
  }, [toolpaths, controls, camera]);

  return null;
}
