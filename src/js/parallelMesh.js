/**
 * Meshing parts on several mesh workers at once.
 *
 * Each part of an assembly is tessellated on its own, so the parts can be
 * dealt out to several workers and the results joined. With four workers a
 * 1,296-part assembly meshed in about a third of the time one worker took.
 *
 * Requests come from the part mesh cache (see partMeshCache.js), which asks
 * only for the parts it doesn't hold and puts the assembly together itself,
 * so what is split here is that list of missing parts.
 *
 * Each worker is a workerpool pool of one, so that a part can be sent to a
 * particular worker: a part always goes to the same one, which keeps its
 * shape in that worker's cache from one request to the next. The first pool
 * is the app's ordinary mesh worker and runs everything that isn't split.
 * The others are only started when enough parts to split are first asked
 * for, so a small project never pays for them. Once they are running, every
 * request for parts is dealt out, however few parts it has, so that each
 * part is meshed where its shape already is.
 */

import { hashString } from "./displayScheduler.js";

/** Fewer parts than this aren't worth starting the other workers for. */
export const MIN_PARTS_TO_SPLIT = 64;

// The id GeometryProvider gives a shape with nothing in it; the mesh worker
// skips these parts.
const EMPTY_SHAPE = "emptyshape";

/**
 * How many mesh workers to use here. Each holds its own copy of OpenCascade
 * and its own shapes, so phones, which run out of memory first, get one.
 * Others get up to four, leaving cores for the CAD worker and the page.
 * @returns {number}
 */
export function meshWorkerCount() {
  const nav = typeof navigator === "undefined" ? {} : navigator;
  const ua = nav.userAgent ?? "";
  if (/iPhone|iPod|iPad/.test(ua) || /Android/.test(ua)) return 1;
  // iPadOS reports itself as a Mac, but only it has a touch screen
  if (/Macintosh/.test(ua) && nav.maxTouchPoints > 1) return 1;
  const cores = nav.hardwareConcurrency || 1;
  return Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

/** The parts the mesh worker shows, in its order. */
function partsOf(value, parts = []) {
  if (value == null || value.geometry == null) return parts;
  if (Array.isArray(value.geometry)) {
    value.geometry.forEach((child) => partsOf(child, parts));
  } else if (value.geometry !== EMPTY_SHAPE) {
    parts.push(value);
  }
  return parts;
}

/**
 * Deals an assembly's parts out to `count` workers. Returns null if the
 * value isn't an assembly with at least `minParts` parts. Each share lists
 * the indexes of its parts among all the assembly's parts.
 * @param {unknown} value
 * @param {number} count
 * @param {number} [minParts]
 * @returns {{worker: number, indexes: number[], value: object}[] | null}
 */
export function splitForWorkers(value, count, minParts = MIN_PARTS_TO_SPLIT) {
  if (count < 2 || !value || typeof value !== "object") return null;
  if (!Array.isArray(value.geometry)) return null;
  const parts = partsOf(value);
  if (parts.length < Math.max(1, minParts)) return null;
  const shares = Array.from({ length: count }, (_, worker) => ({
    worker,
    indexes: [],
    geometry: [],
  }));
  parts.forEach((part, index) => {
    // By the part's shape, so it goes to the worker that already has it
    const hash = parseInt(hashString(String(part.geometry)).slice(-6), 36);
    const share = shares[hash % count];
    share.indexes.push(index);
    share.geometry.push(part);
  });
  return shares
    .filter((share) => share.indexes.length > 0)
    .map(({ worker, indexes, geometry }) => ({
      worker,
      indexes,
      value: { ...value, geometry },
    }));
}

/**
 * Joins the shares' results into the result one worker gives the part mesh
 * cache for `value`: every entry with the index of its part and its box.
 * A part's entries stay together and in order; the cache puts the parts in
 * the assembly's order.
 * @param {unknown} value
 * @param {{indexes: number[]}[]} shares
 * @param {{id: unknown, mesh: object[], parts: number[], boxes: (object | null)[], fallback: boolean}[]} results
 */
export function joinShares(value, shares, results) {
  // One worker shows "No output to display" in place of parts it can't
  // load, so the joined result does too.
  const failed = results.find((result) => result.fallback);
  if (failed) {
    return {
      id: value,
      mesh: failed.mesh,
      parts: [],
      boxes: [],
      fallback: true,
    };
  }
  const joined = { id: value, mesh: [], parts: [], boxes: [], fallback: false };
  results.forEach((result, s) => {
    result.mesh.forEach((entry, i) => {
      joined.mesh.push(entry);
      joined.parts.push(shares[s].indexes[result.parts[i]]);
      joined.boxes.push(result.boxes[i]);
    });
  });
  return joined;
}

export class MeshWorkers {
  /**
   * @param {object} primary The app's mesh worker pool (one worker).
   * @param {() => object} makePool Makes another pool of one mesh worker.
   * @param {number} [count] How many workers to use, the primary included.
   */
  constructor(primary, makePool, count = meshWorkerCount()) {
    this.count = Math.max(1, count);
    this._makePool = makePool;
    /** Pools by worker number; the extra ones are made when first used. */
    this._pools = [primary];
  }

  _pool(worker) {
    if (!this._pools[worker]) this._pools[worker] = this._makePool();
    return this._pools[worker];
  }

  /**
   * Runs a mesh worker method. A request from the part mesh cache for many
   * parts is split between the workers, and once that has started the other
   * workers, so is every later request for parts. Everything else runs on
   * the primary worker. Parts that all fall to one worker still go to that
   * worker, which is the one that keeps their shapes.
   * @param {string} method
   * @param {unknown[]} args
   * @returns {Promise<unknown>}
   */
  async exec(method, args) {
    const [value, context, options] = args;
    const started = this._pools.length > 1;
    const shares =
      method === "generateDisplayMesh" && options?.parts
        ? splitForWorkers(value, this.count, started ? 1 : MIN_PARTS_TO_SPLIT)
        : null;
    if (!shares) return this._pools[0].exec(method, args);
    const results = await Promise.all(
      shares.map((share) =>
        this._pool(share.worker).exec(method, [share.value, context, options]),
      ),
    );
    return joinShares(value, shares, results);
  }

  /**
   * Makes every worker forget a project's cached shapes. Each worker runs
   * one task at a time, so this resolves after any mesh already requested.
   * @param {string} project
   */
  async forgetProject(project) {
    await Promise.all(
      this._pools.map((pool) => pool?.exec("forgetProject", [project])),
    );
  }
}
