/**
 * The camera zoom that frames a box of the given size. Shared by the mesh
 * worker, which frames what it meshes, and the main thread, which frames an
 * assembly meshed in shares by several workers (see parallelMesh.js).
 * @param {{width: number, height: number, depth: number}} boundingBox
 * @returns {number}
 */
export function calculateZoom(boundingBox) {
  // Given example bounding box and zoom level
  const exampleBoundingBox = {
    width: 312.0005000624958,
    height: 312.00074999364347,
    depth: 432.0009977339615,
  };
  const exampleZoom = 0.5;

  // Calculate the diagonal length of the given example bounding box
  const exampleDiagonal = Math.sqrt(
    Math.pow(exampleBoundingBox.width, 2) +
      Math.pow(exampleBoundingBox.height, 2) +
      Math.pow(exampleBoundingBox.depth, 2),
  );

  // Calculate the diagonal length of the input bounding box
  const diagonal = Math.sqrt(
    Math.pow(boundingBox.width, 2) +
      Math.pow(boundingBox.height, 2) +
      Math.pow(boundingBox.depth, 2),
  );

  // Calculate the zoom level based on the proportional relationship
  // Apply a margin factor (0.9) to leave visual breathing room around the object
  // This prevents thumbnails from appearing too zoomed in
  // The 0.9 factor means objects fill ~90% of the viewport, providing subtle margins
  const marginFactor = 0.9;
  return (exampleZoom * exampleDiagonal * marginFactor) / diagonal;
}

/**
 * The zoom that frames the box from `min` to `max`. An axis nothing reaches
 * (still at +/-Infinity, as for the z of a sketch) counts as flat.
 * @param {number[]} min
 * @param {number[]} max
 * @returns {number}
 */
export function zoomForBounds(min, max) {
  const size = [0, 1, 2].map((i) =>
    isFinite(min[i]) && isFinite(max[i]) ? max[i] - min[i] : 0,
  );
  return calculateZoom({ width: size[0], height: size[1], depth: size[2] });
}
