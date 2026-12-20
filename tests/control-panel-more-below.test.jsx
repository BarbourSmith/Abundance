/**
 * The arrow that shows a control panel has more below what fits in it.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/control-panel-more-below.test.jsx
 */
import React from "react";
import { afterEach, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SimpleControlPanel } from "../src/components/secondary/SimpleControlPanel.jsx";

afterEach(cleanup);

const parameters = (count) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `p${i}`,
      { type: "number", label: `Parameter ${i}`, value: i },
    ]),
  );
const panel = (count) => (
  <SimpleControlPanel controls={parameters(count)} maxHeight={300} />
);
const arrow = () =>
  screen.queryByRole("button", { name: "Scroll down for more" });
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

it("shows until the end of the list is reached", async () => {
  const { container } = render(panel(20));
  await waitFor(() => expect(arrow()).toBeTruthy());
  const list = container.querySelector(".scp-list");

  fireEvent.click(arrow());
  await waitFor(() => expect(list.scrollTop).toBeGreaterThan(0));

  list.scrollTo({ top: list.scrollHeight, behavior: "instant" });
  await waitFor(() => expect(arrow()).toBe(null));
  list.scrollTo({ top: 0, behavior: "instant" });
  await waitFor(() => expect(arrow()).toBeTruthy());
});

it("isn't there when everything fits", async () => {
  render(panel(2));
  await settle();
  expect(arrow()).toBe(null);
});

it("follows parameters being added and removed", async () => {
  const { rerender } = render(panel(2));
  rerender(panel(20));
  await waitFor(() => expect(arrow()).toBeTruthy());
  rerender(panel(2));
  await waitFor(() => expect(arrow()).toBe(null));
});
