// Laying out atoms on the flow canvas (src/js/atomLayout.js): wires should run
// left to right, cross as little as possible, and atoms shouldn't overlap.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/atom-layout.test.js

import { describe, it, expect } from "vitest";
import { layoutAtoms, layoutQuality } from "../src/js/atomLayout.js";

// The editor's flow canvas on a 1500 x 900 window: full width, 45% of the
// height, atoms a 65th of the width across (capped by the height)
const VIEW = { width: 1500, height: 405, radius: 405 / 18 };

const input = (id, y) => ({ id, x: 0.025, y, role: "input" });
const output = (y = 0.5) => ({ id: "out", x: 0.98, y, role: "output" });
const atom = (id, x, y, free = true) => ({ id, x, y, free });
const wire = (from, to) => ({ from, to });

/** The graph with the layout's moves applied. */
function arranged(graph, options) {
  const moved = layoutAtoms(graph, VIEW, options);
  return {
    moved,
    graph: {
      nodes: graph.nodes.map((n) => ({ ...n, ...(moved.get(n.id) || {}) })),
      edges: graph.edges,
    },
  };
}

const at = (graph, id) => graph.nodes.find((n) => n.id === id);

/** Every atom center stays on the canvas, clear of its edges. */
function expectOnCanvas(graph) {
  const r = VIEW.radius;
  for (const n of graph.nodes) {
    expect(n.x * VIEW.width, n.id).toBeGreaterThanOrEqual(r - 0.5);
    expect(n.x * VIEW.width, n.id).toBeLessThanOrEqual(VIEW.width - r + 0.5);
    expect(n.y * VIEW.height, n.id).toBeGreaterThanOrEqual(r - 0.5);
    expect(n.y * VIEW.height, n.id).toBeLessThanOrEqual(VIEW.height - r + 0.5);
  }
}

describe("laying out a whole molecule", () => {
  it("lines a chain up left to right, ending level with the Output", () => {
    // Placed the way the agent bridge used to: a staircase in creation order
    const graph = {
      nodes: [
        output(0.5),
        atom("move", 0.18, 0.2),
        atom("extrude", 0.26, 0.32),
        atom("rect", 0.34, 0.44),
      ],
      edges: [
        wire("rect", "extrude"),
        wire("extrude", "move"),
        wire("move", "out"),
      ],
    };
    expect(layoutQuality(graph, VIEW).backward).toBe(2);
    const { graph: after } = arranged(graph);
    expect(layoutQuality(after, VIEW)).toEqual({
      backward: 0,
      crossings: 0,
      hidden: 0,
      overlaps: 0,
    });
    expect(at(after, "rect").x).toBeLessThan(at(after, "extrude").x);
    expect(at(after, "extrude").x).toBeLessThan(at(after, "move").x);
    expect(at(after, "move").y).toBe(at(after, "out").y);
  });

  it("never moves Inputs, and only levels the Output with its feeder", () => {
    const graph = {
      nodes: [
        input("w", 0.15),
        input("h", 0.24),
        output(0.6),
        atom("rect", 0.7, 0.9),
        atom("extrude", 0.1, 0.1),
      ],
      edges: [
        wire("w", "rect"),
        wire("h", "extrude"),
        wire("rect", "extrude"),
        wire("extrude", "out"),
      ],
    };
    const { moved, graph: after } = arranged(graph);
    expect(moved.has("w")).toBe(false);
    expect(moved.has("h")).toBe(false);
    expect([...moved.keys()].sort()).toEqual(["extrude", "out", "rect"]);
    expect(at(after, "out").x).toBe(0.98);
    expect(at(after, "out").y).toBe(at(after, "extrude").y);
  });

  it("orders rows so wires don't cross", () => {
    // Two parts whose wires cross on the way into an Assembly
    const graph = {
      nodes: [
        output(0.5),
        atom("a1", 0.2, 0.2),
        atom("b1", 0.2, 0.8),
        atom("a2", 0.5, 0.8),
        atom("b2", 0.5, 0.2),
        atom("assembly", 0.8, 0.5),
      ],
      edges: [
        wire("a1", "a2"),
        wire("b1", "b2"),
        wire("a2", "assembly"),
        wire("b2", "assembly"),
        wire("assembly", "out"),
      ],
    };
    expect(layoutQuality(graph, VIEW).crossings).toBe(1);
    const { graph: after } = arranged(graph);
    expect(layoutQuality(after, VIEW)).toMatchObject({
      backward: 0,
      crossings: 0,
      overlaps: 0,
    });
  });

  it("keeps atoms off a wire that skips their column", () => {
    // Thickness feeds both the first atom and the last; the wire to the last
    // passes the middle columns
    const graph = {
      nodes: [
        input("thickness", 0.15),
        output(0.5),
        atom("a", 0.5, 0.5),
        atom("b", 0.5, 0.5),
        atom("c", 0.5, 0.5),
      ],
      edges: [
        wire("thickness", "a"),
        wire("a", "b"),
        wire("b", "c"),
        wire("thickness", "c"),
        wire("c", "out"),
      ],
    };
    const { graph: after } = arranged(graph);
    expect(layoutQuality(after, VIEW)).toEqual({
      backward: 0,
      crossings: 0,
      hidden: 0,
      overlaps: 0,
    });
  });

  it("stacks atoms without wires beside the Inputs", () => {
    const graph = {
      nodes: [
        input("width", 0.15),
        output(0.5),
        atom("readme", 0.9, 0.9),
        atom("constant", 0.5, 0.5),
        atom("rect", 0.3, 0.3),
      ],
      edges: [wire("width", "rect"), wire("rect", "out")],
    };
    const { graph: after } = arranged(graph);
    expect(at(after, "readme").x).toBeCloseTo(at(after, "constant").x, 4);
    expect(at(after, "readme").x).toBeLessThan(at(after, "rect").x);
    expect(layoutQuality(after, VIEW).overlaps).toBe(0);
  });

  it("staggers a column too full to fit and keeps it on the canvas", () => {
    // Twelve parts into one Assembly
    const parts = Array.from({ length: 12 }, (_, i) => atom(`p${i}`, 0.5, 0.5));
    const graph = {
      nodes: [output(0.5), ...parts, atom("assembly", 0.5, 0.5)],
      edges: [
        ...parts.map((p) => wire(p.id, "assembly")),
        wire("assembly", "out"),
      ],
    };
    const { graph: after } = arranged(graph);
    expectOnCanvas(after);
    expect(layoutQuality(after, VIEW)).toMatchObject({
      backward: 0,
      overlaps: 0,
    });
    const xs = new Set(parts.map((p) => at(after, p.id).x));
    expect(xs.size).toBe(2);
  });

  it("survives a cycle", () => {
    const graph = {
      nodes: [output(), atom("a", 0.3, 0.3), atom("b", 0.6, 0.6)],
      edges: [wire("a", "b"), wire("b", "a"), wire("b", "out")],
    };
    const { graph: after } = arranged(graph);
    expect(layoutQuality(after, VIEW).overlaps).toBe(0);
    expectOnCanvas(after);
  });

  it("works on a molecule with no Inputs or Output", () => {
    const graph = {
      nodes: [atom("a", 0.9, 0.9), atom("b", 0.1, 0.1)],
      edges: [wire("a", "b")],
    };
    const { graph: after } = arranged(graph);
    expect(at(after, "a").x).toBeLessThan(at(after, "b").x);
    expectOnCanvas(after);
  });
});

describe("placing new atoms among ones that stay", () => {
  // A hand-arranged molecule: Rectangle → Extrude → Move → Output, spaced out
  const handMade = () => ({
    nodes: [
      input("thickness", 0.15),
      output(0.5),
      atom("rect", 0.2, 0.5, false),
      atom("extrude", 0.45, 0.5, false),
      atom("move", 0.7, 0.5, false),
    ],
    edges: [
      wire("rect", "extrude"),
      wire("thickness", "extrude"),
      wire("extrude", "move"),
      wire("move", "out"),
    ],
  });

  it("puts an atom inserted into a wire between its ends, moving nothing else", () => {
    const graph = handMade();
    graph.nodes.push(atom("rotate", 0.85, 0.2));
    graph.edges = graph.edges.filter(
      (e) => !(e.from === "extrude" && e.to === "move"),
    );
    graph.edges.push(wire("extrude", "rotate"), wire("rotate", "move"));
    const { moved, graph: after } = arranged(graph);
    expect([...moved.keys()]).toEqual(["rotate"]);
    expect(at(after, "rotate").x).toBeGreaterThan(0.45);
    expect(at(after, "rotate").x).toBeLessThan(0.7);
    expect(layoutQuality(after, VIEW)).toMatchObject({
      backward: 0,
      crossings: 0,
      overlaps: 0,
    });
  });

  it("moves the atoms to the right over when there's no room", () => {
    const graph = handMade();
    at(graph, "move").x = 0.5;
    graph.nodes.push(
      atom("sideways", 0.5, 0.5, false),
      atom("rotate", 0.9, 0.9),
    );
    graph.edges = graph.edges.filter(
      (e) => !(e.from === "extrude" && e.to === "move"),
    );
    graph.edges.push(wire("extrude", "rotate"), wire("rotate", "move"));
    // An atom left of the insertion stays; the ones from it rightward move
    at(graph, "sideways").x = 0.2;
    at(graph, "sideways").y = 0.85;
    const { moved, graph: after } = arranged(graph);
    expect(moved.has("rect")).toBe(false);
    expect(moved.has("extrude")).toBe(false);
    expect(moved.has("sideways")).toBe(false);
    expect(at(after, "move").x).toBeGreaterThan(0.5);
    expect(layoutQuality(after, VIEW)).toMatchObject({
      backward: 0,
      overlaps: 0,
    });
  });

  it("leaves the others exactly where they are without makeRoom", () => {
    const graph = handMade();
    at(graph, "move").x = 0.5;
    graph.nodes.push(atom("rotate", 0.9, 0.9));
    graph.edges = graph.edges.filter(
      (e) => !(e.from === "extrude" && e.to === "move"),
    );
    graph.edges.push(wire("extrude", "rotate"), wire("rotate", "move"));
    const { moved } = arranged(graph, { makeRoom: false });
    expect([...moved.keys()]).toEqual(["rotate"]);
  });

  it("grows a new chain out from where it connects", () => {
    // A new part (Circle → Extrude) cut out of the hand-made one with a Difference
    const graph = handMade();
    graph.nodes.push(
      atom("circle", 0.5, 0.5),
      atom("extrude2", 0.5, 0.5),
      atom("difference", 0.5, 0.5),
    );
    graph.edges = graph.edges.filter(
      (e) => !(e.from === "move" && e.to === "out"),
    );
    graph.edges.push(
      wire("circle", "extrude2"),
      wire("move", "difference"),
      wire("extrude2", "difference"),
      wire("difference", "out"),
    );
    const { graph: after } = arranged(graph);
    expect(layoutQuality(after, VIEW)).toMatchObject({
      backward: 0,
      crossings: 0,
      overlaps: 0,
    });
    expect(at(after, "circle").x).toBeLessThan(at(after, "extrude2").x);
    expect(at(after, "difference").x).toBeGreaterThan(at(after, "move").x);
  });

  it("finds a free spot for an atom wired to nothing", () => {
    const graph = handMade();
    graph.nodes.push(atom("constant", 0.45, 0.5));
    const { graph: after } = arranged(graph);
    expect(layoutQuality(after, VIEW).overlaps).toBe(0);
    expectOnCanvas(after);
  });
});

describe("measuring a layout", () => {
  it("counts backward wires, crossings, wires behind atoms and overlaps", () => {
    const graph = {
      nodes: [
        atom("a", 0.6, 0.2),
        atom("b", 0.2, 0.2),
        atom("c", 0.2, 0.8),
        atom("d", 0.8, 0.2),
        atom("e", 0.8, 0.8),
        atom("f", 0.5, 0.5),
        atom("g", 0.5 + 10 / 1500, 0.5),
      ],
      edges: [wire("a", "b"), wire("b", "e"), wire("c", "d")],
    };
    expect(layoutQuality(graph, VIEW)).toEqual({
      backward: 1,
      crossings: 1,
      // b → e and c → d pass f and g, crossing where they stand
      hidden: 4,
      overlaps: 1,
    });
  });
});
