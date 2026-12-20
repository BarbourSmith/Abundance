/**
 * Checking the stored GitHub login when the app opens: only a login GitHub
 * turns down is forgotten, and an answer that never comes isn't waited for.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/session-check.test.jsx
 */
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { AuthProvider, useAuth } from "../src/contexts/AuthContext.jsx";

const mocks = vi.hoisted(() => ({ request: null }));
vi.mock("../src/js/githubClient.js", async (importOriginal) => ({
  ...(await importOriginal()),
  Octokit: class {
    request = (...args) => mocks.request(...args);
  },
  setSignedInOctokit: () => {},
}));

const TOKEN = "gh_access_token";
let auth;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem(TOKEN, "test-token");
  localStorage.setItem("gh_token_timestamp", String(Date.now()));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.removeItem(TOKEN);
  localStorage.removeItem("gh_token_timestamp");
});

async function openApp(request) {
  mocks.request = request;
  const Harness = () => {
    auth = useAuth();
    return null;
  };
  render(
    <AuthProvider>
      <Harness />
    </AuthProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(16000));
}

it("forgets a login GitHub turns down", async () => {
  await openApp(async () => {
    throw Object.assign(new Error("Bad credentials"), { status: 401 });
  });
  expect(localStorage.getItem(TOKEN)).toBe(null);
  expect(auth.sessionCheckFailed).toBe(false);
});

it("keeps the login when GitHub never answers, and can check again", async () => {
  await openApp(() => new Promise(() => {}));
  expect(auth.isRestoringSession).toBe(false);
  expect(auth.sessionCheckFailed).toBe(true);
  expect(localStorage.getItem(TOKEN)).toBe("test-token");

  mocks.request = async () => ({ data: { login: "me" }, headers: {} });
  await act(() => auth.restoreSession());
  expect(auth.sessionCheckFailed).toBe(false);
  expect(auth.authorizedUserOcto).toBeTruthy();
});

it("leaves a newer login alone", async () => {
  await openApp(async () => {
    localStorage.setItem(TOKEN, "newer");
    throw Object.assign(new Error("Bad credentials"), { status: 401 });
  });
  expect(localStorage.getItem(TOKEN)).toBe("newer");
});
