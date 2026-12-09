/**
 * Bookkeeping for the GitHub OAuth web flow.
 *
 * Before sending the browser to GitHub we make a random `state` value (and,
 * when enabled, a PKCE verifier) and keep them, with where to go afterwards,
 * in this tab's sessionStorage. GitHub hands `state` back on /callback, and
 * the callback must match it against what this tab saved before it exchanges
 * the code. Everything the callback acts on (where to go, what kind of
 * sign-in it was) comes from sessionStorage, never from the callback URL.
 */

const PENDING_KEY = "abundance.oauthPending";

/** How long a sign-in may take on GitHub's pages before we refuse it. */
export const PENDING_MAX_AGE_MS = 30 * 60 * 1000;

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A URL-safe random string from `byteCount` random bytes. */
export function randomToken(byteCount = 32) {
  return base64url(crypto.getRandomValues(new Uint8Array(byteCount)));
}

/** The S256 PKCE challenge for a verifier, or null without WebCrypto. */
export async function pkceChallenge(verifier) {
  // crypto.subtle only exists in secure contexts (https, localhost)
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64url(new Uint8Array(digest));
}

/**
 * Starts a sign-in: saves what the callback needs and returns the `state`
 * and PKCE challenge to send to GitHub. `codeChallenge` is null when PKCE is
 * off or unavailable.
 */
export async function beginOAuth(
  { authType, currentRepo = null, returnTo, usePkce = false } = {},
  storage = sessionStorage,
) {
  const state = randomToken(32);
  let verifier = null;
  let codeChallenge = null;
  if (usePkce) {
    verifier = randomToken(32);
    codeChallenge = await pkceChallenge(verifier);
    if (!codeChallenge) verifier = null;
  }
  storage.setItem(
    PENDING_KEY,
    JSON.stringify({
      state,
      verifier,
      authType: authType ?? null,
      currentRepo,
      returnTo: returnTo ?? null,
      createdAt: Date.now(),
    }),
  );
  return { state, codeChallenge };
}

/** Forgets any sign-in this tab started. */
export function clearPendingOAuth(storage = sessionStorage) {
  try {
    storage.removeItem(PENDING_KEY);
  } catch {
    // storage unavailable; nothing to clear
  }
}

/**
 * Checks a /callback query string against the sign-in this tab started, and
 * forgets that sign-in either way, so a callback URL works at most once.
 *
 * Returns `{ ok: true, code, verifier, authType, currentRepo, returnTo }`,
 * or `{ ok: false, reason }` when the code must not be exchanged.
 */
export function consumeOAuthCallback(
  search,
  storage = sessionStorage,
  now = Date.now(),
) {
  const params = new URLSearchParams(search);
  let pending = null;
  try {
    pending = JSON.parse(storage.getItem(PENDING_KEY) || "null");
  } catch {
    pending = null;
  }
  clearPendingOAuth(storage);

  if (params.get("error")) return { ok: false, reason: "provider-error" };
  const code = params.get("code");
  const state = params.get("state");
  if (!code) return { ok: false, reason: "missing-code" };
  if (!state) return { ok: false, reason: "missing-state" };
  if (!pending || typeof pending.state !== "string") {
    return { ok: false, reason: "no-pending-sign-in" };
  }
  if (
    typeof pending.createdAt !== "number" ||
    now - pending.createdAt > PENDING_MAX_AGE_MS ||
    now < pending.createdAt
  ) {
    return { ok: false, reason: "expired" };
  }
  if (pending.state !== state) return { ok: false, reason: "state-mismatch" };

  return {
    ok: true,
    code,
    verifier: typeof pending.verifier === "string" ? pending.verifier : null,
    authType: pending.authType ?? undefined,
    currentRepo: pending.currentRepo ?? null,
    returnTo: pending.returnTo ?? null,
  };
}

/**
 * `path` if it is a path on this site, otherwise `fallback`. Rejects other
 * origins, protocol-relative (`//host`) and backslash (`/\host`) forms, and
 * anything with control characters, which browsers strip before parsing.
 */
export function safeReturnPath(
  path,
  fallback = "/",
  origin = window.location.origin,
) {
  if (typeof path !== "string") return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return fallback;
  if (!/^\/(?![/\\])/.test(path)) return fallback;
  try {
    const url = new URL(path, origin);
    if (url.origin !== origin) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}
