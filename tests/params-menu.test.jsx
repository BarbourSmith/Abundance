/**
 * The panel is often built for the top-level molecule before the project's
 * atoms arrive in it.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/params-menu.test.jsx
 */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({}));
vi.mock("../src/contexts/index.js", () => ({
  useAppState: () => app,
}));
vi.mock("../src/contexts/AuthContext", () => ({ useAuth: () => ({}) }));

import ParamsMenu from "../src/components/secondary/ParamsMenu.jsx";

afterEach(cleanup);

it("shows the project's inputs once it has loaded", () => {
  let params = {
    name: { type: "string", value: "Molecule", label: "Molecule Name" },
  };
  app.activeAtom = {
    topLevel: true,
    createInputParams: () => ({ ...params }),
    createPredictedParams: () => ({}),
  };
  app.projectLoadCount = 0;
  const menu = () => <ParamsMenu embedded readOnly />;
  const { rerender } = render(menu());
  expect(screen.getByText(/Molecule Name/)).toBeTruthy();

  params = { scale: { type: "number", value: 2, label: "Scale Factor" } };
  app.projectLoadCount = 1;
  rerender(menu());
  expect(screen.getByText(/Scale Factor/)).toBeTruthy();
  expect(screen.queryByText(/Molecule Name/)).toBeNull();
});
