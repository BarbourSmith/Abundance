import * as THREE from "three";
import { referenceBounds } from "./referenceItems.js";

/**
 * The box around what is drawn of a model.
 * @param {object[]} entries - Display mesh entries, from the rendering context
 * @param {object} [options]
 * @param {boolean} [options.placeholder] - Measure the "No output to display"
 *   text too, which is otherwise left out
 * @returns {THREE.Box3} Empty if nothing is drawn
 */
export function meshBounds(entries, { placeholder = false } = {}) {
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry.placeholder && !placeholder) continue;
    const points = entry.faces?.vertices ?? entry.edges?.lines ?? [];
    for (let i = 0; i + 2 < points.length; i += 3) {
      box.expandByPoint(point.set(points[i], points[i + 1], points[i + 2]));
    }
  }
  return box;
}

/** Grows a box to hold references (images, PDF pages, 3D models) too. */
export function growToReferences(box, items) {
  for (const item of items ?? []) {
    const { min, max } = referenceBounds(item);
    box.expandByPoint(new THREE.Vector3(...min));
    box.expandByPoint(new THREE.Vector3(...max));
  }
  return box;
}

/** The box as the camera is turned to see it, in its own directions. */
function asSeen(camera, box) {
  const turn = camera.quaternion.clone().invert();
  const seen = new THREE.Box3();
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y])
      for (const z of [box.min.z, box.max.z])
        seen.expandByPoint(new THREE.Vector3(x, y, z).applyQuaternion(turn));
  return seen;
}

/**
 * Where to look to have a box in the middle of the view, from the same side.
 * @param {{camera: object, controls: object, size: object}} view
 * @param {THREE.Box3} box
 * @param {number} share - How much of the view it fills
 * @returns {{position: THREE.Vector3, target: THREE.Vector3, zoom: number}}
 */
export function viewOf({ camera, controls, size }, box, share) {
  const center = box.getCenter(new THREE.Vector3());
  const extent = asSeen(camera, box).getSize(new THREE.Vector3());
  return {
    position: camera.position.clone().add(center).sub(controls.target),
    target: center,
    zoom:
      share *
      Math.min(
        size.width / Math.max(extent.x, 1e-6),
        size.height / Math.max(extent.y, 1e-6),
      ),
  };
}

/** Whether all of a box is in the view. */
export function isInView({ camera, size }, box) {
  const seen = asSeen(camera, box);
  const middle = camera.position
    .clone()
    .applyQuaternion(camera.quaternion.clone().invert());
  const [halfWidth, halfHeight] = [size.width, size.height].map(
    (length) => length / 2 / camera.zoom,
  );
  return (
    seen.min.x >= middle.x - halfWidth &&
    seen.max.x <= middle.x + halfWidth &&
    seen.min.y >= middle.y - halfHeight &&
    seen.max.y <= middle.y + halfHeight
  );
}

/** Whether a box is all in the view, and fills at least half of it. */
export function fitsWell(view, box) {
  return isInView(view, box) && view.camera.zoom >= viewOf(view, box, 0.5).zoom;
}

/** Where the view is looking now, to go back to with look. */
export function lookOf({ camera, controls }) {
  return {
    position: camera.position.clone(),
    target: controls.target.clone(),
    zoom: camera.zoom,
  };
}

/** Looks there. */
export function look({ camera, controls }, { position, target, zoom }) {
  camera.position.copy(position);
  controls.target.copy(target);
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
  controls.update();
}
