/**
 * The page's copy of the bridge pairing token, kept as a key rather than text.
 *
 * The pasted token is imported once as a non-extractable WebCrypto HMAC key
 * and the text is dropped. The key is stored in IndexedDB: page code can sign
 * with it while it runs, but nothing can read the token back out. Signing
 * follows proofMessage in ./protocol.js, so it matches bridge/token.js.
 */
import { proofMessage } from "./protocol.js";

const DB_NAME = "abundance-agent-bridge";
const STORE = "keys";
const KEY_ID = "pairing";

function subtle() {
  const s = globalThis.crypto?.subtle;
  if (!s) {
    throw new Error(
      "This browser can't do the bridge handshake (no WebCrypto). Use an up-to-date Chrome or Firefox.",
    );
  }
  return s;
}

/** Import a pasted pairing token as a sign-only HMAC-SHA256 key. */
export function importPairingKey(token) {
  return subtle().importKey(
    "raw",
    new TextEncoder().encode(token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

function base64url(buffer) {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** A random nonce for the handshake: 24 bytes as base64url. */
export function newNonce() {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  return base64url(bytes);
}

/** The proof for `role`, as bridge/token.js signProof computes it. */
export async function signProof(key, role, clientNonce, serverNonce) {
  const signature = await subtle().sign(
    "HMAC",
    key,
    new TextEncoder().encode(proofMessage(role, clientNonce, serverNonce)),
  );
  return base64url(signature);
}

/** Compare two strings without stopping at the first difference. */
export function sameProof(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Where the key is kept: IndexedDB in browsers, memory where there is none
 * (tests in Node, or storage blocked), which only lasts until reload.
 * @returns {{ get(): Promise<CryptoKey|null>, set(key: CryptoKey): Promise<void>, clear(): Promise<void> }}
 */
export function createKeyStore(indexedDB = globalThis.indexedDB) {
  let memory = null;
  const memoryStore = {
    get: async () => memory,
    set: async (key) => {
      memory = key;
    },
    clear: async () => {
      memory = null;
    },
  };
  if (!indexedDB) return memoryStore;

  let dbPromise = null;
  const open = () => {
    dbPromise ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  };
  const run = async (mode, fn) => {
    const db = await open();
    return request(fn(db.transaction(STORE, mode).objectStore(STORE)));
  };
  // Fall back to memory if IndexedDB refuses (private windows in some browsers)
  const guarded =
    (op, fallback) =>
    async (...args) => {
      try {
        return await op(...args);
      } catch {
        return fallback(...args);
      }
    };
  return {
    get: guarded(
      async () => (await run("readonly", (s) => s.get(KEY_ID))) ?? memory,
      memoryStore.get,
    ),
    set: guarded(async (key) => {
      memory = key;
      await run("readwrite", (s) => s.put(key, KEY_ID));
    }, memoryStore.set),
    clear: guarded(async () => {
      memory = null;
      await run("readwrite", (s) => s.delete(KEY_ID));
    }, memoryStore.clear),
  };
}
