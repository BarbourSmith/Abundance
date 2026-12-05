/**
 * Building three.js geometry from display meshes.
 *
 * Display meshes from the part mesh cache hold typed arrays (see
 * partMeshCache.js); meshes from other sources, such as an atom's mesh
 * override or the per-face selection meshes, hold plain arrays.
 * replicad-threejs-helper copies either kind for positions and normals, but
 * it hands a typed index array to three.js as if it were already a
 * BufferAttribute. These wrap it so both kinds work. The geometry gets its
 * own copy of the data, so changing it (as the GLB export does) leaves the
 * cached mesh alone.
 */

import { Uint32BufferAttribute } from "three";
import {
  syncFaces as helperSyncFaces,
  syncLines,
  syncLinesFromFaces,
} from "replicad-threejs-helper";

/**
 * Update a three.js BufferGeometry from a display mesh's faces.
 * @param {import("three").BufferGeometry} geometry
 * @param {object} faces
 * @param {number[]} [highlight]
 */
export function syncFaces(geometry, faces, highlight) {
  if (!ArrayBuffer.isView(faces.triangles)) {
    return helperSyncFaces(geometry, faces, highlight);
  }
  // Without face groups the helper measures the index array itself
  const triangles = faces.faceGroups
    ? new Uint32BufferAttribute(faces.triangles, 1)
    : Array.from(faces.triangles);
  return helperSyncFaces(geometry, { ...faces, triangles }, highlight);
}

export { syncLines, syncLinesFromFaces };
