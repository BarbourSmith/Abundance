/**
 * Looking a project up in the index: a failure offers to try again, and an
 * answer that arrives after another project was opened is ignored.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/project-lookup.test.jsx
 */
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import GlobalVariables from "../src/js/globalvariables.js";
import {
  ProjectProvider,
  useProject,
} from "../src/contexts/ProjectContext.jsx";

vi.mock("../src/contexts/AuthContext.jsx", () => ({
  useAuth: () => ({ authorizedUserOcto: {} }),
}));
vi.mock("../src/contexts/AppStateContext.jsx", () => ({
  useAppState: () => ({ setNotification: () => {} }),
}));

let project;
const loadProject = vi.fn();
const answer = (repoName) =>
  new Response(JSON.stringify({ item: { owner: "me", repoName } }));

beforeEach(() => {
  const Harness = () => {
    project = useProject();
    return null;
  };
  GlobalVariables.resetView = () => {};
  GlobalVariables.currentAWSnode = null;
  render(
    <MemoryRouter>
      <ProjectProvider loadProject={loadProject}>
        <Harness />
      </ProjectProvider>
    </MemoryRouter>,
  );
});

afterEach(() => {
  cleanup();
  GlobalVariables.topLevelMolecule = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("shows a failed lookup and opens the project on a second try", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 500 }))
    .mockImplementation(async () => answer("Box"));
  vi.stubGlobal("fetch", fetch);
  await act(() => project.loadProjectManager("me", "Box"));
  expect(screen.getByRole("alert").textContent).toContain(
    "Couldn't open me/Box",
  );
  expect(project.loadingProject).toBe(false);

  await act(async () => screen.getByText("Try again").click());
  await vi.waitFor(() => expect(loadProject).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("alert")).toBe(null);
});

it("ignores an answer for a project that has since been left", async () => {
  let answerFirst;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockImplementationOnce(() => new Promise((r) => (answerFirst = r)))
      .mockImplementation(async () => answer("Chair")),
  );
  await act(async () => {
    const first = project.loadProjectManager("me", "Box");
    await project.loadProjectManager("me", "Chair");
    answerFirst(answer("Box"));
    await first;
  });
  expect(loadProject).toHaveBeenCalledTimes(1);
  expect(GlobalVariables.currentAWSnode.repoName).toBe("Chair");
});

it("offers to try again when the project file doesn't arrive", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => answer("Box")),
  );
  loadProject
    .mockRejectedValueOnce(new DOMException("stalled", "TimeoutError"))
    .mockResolvedValue();
  await act(() => project.loadProjectManager("me", "Box"));
  expect(screen.getByRole("alert").textContent).toContain("too long");

  await act(async () => screen.getByText("Try again").click());
  await vi.waitFor(() => expect(loadProject).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alert")).toBe(null);
});
