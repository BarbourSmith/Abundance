/**
 * Wire protocol shared by the Abundance page and the local agent bridge.
 *
 * The page opens a WebSocket to the bridge (never the other way around) and
 * both sides exchange JSON-RPC 2.0 messages:
 *
 *   page   -> bridge  request       "bridge.hello"   (first message; see below)
 *   bridge -> page    request       "tool.call"      { name, arguments }
 *   page   -> bridge  notification  "session.update" (project/focus changed)
 *   page   -> bridge  notification  "tool.progress"  { callId, message, progress, total }
 *
 * This file must stay dependency-free: it is imported by browser code and by
 * the Node bridge (bridge/).
 */

/** Bumped whenever a change would break an older page or bridge. */
export const PROTOCOL_VERSION = 1;

/**
 * From this version on, neither side sends the pairing token. Instead each
 * proves it knows the token:
 *
 *   page   -> bridge  "bridge.hello" { protocolVersion: 2, clientNonce, ...info }
 *   bridge -> page    result { serverNonce, proof: sign("bridge") }
 *   page   -> bridge  "bridge.auth"  { proof: sign("page") }   (only if the bridge's proof checks out)
 *   bridge -> page    result { sessionId, ... }
 *
 * A bridge taking over the port from another does the same with
 * "bridge.handoff" / "bridge.handoff.auth" and the roles "holder" and
 * "requester". Version 1 sends the raw token in "bridge.hello" (and
 * "bridge.handoff"); bridges still accept it while pages move to version 2.
 */
export const MUTUAL_AUTH_VERSION = 2;

/**
 * The text a side signs, with HMAC-SHA256 keyed by the pairing token's UTF-8
 * bytes, to prove it knows the token. Signatures are base64url. The role keeps
 * one side's proof from standing in for the other's, and the two random
 * nonces keep any proof from being replayed.
 * @param {"bridge"|"page"|"holder"|"requester"} role
 * @param {string} clientNonce - from the side that connected
 * @param {string} serverNonce - from the side that accepted
 */
export function proofMessage(role, clientNonce, serverNonce) {
  return `abundance-bridge-v2|${role}|${clientNonce}|${serverNonce}`;
}

/** A nonce as the handshake expects it: 22 to 128 base64url characters. */
export function isNonce(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{22,128}$/.test(value);
}

/** Default localhost port the bridge listens on. */
export const DEFAULT_BRIDGE_PORT = 4455;

/**
 * At most this many chats connect to one tab. When another joins, it takes
 * the place of the one that joined longest ago.
 */
export const MAX_CHATS = 32;

/** Origins that may connect to the bridge (localhost ports are matched by pattern). */
export const PRODUCTION_ORIGINS = ["https://abundance.maslowcnc.com"];

/**
 * Returns true if a page served from `origin` may connect to the bridge.
 * Any http://localhost:<port> or http://127.0.0.1:<port> origin is accepted so
 * the dev server and `vite preview` work; everything else must be listed.
 * @param {string|undefined} origin
 * @param {string[]} [extraOrigins]
 */
export function isAllowedOrigin(origin, extraOrigins = []) {
  if (!origin || typeof origin !== "string") return false;
  if (PRODUCTION_ORIGINS.includes(origin)) return true;
  if (extraOrigins.includes(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
}

/** WebSocket close codes the bridge uses to explain a rejected session. */
export const CLOSE_CODES = Object.freeze({
  BAD_TOKEN: 4001,
  VERSION_MISMATCH: 4002,
  BAD_ORIGIN: 4003,
  HELLO_TIMEOUT: 4004,
  REPLACED: 4005,
  PAGE_DISCONNECT: 4006,
});

/** JSON-RPC error codes used in tool responses. */
export const ERROR_CODES = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  PERMISSION_DENIED: -32001,
  NOT_FOUND: -32002,
  NO_PROJECT: -32003,
  TIMEOUT: -32004,
  CONFLICT: -32005,
});

/** Error thrown by tool implementations; carries a JSON-RPC error code. */
export class ToolError extends Error {
  constructor(code, message, data) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.data = data;
  }
}

export function makeRequest(id, method, params) {
  return { jsonrpc: "2.0", id, method, params };
}

export function makeNotification(method, params) {
  return { jsonrpc: "2.0", method, params };
}

export function makeResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

export function makeError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id, error };
}

/**
 * Parse one incoming frame. Returns null (instead of throwing) for anything
 * that is not a JSON-RPC 2.0 object so a bad frame can never crash a socket.
 * @param {string} text
 */
export function parseMessage(text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return null;
  return msg;
}
