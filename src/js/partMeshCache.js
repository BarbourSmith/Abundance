/**
 * A cache of display meshes, one per part.
 *
 * The mesh worker used to be asked for a whole assembly at a time, and the
 * result was cached under the whole assembly. Showing an assembly again
 * after changing one part meshed every part again, and each assembly that
 * had been viewed kept its own copy of parts it shared with the others.
 *
 * Here each part's mesh is kept once, under what the part looks like: its
 * geometry id and, where they change the mesh, its sketch plane, mesh
 * override or reference details. A request for an assembly is put together
 * from the cache, and the worker is asked only for the parts that are
 * missing. Colour and camera zoom belong to the assembly, so they are added
 * when it is put together and are not part of what is cached.
 *
 * Meshes are held as typed arrays, about a third of the size of the plain
 * arrays replicad returns, and the cache is bounded by their total size.
 */

import { calculateZoom } from "./cameraZoom.js";
import { displayMaterialOf } from "./materials.js";

// The id GeometryProvider gives a shape with nothing in it; the mesh worker
// skips these parts.
const EMPTY_SHAPE = "emptyshape";

/** The parts (leaves) the mesh worker shows, in its order. */
export function partsOf(value, parts = []) {
  if (value == null || value.geometry == null) return parts;
  if (Array.isArray(value.geometry)) {
    value.geometry.forEach((child) => partsOf(child, parts));
  } else if (value.geometry !== EMPTY_SHAPE) {
    parts.push(value);
  }
  return parts;
}

/**
 * Key for a part's mesh: everything the mesh worker reads from the part
 * other than its colour. Geometry ids are content addressed and looked up
 * per project.
 * @param {object} part
 * @param {{project?: string} | null | undefined} context
 * @returns {string}
 */
export function partKey(part, context) {
  const key = [part.geometry];
  // A sketch is drawn on its plane; a solid's plane doesn't move it.
  if (part.geometryType !== "replicad.Shape3D") {
    key.push(part.geometryType, part.plane);
  }
  const override = part.metadata?.meshOverride;
  if (override) {
    // The override's id names it; see displayKeyReplacer for the same idea.
    key.push({
      id: override.id,
      v: override.faces?.vertices?.length ?? 0,
      c: override.vertexColors?.length ?? 0,
    });
  }
  if (part.metadata?.reference) {
    key.push(part.metadata.reference, part.tags ?? []);
  }
  return `${context?.project ?? ""}|${JSON.stringify(key)}`;
}

/** Rough size in bytes of one part's cached mesh entries. */
function sizeOf(entries) {
  let bytes = 64;
  for (const entry of entries) {
    bytes += 64;
    for (const group of [entry.faces, entry.edges]) {
      if (!group) continue;
      for (const k in group) {
        const v = group[k];
        if (ArrayBuffer.isView(v)) bytes += v.byteLength;
        else if (Array.isArray(v)) bytes += v.length * 32; // face/edge groups
      }
    }
    if (entry.vertexColors) bytes += entry.vertexColors.length * 8;
  }
  return bytes;
}

/** Least-recently-used cache of part meshes, bounded by estimated bytes. */
export class PartMeshCache {
  constructor({ maxBytes = 128 * 1024 * 1024 } = {}) {
    this.maxBytes = maxBytes;
    this.bytes = 0;
    /** @type {Map<string, {entries: object[], box: object | null, size: number}>} */
    this.map = new Map();
  }

  has(key) {
    return this.map.has(key);
  }

  get(key) {
    const item = this.map.get(key);
    if (!item) return undefined;
    // Refresh recency.
    this.map.delete(key);
    this.map.set(key, item);
    return item;
  }

  /**
   * @param {string} key
   * @param {object[]} entries The part's mesh entries, without colour or zoom.
   * @param {{min: number[], max: number[]} | null} box What frames the part.
   */
  set(key, entries, box) {
    const existing = this.map.get(key);
    if (existing) {
      this.bytes -= existing.size;
      this.map.delete(key);
    }
    const item = { entries, box, size: sizeOf(entries) };
    this.map.set(key, item);
    this.bytes += item.size;
    // The newest entry always stays, even if it alone is over the limit.
    while (this.bytes > this.maxBytes && this.map.size > 1) {
      const [oldestKey, oldest] = this.map.entries().next().value;
      this.map.delete(oldestKey);
      this.bytes -= oldest.size;
    }
    return item;
  }

  /** Drops a project's meshes; Recompute Project rebuilds its shapes. */
  forgetProject(project) {
    const prefix = `${project ?? ""}|`;
    for (const [key, item] of this.map) {
      if (key.startsWith(prefix)) {
        this.map.delete(key);
        this.bytes -= item.size;
      }
    }
  }

  clear() {
    this.map.clear();
    this.bytes = 0;
  }

  get size() {
    return this.map.size;
  }
}

/** The box around several boxes, or null if there are none. */
function joinBoxes(boxes) {
  let joined = null;
  for (const box of boxes) {
    if (!box) continue;
    if (!joined) joined = { min: [...box.min], max: [...box.max] };
    for (let i = 0; i < 3; i++) {
      joined.min[i] = Math.min(joined.min[i], box.min[i]);
      joined.max[i] = Math.max(joined.max[i], box.max[i]);
    }
  }
  return joined;
}

/** The zoom that frames `box`, as the mesh worker's zoomToFit gives it. */
function zoomFor(box) {
  if (!box) return 1; // nothing to frame
  try {
    const zoom = calculateZoom({
      width: box.max[0] - box.min[0],
      height: box.max[1] - box.min[1],
      depth: box.max[2] - box.min[2],
    });
    return zoom == 0 ? 1 : zoom;
  } catch {
    return 1;
  }
}

/**
 * Runs mesh worker methods, serving display meshes from a PartMeshCache and
 * asking the worker only for the parts it doesn't hold.
 */
export class PartMeshes {
  /**
   * @param {(method: string, args: unknown[]) => PromiseLike<any>} exec
   *   Runs one task on the mesh worker.
   * @param {PartMeshCache} [cache]
   */
  constructor(exec, cache = new PartMeshCache()) {
    this._exec = exec;
    this.cache = cache;
  }

  /** The parts of a display request, or null if it isn't for geometry. */
  _request(method, args) {
    if (method !== "generateDisplayMesh") return null;
    const [value, context] = args;
    if (!value || typeof value !== "object" || !("geometry" in value)) {
      return null;
    }
    const parts = partsOf(value);
    if (parts.length === 0) return null;
    return {
      value,
      context,
      parts,
      keys: parts.map((p) => partKey(p, context)),
    };
  }

  /** Puts an assembly's display mesh together from its parts' meshes. */
  _assemble({ value, parts }, items) {
    const cameraZoom = zoomFor(joinBoxes(items.map((item) => item.box)));
    const meshes = [];
    const references = [];
    items.forEach((item, i) => {
      for (const entry of item.entries) {
        if (entry.reference) references.push({ ...entry, cameraZoom });
        else
          meshes.push({
            ...entry,
            color: parts[i].color,
            material: displayMaterialOf(parts[i]),
            cameraZoom,
          });
      }
    });
    // Parts in the assembly's order, then the references, as the worker
    // returns them.
    return { id: value, mesh: [...meshes, ...references] };
  }

  /**
   * The result of a request that needs no work from the worker, or
   * undefined. Lets the display scheduler answer at once instead of queueing
   * behind whatever the worker is doing.
   * @param {string} method
   * @param {unknown[]} args
   */
  now(method, args) {
    const request = this._request(method, args);
    if (!request) return undefined;
    if (!request.keys.every((key) => this.cache.has(key))) return undefined;
    const items = request.keys.map((key) => this.cache.get(key));
    if (!items.some((item) => item.entries.length > 0)) return undefined;
    return this._assemble(request, items);
  }

  /**
   * Runs a mesh worker method.
   * @param {string} method
   * @param {unknown[]} args
   * @returns {Promise<any>}
   */
  async exec(method, args) {
    const request = this._request(method, args);
    if (!request) return this._exec(method, args);
    const { value, context, parts, keys } = request;

    // Held here as well as in the cache, so nothing this request needs is
    // evicted while it is put together.
    const held = new Map();
    const missing = [];
    keys.forEach((key, i) => {
      if (held.has(key)) return;
      const item = this.cache.get(key);
      held.set(key, item ?? null);
      if (!item) missing.push({ key, part: parts[i] });
    });

    if (missing.length > 0) {
      const result = await this._exec(method, [
        { ...value, geometry: missing.map((m) => m.part) },
        context,
        { parts: true },
      ]);
      // A part that can't be loaded: the worker shows the "No output to
      // display" text in place of the assembly, so this does too.
      if (result.fallback) return { id: value, mesh: result.mesh };
      const entries = missing.map(() => []);
      const boxes = missing.map(() => []);
      result.mesh.forEach((entry, i) => {
        // Colour, material and zoom are added per assembly; a reference
        // keeps its own. The same shape can be a part of any colour.
        const { cameraZoom: _zoom, ...kept } = entry;
        if (!entry.reference) {
          delete kept.color;
          delete kept.material;
        }
        entries[result.parts[i]].push(kept);
        boxes[result.parts[i]].push(result.boxes[i]);
      });
      missing.forEach(({ key }, m) => {
        held.set(key, this.cache.set(key, entries[m], joinBoxes(boxes[m])));
      });
    }

    const items = keys.map((key) => held.get(key));
    if (!items.some((item) => item.entries.length > 0)) {
      // Nothing could be meshed: the worker's "No output to display" text
      return this._exec(method, [{ geometry: [] }, context]);
    }
    return this._assemble(request, items);
  }
}
