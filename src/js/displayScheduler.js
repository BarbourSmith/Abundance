/**
 * Display scheduler for the mesh worker pool.
 *
 * The mesh pool has a single worker, and every display request used to be sent
 * to it immediately. Clicking through several atoms therefore queued one full
 * mesh generation per click, and the viewport only caught up once the whole
 * backlog had drained. Results were also matched back to requests by
 * JSON-stringifying geometry trees, and the background path had no staleness
 * check at all, so a late result could overwrite a newer one.
 *
 * This scheduler fixes that by:
 *  - Keeping one "wanted" request per named slot (foreground, selection,
 *    background, topLevel). A new request for a slot replaces the previous one
 *    before it starts, so bursts collapse to the latest request.
 *  - Running at most one task at a time, always picking the highest-priority
 *    slot first. Background work can never delay the foreground.
 *  - Delivering a finished result to every slot still waiting on the same key,
 *    so the foreground and background never mesh the same geometry twice.
 *  - Caching finished meshes in a size-bounded LRU keyed by content, so
 *    re-selecting a recently displayed atom is instant.
 *  - Running unsupersedable one-shot jobs (thumbnails) at the lowest priority.
 */

/** Slots in priority order, highest first. */
export const DISPLAY_SLOTS = Object.freeze([
  "foreground",
  "highlight",
  "selection",
  "background",
  "topLevel",
]);

/**
 * 53-bit string hash (cyrb53). Fast, well distributed, and collision-resistant
 * enough for cache keys when combined with the input length.
 * @param {string} str
 * @returns {string}
 */
export function hashString(str) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Replacer used when serializing a value for its display key. A mesh override
 * carries full tessellation data; its id already identifies it, so only a
 * summary is included to keep key computation cheap.
 */
function displayKeyReplacer(key, v) {
  if (key === "meshOverride" && v && typeof v === "object") {
    return {
      id: v.id,
      v: v.faces?.vertices?.length ?? 0,
      c: v.vertexColors?.length ?? 0,
    };
  }
  return v;
}

/**
 * Compute a compact key identifying what a value looks like when displayed.
 * Geometry ids are content addressed, so two values with the same key produce
 * the same mesh. The key is computed once per request instead of repeatedly
 * stringifying whole assembly trees for every comparison.
 * @param {unknown} value
 * @returns {string}
 */
export function displayKey(value) {
  if (value === null || value === undefined) {
    return "empty";
  }
  if (typeof value !== "object") {
    return `prim:${typeof value}:${String(value)}`;
  }
  let json;
  try {
    json = JSON.stringify(value, displayKeyReplacer);
  } catch {
    // Unserializable (cyclic) value: fall back to a unique key so it is never
    // confused with anything else and never served from cache.
    return `uncacheable:${Math.random().toString(36).slice(2)}`;
  }
  return `h:${hashString(json)}:${json.length}`;
}

/**
 * Key for a mesh request: the display key scoped to the project context, since
 * geometry ids are looked up per project.
 * @param {unknown} value
 * @param {{project?: string} | null | undefined} context
 */
export function meshKey(value, context) {
  return `${context?.project ?? ""}|${displayKey(value)}`;
}

/**
 * Rough byte size of a worker result, used to bound the mesh cache by memory
 * rather than only by entry count. Number arrays are counted by length without
 * iterating their contents.
 */
export function estimateSize(obj, depth = 0) {
  if (obj === null || obj === undefined || depth > 8) return 0;
  if (ArrayBuffer.isView(obj)) return obj.byteLength;
  if (Array.isArray(obj)) {
    if (obj.length === 0) return 0;
    if (typeof obj[0] === "number") return obj.length * 8;
    let total = 0;
    for (const item of obj) total += estimateSize(item, depth + 1);
    return total;
  }
  if (typeof obj === "object") {
    let total = 0;
    for (const k in obj) total += estimateSize(obj[k], depth + 1);
    return total;
  }
  if (typeof obj === "string") return obj.length * 2;
  return 8;
}

/** Least-recently-used cache bounded by entry count and estimated bytes. */
export class MeshLruCache {
  constructor({ maxEntries = 24, maxBytes = 256 * 1024 * 1024 } = {}) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.bytes = 0;
    /** @type {Map<string, {value: unknown, size: number}>} */
    this.map = new Map();
  }

  has(key) {
    return this.map.has(key);
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    // Refresh recency.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    const existing = this.map.get(key);
    if (existing) {
      this.bytes -= existing.size;
      this.map.delete(key);
    }
    const size = estimateSize(value);
    if (size > this.maxBytes) {
      // Too large to be worth keeping; never evict everything for one entry.
      return;
    }
    this.map.set(key, { value, size });
    this.bytes += size;
    while (
      this.map.size > this.maxEntries ||
      (this.bytes > this.maxBytes && this.map.size > 1)
    ) {
      const [oldestKey, oldest] = this.map.entries().next().value;
      this.map.delete(oldestKey);
      this.bytes -= oldest.size;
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

/**
 * A display mesh from the mesh worker split into what is meshed and the
 * references (images, PDF pages, 3D models) drawn from their files instead
 * (see ReferenceMeshes.jsx).
 * @param {object[]} mesh
 * @returns {{meshes: object[], references: object[]}}
 */
export function splitDisplayMesh(mesh) {
  const meshes = [];
  const references = [];
  for (const entry of Array.isArray(mesh) ? mesh : []) {
    if (entry?.reference) references.push(entry.reference);
    else meshes.push(entry);
  }
  return { meshes, references };
}

/**
 * @typedef {object} DisplayRequest
 * @property {string} [method] Worker method, defaults to generateDisplayMesh.
 * @property {unknown[]} args Arguments for the worker method.
 * @property {string | null} [key] Content key. Requests with equal method and
 *   key share one computation and are served from cache. Null disables both.
 * @property {(result: any) => void} [onResult]
 * @property {(error: Error) => void} [onError]
 */

export class DisplayScheduler {
  /**
   * @param {(method: string, args: unknown[]) => PromiseLike<unknown>} exec
   *   Runs one task on the mesh worker (e.g. `(m, a) => pool.exec(m, a)`).
   * @param {{cache?: MeshLruCache, slots?: readonly string[], now?: (method: string, args: unknown[]) => unknown}} [options]
   *   `now` answers a request that needs no work from the worker (see
   *   PartMeshes.now), or returns undefined. Methods it answers for are not
   *   kept in `cache`: whatever answers them holds their results.
   */
  constructor(exec, { cache, slots = DISPLAY_SLOTS, now = null } = {}) {
    this._exec = exec;
    this._now = now;
    this.cache = cache || new MeshLruCache();
    /** Wanted request per slot, in priority order. */
    this._slots = new Map(slots.map((s) => [s, null]));
    /** FIFO of one-shot jobs, run after every slot is idle. */
    this._jobs = [];
    /** The single task currently running on the worker, or null. */
    this._running = null;
    this._nextId = 1;
  }

  /**
   * Ask for `slot` to display the result of a request. Replaces any request
   * already waiting in that slot. Served synchronously when cached.
   * @param {string} slot
   * @param {DisplayRequest} request
   * @returns {number} request id
   */
  request(slot, request) {
    if (!this._slots.has(slot)) {
      throw new Error(`Unknown display slot: ${slot}`);
    }
    const req = this._makeRequest(request);
    const ready = this._ready(req);
    if (ready) {
      this._slots.set(slot, null);
      this._deliver(req, ready.result, null);
      return req.id;
    }
    this._slots.set(slot, req);
    this._pump();
    return req.id;
  }

  /**
   * Queue a one-shot job that is never superseded, at the lowest priority.
   * Resolves with the worker result (served from cache when possible).
   * @param {string} method
   * @param {unknown[]} args
   * @param {string | null} [key]
   * @returns {Promise<any>}
   */
  run(method, args, key = null) {
    return new Promise((resolve, reject) => {
      const req = this._makeRequest({
        method,
        args,
        key,
        onResult: resolve,
        onError: reject,
      });
      const ready = this._ready(req);
      if (ready) {
        resolve(ready.result);
        return;
      }
      this._jobs.push(req);
      this._pump();
    });
  }

  /** Drop the request waiting in `slot`. A running task finishes but is not delivered. */
  cancel(slot) {
    if (this._slots.has(slot)) {
      this._slots.set(slot, null);
    }
  }

  /** True while `slot` has a request that has not been delivered yet. */
  isPending(slot) {
    return this._slots.get(slot) != null;
  }

  /** True while any task is running or waiting. */
  isBusy() {
    if (this._running || this._jobs.length > 0) return true;
    for (const req of this._slots.values()) if (req) return true;
    return false;
  }

  /** A request's result if it can be had without the worker, as {result}. */
  _ready(req) {
    if (req.cacheKey && this.cache.has(req.cacheKey)) {
      return { result: this.cache.get(req.cacheKey) };
    }
    if (this._now) {
      try {
        const result = this._now(req.method, req.args);
        if (result !== undefined) return { result };
      } catch (e) {
        console.error("[DisplayScheduler] couldn't answer from cache:", e);
      }
    }
    return null;
  }

  /** Display meshes are kept per part by whatever `now` belongs to. */
  _keeps(req) {
    return Boolean(
      req.cacheKey && !(this._now && req.method === "generateDisplayMesh"),
    );
  }

  _makeRequest({ method = "generateDisplayMesh", args, key = null, onResult, onError }) {
    return {
      id: this._nextId++,
      method,
      args: args || [],
      cacheKey: key == null ? null : `${method}|${key}`,
      onResult,
      onError,
    };
  }

  _pump() {
    if (this._running) return;
    for (const req of this._slots.values()) {
      if (req) {
        this._start(req);
        return;
      }
    }
    const job = this._jobs.shift();
    if (job) {
      this._start(job, true);
    }
  }

  _start(req, isJob = false) {
    // A job leaves the queue when it starts, so the task itself remembers it
    // must be delivered. Slot requests stay in their slot until delivered.
    const task = { req, isJob };
    this._running = task;
    let promise;
    try {
      promise = Promise.resolve(this._exec(req.method, req.args));
    } catch (e) {
      promise = Promise.reject(e);
    }
    promise.then(
      (result) => this._settle(task, result, null),
      (error) => this._settle(task, undefined, error || new Error("Mesh task failed")),
    );
  }

  _matches(task, req) {
    if (req === task.req) return true;
    return Boolean(
      task.req.cacheKey && req.cacheKey && req.cacheKey === task.req.cacheKey,
    );
  }

  _settle(task, result, error) {
    if (this._running === task) {
      this._running = null;
    }
    if (!error && this._keeps(task.req)) {
      this.cache.set(task.req.cacheKey, result);
    }

    // Collect every waiter satisfied by this task before invoking callbacks,
    // since callbacks may issue new requests.
    const satisfied = task.isJob ? [task.req] : [];
    for (const [slot, req] of this._slots) {
      if (req && this._matches(task, req)) {
        this._slots.set(slot, null);
        satisfied.push(req);
      }
    }
    this._jobs = this._jobs.filter((job) => {
      if (this._matches(task, job)) {
        satisfied.push(job);
        return false;
      }
      return true;
    });

    satisfied.forEach((req) => this._deliver(req, result, error));
    this._pump();
  }

  _deliver(req, result, error) {
    try {
      if (error) {
        req.onError?.(error);
      } else {
        req.onResult?.(result);
      }
    } catch (e) {
      console.error("[DisplayScheduler] display callback failed:", e);
    }
  }
}
