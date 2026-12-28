export type DataType =
  "ReplicadObject" | "AbundanceObject" | "PairCache" | "Binary";
export type StoredGeometryRecord = {
  projectId: string;
  shapeKey: string;
  type: DataType;
  serialized: string; // Your serialized data
};
/** A stored file, such as an imported reference image (see references.ts). */
export type StoredBinaryRecord = {
  projectId: string;
  shapeKey: string;
  type: "Binary";
  file: Blob;
  resources?: Record<string, Blob>;
};

const DB_NAME = "AbundanceProjectCaches";
// 4: leaves name their kind in `geometryType` (was `dimension`), and files
// are stored as "Binary" records.
const DB_VERSION = 4;
const STORE_NAME = "shapes";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (db.objectStoreNames.contains(STORE_NAME)) {
        db.deleteObjectStore(STORE_NAME);
      }
      const store = db.createObjectStore(STORE_NAME, {
        keyPath: ["projectId", "shapeKey"],
      });
      store.createIndex("projectId", "projectId", { unique: false });
      store.createIndex("projectIdAndType", ["projectId", "type"], {
        unique: false,
      });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Returns a Set of all distinct projectIds present in the IndexedDB shapes store.
 */
export async function getAllProjectIds(): Promise<Set<string>> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const index = store.index("projectId");
    const projectIds = new Set<string>();
    const req = index.openKeyCursor();

    req.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        projectIds.add(cursor.key as string);
        cursor.continue();
      } else {
        db.close();
        resolve(projectIds);
      }
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function putShape(
  projectId: string,
  shapeKey: string,
  serializedShape: string,
  isAbundanceObject: boolean = false,
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.put({
      projectId: projectId,
      shapeKey: shapeKey,
      type: isAbundanceObject ? "AbundanceObject" : "ReplicadObject",
      serialized: serializedShape,
    });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Stores a file (a Blob, with any files it loads) under `shapeKey`. Blobs are
 * stored as they are, without encoding.
 */
export async function putBinary(
  projectId: string,
  shapeKey: string,
  file: Blob,
  resources?: Record<string, Blob>,
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const record: StoredBinaryRecord = {
      projectId,
      shapeKey,
      type: "Binary",
      file,
      ...(resources && Object.keys(resources).length ? { resources } : {}),
    };
    store.put(record);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/** A file stored with putBinary, or undefined. */
export async function getBinary(
  projectId: string,
  shapeKey: string,
): Promise<StoredBinaryRecord | undefined> {
  const record = (await getShape(projectId, shapeKey)) as unknown as
    StoredBinaryRecord | StoredGeometryRecord | undefined;
  return record?.type === "Binary" ? (record as StoredBinaryRecord) : undefined;
}

export async function getShape(
  projectId: string,
  shapeKey: string,
): Promise<StoredGeometryRecord | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const req = store.get([projectId, shapeKey]);
    req.onsuccess = () => {
      db.close();
      resolve(req.result);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

/**
 * Reads several records in one transaction, which is far quicker than a
 * getShape call for each: every getShape opens the database again. Keys with
 * nothing stored are left out of the result.
 */
export async function getShapes(
  projectId: string,
  shapeKeys: string[],
): Promise<Map<string, StoredGeometryRecord>> {
  const found = new Map<string, StoredGeometryRecord>();
  if (shapeKeys.length === 0) return found;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    for (const shapeKey of shapeKeys) {
      const req = store.get([projectId, shapeKey]);
      req.onsuccess = () => {
        if (req.result !== undefined) found.set(shapeKey, req.result);
      };
    }
    tx.oncomplete = () => {
      db.close();
      resolve(found);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Stores a serialized blob (eg: a JSON-encoded array of known disjoint/occlusion
 * pairs) under the "PairCache" type. Blob stored as a single record keyed by
 * project and blobkey.
 */
export async function putPairCache(
  projectId: string,
  blobKey: string,
  serialized: string,
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.put({
      projectId: projectId,
      shapeKey: blobKey,
      type: "PairCache",
      serialized: serialized,
    });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Retrieves a previously-stored "PairCache" blob, or undefined if absent.
 */
export async function getPairCache(
  projectId: string,
  blobKey: string,
): Promise<StoredGeometryRecord | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const req = store.get([projectId, blobKey]);
    req.onsuccess = () => {
      db.close();
      resolve(req.result);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function shapeExists(
  projectId: string,
  shapeKey: string,
): Promise<boolean> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const req = store.count([projectId, shapeKey]);
    req.onsuccess = () => {
      db.close();
      resolve(req.result > 0);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

/**
 * The keys that have nothing stored under them, checked in one transaction.
 */
export async function missingKeys(
  projectId: string,
  shapeKeys: string[],
): Promise<string[]> {
  if (shapeKeys.length === 0) return [];
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const missing: string[] = [];
    for (const shapeKey of shapeKeys) {
      const req = store.count([projectId, shapeKey]);
      req.onsuccess = () => {
        if (req.result === 0) missing.push(shapeKey);
      };
    }
    tx.oncomplete = () => {
      db.close();
      resolve(missing);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/** How many visited entries between `filter` progress callbacks. */
const FILTER_PROGRESS_INTERVAL = 500;

/**
 * Filter entries in a project based on the given predicate. Predicate returns false
 * to remove an entry, true to retain.
 *
 * @param projectId within which entries will be filtered
 * @param type DataType to filter, either "ReplicadObject" or "AbundanceObject", not both.
 * @param predicate function which takes the shapeKey. Return true to retain
 *     this entry, false to delete. If includeValues is true, the value will also be provided
 *     to the predicate.
 * @param includeValues if true, the value will be fetched and provided to the predicate.
 *     WARNING: includeValues=true will be ~4x slower than includeValues=false.
 * @param onProgress optional callback invoked every `FILTER_PROGRESS_INTERVAL`
 *     visited entries, so long filters can report that they are still alive.
 * @returns async - the number of deleted entries
 */
export async function filter(
  projectId: string,
  type: DataType,
  predicate: (shapeKey: string, value?: StoredGeometryRecord) => boolean,
  includeValues: boolean = false,
  onProgress?: (visited: number, deleted: number) => void,
): Promise<number> {
  const startTime = performance.now();
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const index = store.index("projectIdAndType");
    // Performance note: using openKeyCursor is more efficient than openCursor when we only need keys
    // Empirically, similar batch deletes using openCursor and cursor.delete took about 4x longer.
    // This is likely due to the large size of our serialized data blobs.

    const indexer = IDBKeyRange.only([projectId, type]);
    const request = includeValues
      ? index.openCursor(indexer)
      : index.openKeyCursor(indexer);

    let deletedCount = 0;
    let retained = 0;
    request.onsuccess = (event) => {
      const cursor = (
        event.target as IDBRequest<IDBCursorWithValue | IDBCursor>
      ).result;
      if (cursor) {
        const entryKey = cursor.primaryKey as [string, string];
        const retain = includeValues
          ? predicate(entryKey[1], (cursor as IDBCursorWithValue).value)
          : predicate(entryKey[1]);
        if (!retain) {
          if (includeValues) {
            cursor.delete();
          } else {
            store.delete(cursor.primaryKey as [string, string]);
          }
          deletedCount++;
        } else {
          retained++;
        }
        const visited = deletedCount + retained;
        if (onProgress && visited % FILTER_PROGRESS_INTERVAL === 0) {
          onProgress(visited, deletedCount);
        }
        cursor.continue();
      } else {
        console.debug(
          `Deleted ${deletedCount} shapes from project ${projectId}. retained ${retained}. took ${
            performance.now() - startTime
          } ms.`,
        );
        db.close();
        resolve(deletedCount);
      }
    };
    request.onerror = () => {
      db.close();
      reject(request.error);
    };
  });
}

export async function deleteProjectCache(projectId: string): Promise<void> {
  await filter(projectId, "ReplicadObject", () => false, false);
  await filter(projectId, "AbundanceObject", () => false, false);
  await filter(projectId, "PairCache", () => false, false);
  await filter(projectId, "Binary", () => false, false);
  return;
}
