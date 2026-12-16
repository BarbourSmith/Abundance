import React from "react";
import { render, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "react-query";
import { vi, describe, it, expect, afterEach } from "vitest";
import { BrowseSettingsProvider } from "../src/contexts/index.js";
import { TutorialProvider } from "../src/tutorial/TutorialManager";

// Only the project list's requests are under test; stub the project and
// auth contexts its children read
vi.mock("../src/contexts/index.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useProject: () => ({ renameProject: async () => null }),
    useAuth: () => ({ authorizedUserOcto: null, isAuthorized: false }),
  };
});

vi.mock("../src/contexts/AuthContext.jsx", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useAuth: () => ({ authorizedUserOcto: null, isAuthorized: false }),
  };
});

const { ShowProjects } =
  await import("../src/components/main-routes/LoginMode.jsx");

const INDEX = "hg5gsgv9te.execute-api.us-east-2.amazonaws.com";
const PRIVATE_LISTS = ["mode=user", "queryLikedProjects"];

function fakeOctokit(token) {
  return { auth: async () => ({ token }) };
}

function listRequests(fetchSpy) {
  return fetchSpy.mock.calls
    .map(([url, init]) => ({ url: String(url), init: init || {} }))
    .filter(({ url }) => url.includes(INDEX))
    .filter(({ url }) => PRIVATE_LISTS.some((part) => url.includes(part)));
}

function Page({ client, user, octokit }) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BrowseSettingsProvider>
          <TutorialProvider>
            <ShowProjects
              projectToShow="owned"
              setExportPopUp={() => {}}
              setProjectsToShow={() => {}}
              user={user}
              authorizedUserOcto={octokit}
              setNoUserBrowsing={() => {}}
            />
          </TutorialProvider>
        </BrowseSettingsProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("your project lists", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("wait for the sign-in, then ask with the token", async () => {
    const fetchSpy = vi
      .spyOn(window, "fetch")
      .mockImplementation(async () =>
        new Response(JSON.stringify({ repos: [] }), { status: 200 }),
      );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    // The user name is known before the sign-in object is ready
    const { rerender } = render(
      <Page client={client} user="someone" octokit={null} />,
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(listRequests(fetchSpy)).toEqual([]);

    rerender(
      <Page client={client} user="someone" octokit={fakeOctokit("t0ken")} />,
    );
    await waitFor(() => expect(listRequests(fetchSpy).length).toBe(2));
    for (const { init } of listRequests(fetchSpy)) {
      expect(init.headers).toEqual({ Authorization: "Bearer t0ken" });
    }
  });
});
