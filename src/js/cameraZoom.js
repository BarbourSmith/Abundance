/**
 * The camera zoom that frames a box of the given size. Shared by the mesh
 * worker, which frames what it meshes, and the main thread, which frames an
 * assembly put together from cached part meshes (see partMeshCache.js).
 * @param {{width: number, height: number, depth: number}} boundingBox
 * @returns {number}
 */
export function calculateZoom(boundingBox) {
  try {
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
    const zoom = (exampleZoom * exampleDiagonal * marginFactor) / diagonal;
    return zoom;
  } catch (e) {
    console.error("Error calculating zoom level:", e);
    throw e;
  }
}
