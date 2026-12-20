/**
 * The editor's top bar takes its height out of the flow canvas, so the bar,
 * the canvas and the 3D view still fill the window, and progress bars show in
 * the bar instead of floating over the page. Right-clicking still places the
 * atom under the pointer now that the canvas starts below the bar. Also covers
 * the menus that open from the bar, and their keyboard use.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/top-bar.test.jsx
 */
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/contexts/AuthContext.jsx", () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => ({ userScopes: [] }),
}));

import "../src/styles/global.css";
import FlowCanvas from "../src/components/main-routes/flowCanvas.jsx";
import LowerHalf from "../src/components/main-routes/lowerHalf.jsx";
import BarMenu from "../src/components/secondary/BarMenu.jsx";
import TopBar from "../src/components/secondary/TopBar.jsx";
import {
  ProgressBarProvider,
  useProgressBar,
} from "../src/components/secondary/ProgressBarManager.jsx";
import { AppStateProvider, RenderingProvider } from "../src/contexts/index.js";
import { TopBarProvider } from "../src/contexts/TopBarContext.jsx";
import GlobalVariables from "../src/js/globalvariables.js";
import { TOP_BAR_HEIGHT } from "../src/js/editorLayout.js";
import { cmenu } from "../src/js/NewMenu.js";

function Progress() {
  useProgressBar("save", true, 40, "Saving");
  return null;
}

function renderEditor({ bar = true } = {}) {
  const windowSize = { width: innerWidth, height: innerHeight };
  const flowProps = { windowSize, setActiveAtom() {}, setExpandedMenu() {} };
  return render(
    <MemoryRouter>
      <AppStateProvider>
        <RenderingProvider>
          <TopBarProvider>
            <ProgressBarProvider>
              <Progress />
              {bar && <TopBar />}
              <FlowCanvas
                {...flowProps}
                shortCuts={{}}
                topInset={bar ? TOP_BAR_HEIGHT : 0}
              />
              <LowerHalf windowSize={windowSize} />
            </ProgressBarProvider>
          </TopBarProvider>
        </RenderingProvider>
      </AppStateProvider>
    </MemoryRouter>,
  );
}

const box = (selector) =>
  document.querySelector(selector).getBoundingClientRect();

afterEach(() => {
  cleanup();
  GlobalVariables.currentMolecule = null;
});

describe("the editor's top bar", () => {
  it("fills the window together with the canvas and the 3D view", () => {
    renderEditor();
    expect(box(".top-bar").height).toBe(TOP_BAR_HEIGHT);
    expect(box("#flow-canvas").top).toBe(TOP_BAR_HEIGHT);
    expect(box("#threeDView").top).toBeCloseTo(box("#flow-canvas").bottom, 0);
    expect(box("#threeDView").bottom).toBeCloseTo(innerHeight, 0);
  });

  it("holds the progress bars, which float where there's no bar", () => {
    const { container, unmount } = renderEditor();
    expect(
      container.querySelector(".top-bar [role=progressbar]").textContent,
    ).toBe("Saving");
    expect(container.querySelector(".save-bar")).toBeNull();
    unmount();

    expect(
      renderEditor({ bar: false }).container.querySelector(".save-bar"),
    ).not.toBeNull();
  });

  it("has the go-up arrow after the path, only inside a molecule", () => {
    const top = { name: "Project", topLevel: true, nodesOnTheScreen: [] };
    GlobalVariables.currentMolecule = {
      name: "Bracket",
      parent: top,
      nodesOnTheScreen: [],
    };
    const { unmount } = renderEditor();
    expect(
      document.querySelector("#molecule-path-link-div").lastElementChild.id,
    ).toBe("go-up-button");
    unmount();

    GlobalVariables.currentMolecule = top;
    renderEditor();
    expect(document.querySelector("#go-up-button")).toBeNull();
  });

  it("places a new atom where the canvas was right-clicked", () => {
    const placeAtom = vi.fn();
    GlobalVariables.currentMolecule = {
      nodesOnTheScreen: [],
      topLevel: true,
      name: "Test",
      placeAtom,
      sendToRender() {},
      clickUp() {},
    };
    renderEditor();
    const canvas = document.querySelector("#flow-canvas");
    const clientY = TOP_BAR_HEIGHT + 100;
    fireEvent.mouseDown(canvas, { button: 2, clientX: 200, clientY });
    // The menu opens around the pointer
    expect(parseInt(cmenu._container.style.top, 10)).toBe(clientY);
    expect(parseInt(cmenu._container.style.left, 10)).toBe(200);

    const item = document.querySelector(".circular-sub-menu a");
    fireEvent.click(item);
    expect(placeAtom).toHaveBeenCalled();
    const { x, y } = placeAtom.mock.calls[0][0];
    expect(x * canvas.width).toBeCloseTo(200, 0);
    expect(y * canvas.height).toBeCloseTo(100, 0);
  });
});

describe("a menu in the top bar", () => {
  const items = [
    { label: "Save", icon: "save", onClick: vi.fn() },
    { label: "Rename", icon: "pencil", onClick: vi.fn(), disabled: true },
    { heading: "View on GitHub" },
    { label: "Repository", icon: "branch", onClick: vi.fn() },
  ];
  const open = () => {
    const view = render(
      <BarMenu label="Project menu" items={() => items}>
        Project
      </BarMenu>,
    );
    const button = view.getByRole("button", { name: "Project menu" });
    fireEvent.click(button);
    return { ...view, button };
  };
  const press = (key) => fireEvent.keyDown(document.activeElement, { key });

  it("runs the chosen entry and closes", () => {
    const { getByRole, queryByRole } = open();
    fireEvent.click(getByRole("menuitem", { name: "Repository" }));
    expect(items[3].onClick).toHaveBeenCalledOnce();
    expect(queryByRole("menu")).toBeNull();
  });

  it("moves through the enabled entries with the arrow keys", () => {
    open();
    expect(document.activeElement.textContent).toBe("Save");
    press("ArrowDown");
    expect(document.activeElement.textContent).toBe("Repository");
    press("ArrowDown");
    expect(document.activeElement.textContent).toBe("Save");
    press("End");
    expect(document.activeElement.textContent).toBe("Repository");
  });

  it("closes on Escape, back to its button, and on a press outside", () => {
    const { button, queryByRole } = open();
    press("Escape");
    expect(queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    expect(queryByRole("menu")).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(queryByRole("menu")).toBeNull();
  });
});
