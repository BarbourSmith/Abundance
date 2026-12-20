import { useLayoutEffect } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import { useRendering } from "../../contexts/RenderingContext.jsx";

const MARGIN = 0.8; // how much of the view the toolpaths fill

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

    const before = {
      position: camera.position.clone(),
      target: controls.target.clone(),
      zoom: camera.zoom,
    };
    const look = ({ position, target, zoom }) => {
      camera.position.copy(position);
      controls.target.copy(target);
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
      controls.update();
      invalidate();
    };

    const center = box.getCenter(new THREE.Vector3());
    // How wide and tall the box is as the camera sees it
    const turn = camera.quaternion.clone().invert();
    const seen = new THREE.Box3();
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z])
          seen.expandByPoint(new THREE.Vector3(x, y, z).applyQuaternion(turn));
    const extent = seen.getSize(new THREE.Vector3());
    look({
      position: before.position.clone().add(center).sub(before.target),
      target: center,
      zoom:
        MARGIN *
        Math.min(
          size.width / Math.max(extent.x, 1e-6),
          size.height / Math.max(extent.y, 1e-6),
        ),
    });
    return () => look(before);
  }, [toolpaths, controls, camera]);

  return null;
}
