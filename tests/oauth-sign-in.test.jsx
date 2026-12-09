/**
 * Sign-in callback: the code is exchanged only for a sign-in this tab
 * started (matching `state`), and the page it goes to afterwards is always
 * on this site.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/oauth-sign-in.test.jsx
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const auth = {
  isAuthorized: false,
  setIsAuthorized: vi.fn(),
  authorizedUserOcto: null,
  setAuthorizedUserOcto: vi.fn(),
  storeToken: vi.fn(),
  setUserScopes: vi.fn(),
  setIsReauthentication: vi.fn(),
  setIsReturningFromMode: vi.fn(),
};
vi.mock("../src/contexts/AuthContext", () => ({ useAuth: () => auth }));

import Callback from "../src/components/main-routes/CallBack.jsx";
import {
  PENDING_MAX_AGE_MS,
  beginOAuth,
  consumeOAuthCallback,
  pkceChallenge,
  safeReturnPath,
} from "../src/js/oauthState.js";

const TOKEN = "test-token-not-real";
let requests;

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

beforeEach(() => {
  sessionStorage.clear();
  requests = [];
  for (const fn of Object.values(auth)) {
    if (typeof fn === "function") fn.mockClear();
  }
  window.fetch = vi.fn(async (input) => {
    const url = typeof input === "string" ? input : input.url;
    requests.push(url);
    if (url.includes("/api/")) return jsonResponse({ success: true, message: TOKEN });
    if (url.includes("api.github.com/user")) {
      return jsonResponse({ login: "tester" }, 200, {
        "x-oauth-scopes": "public_repo",
      });
    }
    if (url.includes("fetchSingleRepo")) return jsonResponse({});
    return jsonResponse({}, 404);
  });
});

afterEach(cleanup);

function exchangeRequests() {
  return requests.filter((url) => url.includes("/api/"));
}

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}</div>;
}

function renderCallback(search) {
  return render(
    <MemoryRouter initialEntries={[`/callback${search}`]}>
      <Routes>
        <Route
          path="/callback"
          element={<Callback setRedirectType={() => {}} />}
        />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function landsOn(view, path) {
  await waitFor(() => expect(view.getByTestId("where").textContent).toBe(path));
}

describe("safeReturnPath", () => {
  const origin = "https://abundance.example";
  it.each([
    ["/", "/"],
    ["/run/alice/widget", "/run/alice/widget"],
    ["/alice/widget?x=1#top", "/alice/widget?x=1#top"],
  ])("keeps %s", (input, expected) => {
    expect(safeReturnPath(input, "/", origin)).toBe(expected);
  });

  it.each([
    "//evil.example",
    "//evil.example/run/a/b",
    "/\\evil.example",
    "\\\\evil.example",
    "https://evil.example/",
    "javascript:alert(1)",
    "\t//evil.example",
    "/\t/evil.example",
    "evil",
    "",
    null,
    undefined,
    42,
  ])("rejects %j", (input) => {
    expect(safeReturnPath(input, "/", origin)).toBe("/");
  });
});

describe("consumeOAuthCallback", () => {
  it("accepts the state this tab saved, once", async () => {
    const { state } = await beginOAuth({ returnTo: "/a/b" });
    const first = consumeOAuthCallback(`?code=c1&state=${state}`);
    expect(first).toMatchObject({ ok: true, code: "c1", returnTo: "/a/b" });
    const again = consumeOAuthCallback(`?code=c1&state=${state}`);
    expect(again).toEqual({ ok: false, reason: "no-pending-sign-in" });
  });

  it.each([
    ["?code=c1&state=wrong", "state-mismatch"],
    ["?code=c1", "missing-state"],
    ["?state=STATE", "missing-code"],
    ["?error=access_denied&state=STATE", "provider-error"],
  ])("rejects %s", async (search, reason) => {
    const { state } = await beginOAuth({});
    const result = consumeOAuthCallback(search.replace("STATE", state));
    expect(result).toEqual({ ok: false, reason });
    expect(sessionStorage.length).toBe(0);
  });

  it("rejects a callback with no sign-in started", () => {
    expect(consumeOAuthCallback("?code=c1&state=abc")).toEqual({
      ok: false,
      reason: "no-pending-sign-in",
    });
  });

  it("rejects a stale sign-in", async () => {
    const { state } = await beginOAuth({});
    const later = Date.now() + PENDING_MAX_AGE_MS + 1000;
    expect(
      consumeOAuthCallback(`?code=c1&state=${state}`, sessionStorage, later),
    ).toEqual({ ok: false, reason: "expired" });
  });

  it("makes a fresh random state each time", async () => {
    const a = (await beginOAuth({})).state;
    const b = (await beginOAuth({})).state;
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("PKCE", () => {
  it("computes the S256 challenge", async () => {
    // Expected value computed independently with Node's crypto module
    expect(
      await pkceChallenge("abundance-pkce-test-verifier-0123456789-ABCDEF~._"),
    ).toBe("CWG6AO_eOS1Y2Irg75VQ1VCMe9tGeZHHaIaw9swPlDk");
  });

  it("keeps the verifier for the callback only when enabled", async () => {
    const off = await beginOAuth({});
    expect(off.codeChallenge).toBeNull();
    expect(consumeOAuthCallback(`?code=c&state=${off.state}`).verifier).toBeNull();

    const on = await beginOAuth({ usePkce: true });
    const callback = consumeOAuthCallback(`?code=c&state=${on.state}`);
    expect(callback.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(on.codeChallenge).toBe(await pkceChallenge(callback.verifier));
  });
});

describe("Callback page", () => {
  it("signs in and goes to the saved page", async () => {
    const { state } = await beginOAuth({ returnTo: "/run/alice/widget" });
    const view = renderCallback(`?code=good&state=${state}`);
    await landsOn(view, "/run/alice/widget");
    expect(exchangeRequests()).toHaveLength(1);
    expect(exchangeRequests()[0]).toContain("code=good");
    expect(exchangeRequests()[0]).not.toContain("code_verifier");
    expect(auth.storeToken).toHaveBeenCalledWith(TOKEN);
    expect(auth.setIsAuthorized).toHaveBeenLastCalledWith(true);
  });

  it("sends the PKCE verifier with the code", async () => {
    const { state } = await beginOAuth({ usePkce: true });
    const view = renderCallback(`?code=good&state=${state}`);
    await landsOn(view, "/");
    expect(exchangeRequests()[0]).toMatch(/code_verifier=[A-Za-z0-9_-]{43}/);
    expect(auth.storeToken).toHaveBeenCalledWith(TOKEN);
  });

  it("goes to a fork's project page", async () => {
    const { state } = await beginOAuth({
      authType: "fork",
      currentRepo: { owner: "alice", repo: "widget" },
    });
    const view = renderCallback(`?code=good&state=${state}`);
    await landsOn(view, "/run/alice/widget");
  });

  it.each([
    ["a mismatched state", "?code=attacker&state=wrong"],
    ["a missing state", "?code=attacker"],
    ["an error from GitHub", "?error=access_denied&state=STATE"],
    ["a missing code", "?state=STATE"],
  ])("never exchanges the code with %s", async (_label, search) => {
    const { state } = await beginOAuth({ returnTo: "/run/alice/widget" });
    const view = renderCallback(search.replace("STATE", state));
    await landsOn(view, "/");
    expect(exchangeRequests()).toHaveLength(0);
    expect(auth.storeToken).not.toHaveBeenCalled();
    expect(auth.setAuthorizedUserOcto).not.toHaveBeenCalled();
  });

  it("never exchanges a code when this tab started no sign-in", async () => {
    const forged = encodeURIComponent(
      JSON.stringify({ returnTo: "//evil.example" }),
    );
    const view = renderCallback(`?code=attacker&state=${forged}`);
    await landsOn(view, "/");
    expect(exchangeRequests()).toHaveLength(0);
    expect(auth.storeToken).not.toHaveBeenCalled();
  });

  it.each(["//evil.example", "/\\evil.example", "https://evil.example/a/b"])(
    "sends a returnTo of %s to / instead",
    async (returnTo) => {
      const { state } = await beginOAuth({ returnTo });
      const view = renderCallback(`?code=good&state=${state}`);
      await landsOn(view, "/");
      expect(auth.storeToken).toHaveBeenCalledWith(TOKEN);
    },
  );

  it("keeps no token when the exchange fails", async () => {
    window.fetch.mockImplementation(async (input) => {
      requests.push(String(input));
      return jsonResponse({ success: false, message: "bad_verification_code" }, 400);
    });
    const { state } = await beginOAuth({ returnTo: "/run/alice/widget" });
    const view = renderCallback(`?code=bad&state=${state}`);
    await landsOn(view, "/");
    expect(auth.storeToken).not.toHaveBeenCalled();
    expect(auth.setIsAuthorized).toHaveBeenLastCalledWith(false);
  });
});
