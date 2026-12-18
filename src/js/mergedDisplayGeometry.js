/**
 * Drawing many parts as a few three.js objects.
 *
 * The viewport used to give every part its own mesh, material and edge
 * lines. three.js draws each object with a call of its own, and on a model
 * with a few thousand parts those calls, not the triangles, set the frame
 * rate: Sauna-Trailer-Barge (1,658 parts) took about 100 ms a frame.
 *
 * Here parts that are drawn alike share one geometry: one mesh for all of
 * them, with each part's colour stored on its points, and one set of edge
 * lines. A part's own triangles and edges are copied unchanged, so the
 * picture is the same, and any number of colours costs one draw call.
 *
 * Each merged geometry lists where every part is in it and the box around
 * it (`userData.parts`), for what used to rely on one object per part:
 * finding what a ray hits without testing every triangle (raycastParts),
 * and framing a thumbnail (partBoxes).
 */

import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  Matrix4,
  Ray,
} from "three";
import { syncFaces, syncLinesFromFaces } from "./displayMeshGeometry.js";
import { GLASS_COLOR, KEEP_OUT_COLOR, displayMaterialOf } from "./materials.js";

export { GLASS_COLOR, KEEP_OUT_COLOR };

/**
 * A display mesh entry's material: set by the worker, or worked out from its
 * colour for entries made without one.
 */
export function entryMaterial(entry) {
  return entry?.material ?? displayMaterialOf(entry);
}

/**
 * How a display mesh entry is drawn when nothing is being picked:
 * "body" for a solid or filled sketch in the usual material, "wire" for
 * edge lines alone, and "own" for what is drawn by itself (a point, glass,
 * a keep out, a heat map). Bodies of every material but glass and keep out
 * are merged, one mesh for each material.
 * @param {object} entry
 * @returns {"body" | "wire" | "own"}
 */
export function mergeKind(entry) {
  if (!entry || entry.point) return "own";
  if (!entry.faces) return entry.edges ? "wire" : "own";
  if (entry.vertexColors) return "own";
  const material = entryMaterial(entry);
  if (material === "keepout" || material === "glass") return "own";
  return "body";
}

/** Copies `count` numbers, or as many as `source` has, into `target`. */
function copyInto(target, source, offset, count) {
  if (source.length <= count) target.set(source, offset);
  else
    target.set(source.subarray?.(0, count) ?? source.slice(0, count), offset);
}

/** The box around the points in positions[from, to). */
function boxOf(positions, from, to) {
  const box = new Box3();
  const { min, max } = box;
  for (let i = from; i < to; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < min.x) min.x = x;
    if (y < min.y) min.y = y;
    if (z < min.z) min.z = z;
    if (x > max.x) max.x = x;
    if (y > max.y) max.y = y;
    if (z > max.z) max.z = z;
  }
  return box;
}

/** A part's normals, worked out from its triangles if it came without. */
function normalsOf(faces) {
  if (faces.normals && faces.normals.length) return faces.normals;
  const geometry = new BufferGeometry();
  syncFaces(geometry, faces);
  const normals = geometry.attributes.normal.array;
  geometry.dispose();
  return normals;
}

/** A part's edge segments, as the points at their ends. */
function linesOf(entry) {
  if (entry.edges) return entry.edges.lines;
  // No edges of its own: the creases between its triangles
  const body = new BufferGeometry();
  const lines = new BufferGeometry();
  syncFaces(body, entry.faces);
  syncLinesFromFaces(lines, body);
  const positions = lines.attributes.position.array;
  body.dispose();
  lines.dispose();
  return positions;
}

/** Records the parts on a merged geometry and sets the box around them. */
function finish(geometry, parts) {
  geometry.userData.parts = parts;
  const box = new Box3();
  for (const part of parts) box.union(part.box);
  geometry.boundingBox = box;
  return geometry;
}

/** Linear RGB of a CSS colour, as three.js wants for vertex colours. */
const rgbOf = new Map();
function linearRgb(css) {
  let rgb = rgbOf.get(css);
  if (!rgb) {
    const color = new Color();
    try {
      color.setStyle(css || "#ffffff");
    } catch {
      color.set(0xffffff);
    }
    rgb = [color.r, color.g, color.b];
    rgbOf.set(css, rgb);
  }
  return rgb;
}

/**
 * One geometry holding the triangles of every entry.
 * @param {object[]} entries Display mesh entries with faces.
 * @param {{colors?: boolean}} [options] With `colors`, each point also
 *   gets its entry's `color` as a "color" attribute, for a material with
 *   `vertexColors`.
 * @returns {BufferGeometry}
 */
export function mergeFaces(entries, { colors = false } = {}) {
  let vertexCount = 0;
  let indexCount = 0;
  for (const { faces } of entries) {
    vertexCount += Math.floor(faces.vertices.length / 3);
    indexCount += faces.triangles.length;
  }
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  const vertexColors = colors ? new Float32Array(vertexCount * 3) : null;
  const parts = [];
  let vertex = 0;
  let index = 0;
  for (const { faces, color } of entries) {
    const count = Math.floor(faces.vertices.length / 3);
    const { triangles } = faces;
    copyInto(positions, faces.vertices, vertex * 3, count * 3);
    copyInto(normals, normalsOf(faces), vertex * 3, count * 3);
    if (vertexColors) {
      const [r, g, b] = linearRgb(color);
      for (let i = vertex * 3; i < (vertex + count) * 3; i += 3) {
        vertexColors[i] = r;
        vertexColors[i + 1] = g;
        vertexColors[i + 2] = b;
      }
    }
    // A part numbers its points from zero
    for (let i = 0; i < triangles.length; i++) {
      indices[index + i] = triangles[i] + vertex;
    }
    parts.push({
      start: index,
      count: triangles.length,
      box: boxOf(positions, vertex * 3, (vertex + count) * 3),
    });
    vertex += count;
    index += triangles.length;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new BufferAttribute(normals, 3));
  if (vertexColors) {
    geometry.setAttribute("color", new BufferAttribute(vertexColors, 3));
  }
  geometry.setIndex(new BufferAttribute(indices, 1));
  return finish(geometry, parts);
}

/**
 * One geometry holding the edge segments of every entry.
 * @param {object[]} entries Display mesh entries with edges or faces.
 * @returns {BufferGeometry}
 */
export function mergeEdges(entries) {
  const each = entries.map(linesOf);
  let pointCount = 0;
  for (const lines of each) pointCount += Math.floor(lines.length / 3);
  const positions = new Float32Array(pointCount * 3);
  const parts = [];
  let point = 0;
  for (const lines of each) {
    const count = Math.floor(lines.length / 3);
    copyInto(positions, lines, point * 3, count * 3);
    parts.push({
      start: point,
      count,
      box: boxOf(positions, point * 3, (point + count) * 3),
    });
    point += count;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  return finish(geometry, parts);
}

/**
 * Sorts display mesh entries into what the viewport draws when nothing is
 * being picked: one merged mesh for each material, coloured by its points,
 * one set of merged edge lines, and the entries left to be drawn by
 * themselves.
 * @param {object[]} entries
 * @returns {{
 *   bodies: {material: string, geometry: BufferGeometry}[],
 *   lines: BufferGeometry | null,
 *   own: number[],
 * }} `bodies` holds a mesh for each material in use, with the colours on
 *   its points. `own` holds positions in `entries`.
 */
export function mergeDisplayMeshes(entries) {
  const byMaterial = new Map();
  const edged = [];
  const own = [];
  entries.forEach((entry, i) => {
    const kind = mergeKind(entry);
    if (kind === "own") {
      own.push(i);
      return;
    }
    edged.push(entry);
    if (kind !== "body") return;
    const material = entryMaterial(entry);
    const same = byMaterial.get(material);
    if (same) same.push(entry);
    else byMaterial.set(material, [entry]);
  });
  return {
    bodies: Array.from(byMaterial, ([material, list]) => ({
      material,
      geometry: mergeFaces(list, { colors: true }),
    })),
    lines: edged.length > 0 ? mergeEdges(edged) : null,
    own,
  };
}

/** Frees the GPU buffers of what mergeDisplayMeshes made. */
export function disposeMerged(merged) {
  if (!merged) return;
  merged.bodies.forEach(({ geometry }) => geometry.dispose());
  merged.lines?.dispose();
}

/**
 * The boxes to frame a geometry by: one for each part of a merged geometry,
 * which is a closer fit seen at an angle than the one box around them all.
 * @param {BufferGeometry} geometry
 * @returns {Box3[]}
 */
export function partBoxes(geometry) {
  const parts = geometry.userData?.parts;
  if (parts) return parts.map((part) => part.box);
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  return [geometry.boundingBox];
}

const localRay = new Ray();
const toLocal = new Matrix4();
const reachBox = new Box3();

/**
 * The `raycast` of an object drawn from a merged geometry. A ray is tested
 * against the parts whose box it passes, as it was when each part was an
 * object of its own, and not against every triangle or segment.
 * @this {import("three").Mesh | import("three").LineSegments}
 */
export function raycastParts(raycaster, intersects) {
  const whole = Object.getPrototypeOf(this).raycast;
  const geometry = this.geometry;
  const parts = geometry.userData?.parts;
  if (!parts) {
    whole.call(this, raycaster, intersects);
    return;
  }
  toLocal.copy(this.matrixWorld).invert();
  localRay.copy(raycaster.ray).applyMatrix4(toLocal);
  // A line is hit from as far away as the raycaster's threshold
  const reach = this.isLine
    ? raycaster.params.Line.threshold /
      ((this.scale.x + this.scale.y + this.scale.z) / 3)
    : 0;
  const { start, count } = geometry.drawRange;
  try {
    for (const part of parts) {
      if (part.count === 0) continue;
      const box = reach
        ? reachBox.copy(part.box).expandByScalar(reach)
        : part.box;
      if (!localRay.intersectsBox(box)) continue;
      // three.js tests only what is in the draw range
      geometry.setDrawRange(part.start, part.count);
      whole.call(this, raycaster, intersects);
    }
  } finally {
    geometry.setDrawRange(start, count);
  }
}
