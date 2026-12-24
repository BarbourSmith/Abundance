/**
 * Coming back to the projects page: the tab and its sorting are as they were.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/projects-tab-and-sort.test.jsx
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowseSettingsProvider } from "../src/contexts/index.js";
import { TutorialProvider } from "../src/tutorial/TutorialManager.tsx";
import LoginMode from "../src/components/main-routes/LoginMode.jsx";

vi.mock("../src/contexts/index.js", async (original) => ({
  ...(await original()),
  useAuth: () => ({
    isAuthorized: false,
    authorizedUserOcto: null,
    isRestoringSession: false,
  }),
  useAppState: () => ({ exportPopUp: false, setExportPopUp() {} }),
  useProject: () => ({}),
  useRendering: () => ({}),
}));

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify({ repos: [] })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sort = () => screen.getByRole("combobox").value;

it("keeps the tab and the sorting picked before opening a project", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BrowseSettingsProvider>
        <TutorialProvider>
          <MemoryRouter
            initialEntries={[
              {
                pathname: "/",
                state: { fromRunMode: true, projectTab: "featured" },
              },
            ]}
          >
            <Routes>
              <Route
                path="/"
                element={
                  <>
                    <LoginMode />
                    <Link to="/run/ada/lamp">open</Link>
                  </>
                }
              />
              <Route
                path="/run/:owner/:repo"
                element={
                  <Link to="/" state={{ fromRunMode: true }}>
                    back
                  </Link>
                }
              />
            </Routes>
          </MemoryRouter>
        </TutorialProvider>
      </BrowseSettingsProvider>
    </QueryClientProvider>,
  );
  // The link asked for Featured, which has no sorting
  expect(screen.queryByRole("combobox")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Molecule library" }));
  expect(sort()).toBe("byStars");
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "byName" },
  });

  fireEvent.click(screen.getByText("open"));
  fireEvent.click(screen.getByText("back"));
  expect(sort()).toBe("byName");
});
