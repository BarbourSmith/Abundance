/**
 * Arranging atoms on the flow canvas so information flows left to right and
 * wires don't cross.
 *
 * Plain functions on a small graph, shared by the editor's Arrange Atoms
 * command and the AI agent bridge (which lays out the atoms it adds). Positions
 * come in and go out as fractions of the canvas width and height, as atoms
 * store them; the work is done in pixels of the canvas the graph is shown on.
 *
 * How the canvas draws a molecule shapes the rules:
 * - All of an atom's inputs meet at one point on its left side and its output
 *   leaves from its right side, so the order of an atom's inputs never causes
 *   a crossing. A wire only reads left to right when its target is to the
 *   right of its source.
 * - Each wire is one curve from end to end (src/prototypes/connector.js), not
 *   routed around atoms, so a wire that skips columns passes behind whatever
 *   sits in the columns between. The layout keeps a lane clear for it.
 * - Input atoms are pinned to the left edge and restack in creation order
 *   whenever the project loads, so they never move. The Output stays at the
 *   right edge; laying out a whole molecule only moves it up or down, level
 *   with the atom feeding it.
 * - The canvas can't scroll or zoom, and it is wide and short (the full window
 *   width, under half its height), so everything must fit on it and space is
 *   tighter vertically than horizontally.
 */

/** Horizontal length of a wire's bezier handles, as connector.js draws them. */
export const WIRE_HANDLE_PX = 100;

/**
 * @typedef {object} LayoutNode
 * @property {string|number} id
 * @property {number} x - fraction of the canvas width
 * @property {number} y - fraction of the canvas height
 * @property {"atom"|"input"|"output"} [role] - Input atoms never move; the
 *   Output only moves up or down, when the whole molecule is laid out
 * @property {number} [tipX] - where an Input's wires start, as a fraction of
 *   the canvas width; Input atoms are as wide as their names
 * @property {boolean} [free] - this atom may be placed; others stay where they
 *   are (layoutAtoms may still shift them right to make room)
 *
 * @typedef {{ from: string|number, to: string|number }} LayoutEdge
 *
 * @typedef {object} LayoutView
 * @property {number} width - canvas width in pixels
 * @property {number} height - canvas height in pixels
 * @property {number} radius - atom radius in pixels
 */

const ATOM = "atom";

/** Spacing rules in pixels for a canvas and atom size. */
function spacingFor({ width, height, radius: r }) {
  return {
    // Between columns: a wire whose ends are closer than its handles are
    // long curls back on itself, and an atom's name is drawn to the right of
    // its top
    colMin: 2 * r + WIRE_HANDLE_PX,
    colPref: Math.max(4.5 * r + WIRE_HANDLE_PX, 0.12 * width),
    // Between atoms stacked in one column
    rowMin: 2.2 * r,
    rowPref: 3.6 * r,
    // Atoms keep clear of the molecule path drawn along the top
    top: Math.max(2.4 * r, 0.12 * height),
    bottom: height - Math.max(1.6 * r, 0.06 * height),
    // When a column won't fit otherwise: names are drawn a radius above
    // their atom, and atoms keep inside the canvas
    topTight: r + 12,
    bottomTight: height - r - 4,
  };
}

function edgeKey(from, to) {
  return `${from.id}\u0000${to.id}`;
}

function mean(values) {
  return values.length
    ? values.reduce((sum, v) => sum + v, 0) / values.length
    : null;
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

/**
 * Turn the caller's graph into linked nodes in pixels.
 * @param {{ nodes: LayoutNode[], edges: LayoutEdge[] }} graph
 * @param {LayoutView} view
 */
function prepare(graph, view) {
  const nodes = graph.nodes.map((node, index) => {
    const role =
      node.role === "input" || node.role === "output" ? node.role : ATOM;
    const x = Number(node.x) || 0;
    const y = Number(node.y) || 0;
    return {
      id: String(node.id),
      role,
      free: role === ATOM && !!node.free,
      x0: x,
      y0: y,
      px: x * view.width,
      py: y * view.height,
      wireX:
        role === "input" ? node.tipX * view.width || 3.5 * view.radius : null,
      preds: [],
      succs: [],
      index,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = [];
  const seen = new Set();
  for (const edge of graph.edges) {
    const from = byId.get(String(edge.from));
    const to = byId.get(String(edge.to));
    if (!from || !to || from === to) continue;
    const key = edgeKey(from, to);
    if (seen.has(key)) continue;
    seen.add(key);
    from.succs.push(to);
    to.preds.push(from);
    edges.push({ from, to });
  }
  const sp = spacingFor(view);
  const r = view.radius;
  const output = nodes.find((n) => n.role === "output") || null;
  const inputs = nodes.filter((n) => n.role === "input");
  const inputX = inputs.length
    ? Math.max(...inputs.map((n) => n.px))
    : 1.65 * r;
  const rightX =
    output && output.px > 0.6 * view.width ? output.px : 0.98 * view.width;
  return {
    view,
    r,
    sp,
    nodes,
    edges,
    output,
    inputs,
    inputX,
    rightX,
    // The first column: clear of the Inputs' wire handles, or near the left
    // edge when there are no Inputs
    leftLimit: inputs.length
      ? Math.max(...inputs.map((n) => n.wireX)) + 1.5 * r + WIRE_HANDLE_PX
      : Math.max(2.5 * r, 0.05 * view.width),
    rightLimit: rightX - sp.colMin,
  };
}

/**
 * A depth-first walk from the Inputs (top to bottom), then from atoms nothing
 * feeds, then from the rest. Returns a topological order (with the edges that
 * close a cycle set aside as back edges) and the order atoms were found in,
 * which keeps each chain together.
 */
function walk(nodes) {
  const state = new Map();
  const post = [];
  const discovered = new Map();
  const back = new Set();
  const visit = (node) => {
    state.set(node, 1);
    discovered.set(node, discovered.size);
    for (const next of node.succs) {
      const s = state.get(next) || 0;
      if (s === 1) back.add(edgeKey(node, next));
      else if (s === 0) visit(next);
    }
    state.set(node, 2);
    post.push(node);
  };
  const starts = [...nodes].sort((a, b) => {
    const rank = (n) => (n.role === "input" ? 0 : n.preds.length ? 2 : 1);
    return rank(a) - rank(b) || a.py - b.py || a.index - b.index;
  });
  for (const node of starts) if (!state.get(node)) visit(node);
  return { order: post.reverse(), discovered, back };
}

// ---------------------------------------------------------------------------
// Wire geometry, for scoring placements and measuring a layout
// ---------------------------------------------------------------------------

/** Points along the wire from `from` to `to`, drawn as connector.js does. */
function wirePoints(from, to, r, steps = 20) {
  const x0 = from.wireX ?? from.px + r;
  const y0 = from.py;
  const x3 = to.px - r;
  const y3 = to.py;
  const x1 = x0 + WIRE_HANDLE_PX;
  const x2 = x3 - WIRE_HANDLE_PX;
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    points.push([
      u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
      u * u * u * y0 + 3 * u * u * t * y0 + 3 * u * t * t * y3 + t * t * t * y3,
    ]);
  }
  return points;
}

function bounds(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** Which side of the line p → q the point s is on (0 when on it). */
function side(p, q, s) {
  const v = (q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]);
  return Math.abs(v) < 1e-6 ? 0 : Math.sign(v);
}

/** Whether point s, on the line p → q, lies within the segment. */
function within(p, q, s) {
  return (
    Math.min(p[0], q[0]) - 1e-6 <= s[0] &&
    s[0] <= Math.max(p[0], q[0]) + 1e-6 &&
    Math.min(p[1], q[1]) - 1e-6 <= s[1] &&
    s[1] <= Math.max(p[1], q[1]) + 1e-6
  );
}

/**
 * Whether segments a–b and c–d meet. Touching counts: wires that cross
 * exactly at a sampled point (as mirror-image wires do) meet only there.
 */
function segmentsCross(a, b, c, d) {
  const s1 = side(a, b, c);
  const s2 = side(a, b, d);
  const s3 = side(c, d, a);
  const s4 = side(c, d, b);
  if (s1 * s2 < 0 && s3 * s4 < 0) return true;
  return (
    (s1 === 0 && within(a, b, c)) ||
    (s2 === 0 && within(a, b, d)) ||
    (s3 === 0 && within(c, d, a)) ||
    (s4 === 0 && within(c, d, b))
  );
}

/** Whether two wires (point lists with their bounds) cross. */
function wiresCross(w1, w2) {
  const a = w1.box;
  const b = w2.box;
  if (a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY)
    return false;
  const p = w1.points;
  const q = w2.points;
  for (let i = 1; i < p.length; i++) {
    for (let j = 1; j < q.length; j++) {
      if (segmentsCross(p[i - 1], p[i], q[j - 1], q[j])) return true;
    }
  }
  return false;
}

function makeWire(from, to, r) {
  const points = wirePoints(from, to, r);
  return { from, to, points, box: bounds(points) };
}

/** Whether a wire passes within `clearance` of a point. */
function wirePassesNear(wire, x, y, clearance) {
  const { box } = wire;
  if (
    x < box.minX - clearance ||
    x > box.maxX + clearance ||
    y < box.minY - clearance ||
    y > box.maxY + clearance
  )
    return false;
  const p = wire.points;
  for (let i = 1; i < p.length; i++) {
    if (distanceToSegment(x, y, p[i - 1], p[i]) < clearance) return true;
  }
  return false;
}

function distanceToSegment(x, y, [x1, y1], [x2, y2]) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length2 = dx * dx + dy * dy;
  const t = length2
    ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / length2))
    : 0;
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

function shareAnAtom(w1, w2) {
  return (
    w1.from === w2.from ||
    w1.to === w2.to ||
    w1.from === w2.to ||
    w1.to === w2.from
  );
}

/**
 * How readable a molecule's layout is: wires that run right to left, pairs of
 * wires that cross, wires drawn behind an atom they don't connect to, and
 * pairs of atoms drawn on top of each other (Input atoms, which the editor
 * stacks itself, aren't counted against each other).
 * @param {{ nodes: LayoutNode[], edges: LayoutEdge[] }} graph
 * @param {LayoutView} view
 * @returns {{ backward: number, crossings: number, hidden: number, overlaps: number }}
 */
export function layoutQuality(graph, view) {
  const ctx = prepare(graph, view);
  const { r } = ctx;
  let backward = 0;
  const wires = ctx.edges.map(({ from, to }) => {
    const startX = from.wireX ?? from.px + r;
    if (to.px - r < startX) backward++;
    return makeWire(from, to, r);
  });
  let crossings = 0;
  for (let i = 0; i < wires.length; i++) {
    for (let j = i + 1; j < wires.length; j++) {
      if (!shareAnAtom(wires[i], wires[j]) && wiresCross(wires[i], wires[j]))
        crossings++;
    }
  }
  let hidden = 0;
  for (const wire of wires) {
    for (const node of ctx.nodes) {
      if (node === wire.from || node === wire.to || node.role === "input")
        continue;
      if (wirePassesNear(wire, node.px, node.py, r)) hidden++;
    }
  }
  let overlaps = 0;
  for (let i = 0; i < ctx.nodes.length; i++) {
    for (let j = i + 1; j < ctx.nodes.length; j++) {
      const a = ctx.nodes[i];
      const b = ctx.nodes[j];
      if (a.role === "input" && b.role === "input") continue;
      if (Math.hypot(a.px - b.px, a.py - b.py) < 2 * r) overlaps++;
    }
  }
  return { backward, crossings, hidden, overlaps };
}

// ---------------------------------------------------------------------------
// Laying out a whole molecule: columns by data flow, rows ordered to avoid
// crossings (the layered method graph-drawing tools use)
// ---------------------------------------------------------------------------

/** Column for each atom: one right of everything feeding it. */
function assignColumns(ctx, connected, order, back) {
  const column = new Map();
  const forward = (from, to) => !back.has(edgeKey(from, to));
  for (const node of order) {
    if (node.role === "input") column.set(node, 0);
  }
  for (const node of order) {
    if (node.role !== ATOM || !connected.has(node)) continue;
    let c = 1;
    for (const pred of node.preds) {
      if (pred.role === ATOM && forward(pred, node) && column.has(pred)) {
        c = Math.max(c, column.get(pred) + 1);
      }
    }
    column.set(node, c);
  }
  // Atoms that only Inputs feed (or nothing) sit just left of the first atom
  // they feed, not at the far left with a long wire: the Inputs' wires are
  // long anyway
  for (const node of [...order].reverse()) {
    if (node.role !== ATOM || !connected.has(node)) continue;
    if (node.preds.some((p) => p.role !== "input" && forward(p, node))) {
      continue;
    }
    const next = node.succs
      .filter((s) => s.role === ATOM && forward(node, s) && column.has(s))
      .map((s) => column.get(s));
    if (next.length) {
      column.set(node, Math.max(column.get(node), Math.min(...next) - 1));
    }
  }
  let last = 0;
  for (const [node, c] of column)
    if (node.role === ATOM) last = Math.max(last, c);
  if (ctx.output) column.set(ctx.output, last + 1);
  return { column, last };
}

/**
 * Rows of each column, as lists of items: atoms, and "lanes" where a wire
 * passes through a column it skips.
 */
function buildLevels(ctx, column, back) {
  const levels = [];
  const itemOf = new Map();
  const add = (item, c) => {
    item.col = c;
    (levels[c] ||= []).push(item);
    return item;
  };
  for (const [node, c] of column) {
    itemOf.set(node, add({ node, up: [], down: [], y: node.py }, c));
  }
  for (const { from, to } of ctx.edges) {
    if (back.has(edgeKey(from, to))) continue;
    if (!column.has(from) || !column.has(to)) continue;
    const c0 = column.get(from);
    const c1 = column.get(to);
    if (c1 <= c0) continue;
    const source = itemOf.get(from);
    const target = itemOf.get(to);
    let prev = source;
    for (let c = c0 + 1; c < c1; c++) {
      const lane = add(
        { lane: true, from, source, target, up: [prev], down: [], y: 0 },
        c,
      );
      prev.down.push(lane);
      prev = lane;
    }
    prev.down.push(target);
    target.up.push(prev);
  }
  for (let c = 0; c < levels.length; c++) levels[c] ||= [];
  return levels;
}

function positions(level) {
  return new Map(level.map((item, i) => [item, i]));
}

/** Crossings between the wires joining two neighboring columns. */
function crossingsBetween(upper, lower) {
  const pos = positions(lower);
  const pairs = [];
  upper.forEach((item, i) => {
    for (const next of item.down) pairs.push([i, pos.get(next)]);
  });
  let count = 0;
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const [a0, a1] = pairs[i];
      const [b0, b1] = pairs[j];
      if ((a0 - b0) * (a1 - b1) < 0) count++;
    }
  }
  return count;
}

function totalCrossings(levels) {
  let total = 0;
  for (let c = 0; c + 1 < levels.length; c++) {
    total += crossingsBetween(levels[c], levels[c + 1]);
  }
  return total;
}

/** Sort a column by the average row of each item's neighbors. */
function sortByNeighbors(level, neighborsOf, neighborLevel) {
  const pos = positions(neighborLevel);
  const keyed = level.map((item, i) => {
    const ns = neighborsOf(item).filter((n) => pos.has(n));
    const center = ns.length
      ? ns.reduce((sum, n) => sum + pos.get(n), 0) / ns.length
      : null;
    return { item, center, i };
  });
  // Items with no neighbors on that side keep their place
  for (const k of keyed) if (k.center === null) k.center = k.i;
  keyed.sort((a, b) => a.center - b.center || a.i - b.i);
  return keyed.map((k) => k.item);
}

/** Swap neighbors in a column while that removes crossings. */
function transpose(levels, first, last, deadline) {
  let improved = true;
  let rounds = 0;
  while (improved && rounds++ < 20 && performance.now() < deadline) {
    improved = false;
    for (let c = first; c <= last; c++) {
      const level = levels[c];
      for (let i = 0; i + 1 < level.length; i++) {
        const before =
          (c > 0 ? crossingsBetween(levels[c - 1], level) : 0) +
          (c + 1 < levels.length ? crossingsBetween(level, levels[c + 1]) : 0);
        [level[i], level[i + 1]] = [level[i + 1], level[i]];
        const after =
          (c > 0 ? crossingsBetween(levels[c - 1], level) : 0) +
          (c + 1 < levels.length ? crossingsBetween(level, levels[c + 1]) : 0);
        if (after < before) improved = true;
        else [level[i], level[i + 1]] = [level[i + 1], level[i]];
      }
    }
  }
}

/**
 * Order the rows of each column to keep crossings down. Columns first to
 * lastFree can be reordered; the Inputs keep their order (top to bottom) and
 * the Output is alone in the last column.
 */
function orderLevels(levels, discovered, lastFree) {
  levels[0].sort((a, b) => a.node.py - b.node.py);
  const rank = (item) =>
    discovered.get(item.lane ? item.from : item.node) ?? Number.MAX_VALUE;
  for (let c = 1; c <= lastFree; c++) {
    levels[c].sort(
      (a, b) => rank(a) - rank(b) || (a.lane ? 1 : 0) - (b.lane ? 1 : 0),
    );
  }
  let best = levels.map((level) => [...level]);
  let bestCount = totalCrossings(levels);
  // Big molecules settle for the best order found in a moment, so the page
  // doesn't freeze
  const deadline = performance.now() + 150;
  for (
    let round = 0;
    round < 12 && bestCount > 0 && performance.now() < deadline;
    round++
  ) {
    if (round % 2 === 0) {
      for (let c = 1; c <= lastFree; c++) {
        levels[c] = sortByNeighbors(levels[c], (it) => it.up, levels[c - 1]);
      }
    } else {
      for (let c = lastFree; c >= 1; c--) {
        if (c + 1 < levels.length) {
          levels[c] = sortByNeighbors(
            levels[c],
            (it) => it.down,
            levels[c + 1],
          );
        }
      }
    }
    transpose(levels, 1, lastFree, deadline);
    const count = totalCrossings(levels);
    if (count < bestCount) {
      bestCount = count;
      best = levels.map((level) => [...level]);
    }
  }
  best.forEach((level, c) => (levels[c] = level));
}

/**
 * Preferred and smallest gaps between two items stacked in a column. A column
 * too full to fit staggers its atoms into `split` side-by-side columns, so
 * neighbors in the stack sit diagonally and can be closer.
 */
function gapBetween(a, b, sp, r, split = 1) {
  if (!a.lane && !b.lane) return [sp.rowPref / split, sp.rowMin / split];
  if (a.lane && b.lane) return [0.8 * r, 0.4 * r];
  return [Math.max(1.8 * r, 0.5 * sp.rowPref), 1.3 * r];
}

/** Horizontal distance between staggered atoms of a crowded column. */
const STAGGER = 2.4;

/** Height a column needs at its smallest gaps. */
function leastExtent(level, ctx, split = 1) {
  let extent = 0;
  for (let i = 1; i < level.length; i++) {
    extent += gapBetween(level[i - 1], level[i], ctx.sp, ctx.r, split)[1];
  }
  return extent;
}

/** How many staggered columns a column's atoms need to fit on the canvas. */
function splitFor(level, ctx) {
  const room = ctx.sp.bottomTight - ctx.sp.topTight;
  let split = 1;
  while (split < 4 && leastExtent(level, ctx, split) > room) split++;
  return split;
}

/**
 * Put a run of items, stacked in order, as near their wanted heights as their
 * gaps allow between lo and hi (weighted least squares, solved exactly by
 * pooling neighbors that collide).
 */
function placeRun(items, wanted, ctx, lo, hi, weight = () => 1, split = 1) {
  const n = items.length;
  if (!n) return;
  const { sp, r } = ctx;
  const prefs = [];
  const mins = [];
  for (let i = 1; i < n; i++) {
    const [pref, min] = gapBetween(items[i - 1], items[i], sp, r, split);
    prefs.push(pref);
    mins.push(min);
  }
  // A stack too tall for the usual margins may use the canvas nearly to its
  // edges
  const least = mins.reduce((s, g) => s + g, 0);
  if (least > hi - lo) {
    lo = Math.min(lo, sp.topTight);
    hi = Math.max(hi, sp.bottomTight);
  }
  const room = Math.max(0, hi - lo);
  const total = prefs.reduce((s, g) => s + g, 0);
  let gaps = prefs;
  if (total > room) {
    const share = least >= room ? 0 : (room - least) / (total - least);
    gaps = prefs.map((g, i) => mins[i] + (g - mins[i]) * share);
  }
  const offset = [0];
  for (let i = 1; i < n; i++) offset.push(offset[i - 1] + gaps[i - 1]);
  const blocks = [];
  for (let i = 0; i < n; i++) {
    const want = wanted(items[i]) ?? items[i].y;
    const w = weight(items[i]);
    blocks.push({ sum: w * (want - offset[i]), weight: w, count: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.weight <= b.sum / b.weight) break;
      a.sum += b.sum;
      a.weight += b.weight;
      a.count += b.count;
      blocks.pop();
    }
  }
  // Too little room: center the stack in what there is
  const extent = offset[n - 1];
  const low = extent > hi - lo ? (lo + hi - extent) / 2 : lo;
  const high = Math.max(low, hi - extent);
  let i = 0;
  for (const block of blocks) {
    const z = Math.min(high, Math.max(low, block.sum / block.weight));
    for (let k = 0; k < block.count; k++, i++) items[i].y = z + offset[i];
  }
}

function placeLevel(level, wanted, ctx, weight) {
  placeRun(level, wanted, ctx, ctx.sp.top, ctx.sp.bottom, weight, level.split);
}

/** Height of the wire from `x0, y0` to `x3, y3` where it passes `x`. */
function wireHeightAt(x0, y0, x3, y3, x) {
  const x1 = x0 + WIRE_HANDLE_PX;
  const x2 = x3 - WIRE_HANDLE_PX;
  const at = (t, a, b, c, d) => {
    const u = 1 - t;
    return (
      u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d
    );
  };
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid, x0, x1, x2, x3) < x) lo = mid;
    else hi = mid;
  }
  return at((lo + hi) / 2, y0, y0, y3, y3);
}

/**
 * Rows for every column: chains run straight where they can, ending level
 * with what they feed.
 */
function assignRows(levels, ctx, lastFree, columnX) {
  const middle = ctx.output ? ctx.output.py : (ctx.sp.top + ctx.sp.bottom) / 2;
  for (let c = 1; c <= lastFree; c++) {
    placeLevel(levels[c], () => middle, ctx);
  }
  const towards = (key) => (item) => mean(item[key].map((n) => n.y));
  const either = (first, second) => (item) =>
    towards(first)(item) ?? towards(second)(item);
  for (let round = 0; round < 8; round++) {
    for (let c = 1; c <= lastFree; c++) {
      placeLevel(levels[c], either("up", "down"), ctx);
    }
    for (let c = lastFree; c >= 1; c--) {
      placeLevel(levels[c], either("down", "up"), ctx);
    }
  }
  centerRows(levels, ctx, lastFree);
  // Wires are drawn as single curves, not along their lanes: fit each
  // column's atoms between the wires where they really pass
  const startX = (item) => item.node?.wireX ?? columnX(item.col) + ctx.r;
  const alongWire = either("down", "up");
  const followWires = () => {
    for (let c = 1; c <= lastFree; c++) {
      for (const lane of levels[c]) {
        if (!lane.lane) continue;
        lane.y = wireHeightAt(
          startX(lane.source),
          lane.source.y,
          columnX(lane.target.col) - ctx.r,
          lane.target.y,
          columnX(c),
        );
      }
    }
  };
  for (let round = 0; round < 4; round++) {
    followWires();
    for (let c = lastFree; c >= 1; c--) {
      placeBetweenWires(levels[c], alongWire, ctx);
    }
  }
  // Centered again, atoms stay put and only step off wires the move put
  // them on
  if (centerRows(levels, ctx, lastFree)) {
    followWires();
    for (let c = lastFree; c >= 1; c--) {
      placeBetweenWires(levels[c], (item) => item.y, ctx);
    }
  }
}

/**
 * Place a column's atoms in the room the wires passing through it leave,
 * keeping their order. Where atoms don't fit between two wires, the wire
 * between them is ignored: an atom drawn over a wire reads better than atoms
 * drawn over each other.
 */
function placeBetweenWires(level, wanted, ctx) {
  const { sp, r } = ctx;
  const clear = 1.6 * r;
  // Runs of atoms, each with the wires bounding it above and below
  const runs = [{ atoms: [], lo: -Infinity, hi: Infinity }];
  for (const item of level) {
    const run = runs[runs.length - 1];
    if (!item.lane) run.atoms.push(item);
    else {
      run.hi = item.y - clear;
      runs.push({ atoms: [], lo: item.y + clear, hi: Infinity });
    }
  }
  const fits = (run) =>
    !run.atoms.length ||
    Math.max(run.lo, sp.topTight) + leastExtent(run.atoms, ctx, level.split) <=
      Math.min(run.hi, sp.bottomTight);
  // Merge runs that don't fit with a neighbor until every run fits
  let merged = true;
  while (merged && runs.length > 1) {
    merged = false;
    for (let i = 0; i < runs.length; i++) {
      if (fits(runs[i])) continue;
      const j = i + 1 < runs.length ? i + 1 : i - 1;
      const [a, b] = j > i ? [runs[i], runs[j]] : [runs[j], runs[i]];
      runs.splice(Math.min(i, j), 2, {
        atoms: [...a.atoms, ...b.atoms],
        lo: a.lo,
        hi: b.hi,
      });
      merged = true;
      break;
    }
  }
  for (const run of runs) {
    if (!run.atoms.length) continue;
    let lo = Math.max(run.lo, sp.top);
    let hi = Math.min(run.hi, sp.bottom);
    if (hi - lo < leastExtent(run.atoms, ctx, level.split)) {
      lo = Math.max(run.lo, sp.topTight);
      hi = Math.min(run.hi, sp.bottomTight);
    }
    placeRun(run.atoms, wanted, ctx, lo, hi, undefined, level.split);
  }
}

/**
 * Move the rows up or down together so the drawing sits in the middle of the
 * canvas. Rows settle wherever the Inputs and Output pull them, which can
 * leave the top or bottom of the canvas empty.
 */
function centerRows(levels, ctx, lastFree) {
  const { sp } = ctx;
  const ys = [];
  for (let c = 1; c <= lastFree; c++) {
    for (const item of levels[c]) if (!item.lane) ys.push(item.y);
  }
  if (!ys.length) return false;
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const shift = Math.min(
    sp.bottom - hi,
    Math.max(sp.top - lo, (sp.top + sp.bottom) / 2 - (lo + hi) / 2),
  );
  if (Math.abs(shift) < 0.05 * (sp.bottom - sp.top)) return false;
  for (let c = 1; c <= lastFree; c++) {
    for (const item of levels[c]) item.y += shift;
  }
  return true;
}

/** How many atoms fit in one column at the preferred spacing. */
function perColumn(sp) {
  return Math.max(1, Math.floor((sp.bottom - sp.top) / sp.rowPref) + 1);
}

function layOutAll(ctx) {
  const { sp } = ctx;
  const atoms = ctx.nodes.filter((n) => n.role === ATOM);
  const unwired = atoms.filter((n) => !n.preds.length && !n.succs.length);
  const connected = new Set(
    atoms.filter((n) => n.preds.length || n.succs.length),
  );
  const { order, discovered, back } = walk(ctx.nodes);
  const { column, last } = assignColumns(ctx, connected, order, back);
  const levels = buildLevels(ctx, column, back);
  // The Output's column, when there is one, stays put
  const lastFree = ctx.output ? levels.length - 2 : levels.length - 1;
  // Atoms without wires get columns of their own beside the Inputs; the rest
  // spread evenly from there to the Output. The first column starts at the
  // left margin, or clear of the Inputs' wires when there are Inputs.
  const unwiredColumns = Math.ceil(unwired.length / perColumn(sp));
  const slots = unwiredColumns + (connected.size ? last : 0);
  const firstX = ctx.leftLimit;
  const step = (ctx.rightX - firstX) / Math.max(1, slots);
  const slotX = (slot) => firstX + slot * step;
  unwired.forEach((node, i) => {
    node.px = slotX(Math.floor(i / perColumn(sp)));
    node.py = sp.top + (i % perColumn(sp)) * sp.rowPref;
  });
  if (!connected.size) return;
  orderLevels(levels, discovered, lastFree);
  const columnX = (c) =>
    c === 0
      ? ctx.inputX
      : c > lastFree
        ? ctx.output.px
        : slotX(unwiredColumns + c - 1);
  for (let c = 1; c <= lastFree; c++)
    levels[c].split = splitFor(levels[c], ctx);
  assignRows(levels, ctx, lastFree, columnX);
  for (let c = 1; c <= lastFree; c++) {
    const split = levels[c].split;
    let k = 0;
    for (const item of levels[c]) {
      if (item.lane) continue;
      // Staggered columns alternate their atoms side to side
      const offset =
        split > 1 ? ((k++ % split) - (split - 1) / 2) * STAGGER * ctx.r : 0;
      if (item.node.role !== ATOM) continue;
      item.node.px = columnX(c) + offset;
      item.node.py = item.y;
    }
  }
  // The Output stays at the right edge, level with the atom feeding it
  const feeder = ctx.output?.preds.length === 1 ? ctx.output.preds[0] : null;
  if (feeder?.role === ATOM) ctx.output.py = feeder.py;
}

// ---------------------------------------------------------------------------
// Placing some atoms among others that stay: each new atom goes right of what
// feeds it and left of what it feeds, at a free spot where its wires cross
// the fewest others, moving atoms to its right over when there's no room
// ---------------------------------------------------------------------------

/**
 * Move every movable atom at or right of `atX` (pixels) right by `amount`.
 * Where they would pass the right edge they are squeezed together instead, but
 * only as far as keeps atoms in the same row from crowding each other.
 */
function makeRoom(ctx, atX, amount, placed) {
  const { sp } = ctx;
  const moving = ctx.nodes.filter(
    (n) => n.role === ATOM && placed.has(n) && n.px >= atX - 1,
  );
  if (!moving.length || amount <= 0) return;
  const start = Math.min(...moving.map((n) => n.px));
  const end = Math.max(...moving.map((n) => n.px));
  if (end + amount <= ctx.rightLimit || end <= start) {
    const shift = Math.min(amount, Math.max(0, ctx.rightLimit - end));
    for (const node of moving) node.px += shift;
    return;
  }
  // Squeeze [start, end] into [start + shift, rightLimit]: the least scale
  // that keeps every close pair of atoms apart limits the shift
  let least = 0.5;
  for (let i = 0; i < moving.length; i++) {
    for (let j = i + 1; j < moving.length; j++) {
      const a = moving[i];
      const b = moving[j];
      const dx = Math.abs(a.px - b.px);
      if (Math.abs(a.py - b.py) < sp.rowMin && dx > 0) {
        least = Math.max(least, (0.9 * sp.colMin) / dx);
      }
    }
  }
  if (least >= 1) {
    const shift = Math.max(0, ctx.rightLimit - end);
    for (const node of moving) node.px += shift;
    return;
  }
  const shift = Math.max(
    0,
    Math.min(amount, ctx.rightLimit - start - least * (end - start)),
  );
  const scale = (ctx.rightLimit - start - shift) / (end - start);
  for (const node of moving) {
    node.px = start + shift + (node.px - start) * Math.min(1, scale);
  }
}

/** Whether an atom at (x, y) would crowd one already placed. */
function crowds(ctx, x, y, placed, self) {
  const { sp } = ctx;
  for (const other of placed) {
    if (other === self) continue;
    if (
      Math.abs(other.px - x) < 0.9 * sp.colMin &&
      Math.abs(other.py - y) < sp.rowMin
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The placed atoms downstream of this one, each with how many wires lead to
 * it through atoms still to be placed.
 */
function placedDownstream(node, placed, seen = new Set(), hops = 1, out = []) {
  for (const next of node.succs) {
    if (seen.has(next)) continue;
    if (placed.has(next)) out.push({ anchor: next, hops });
    else {
      seen.add(next);
      placedDownstream(next, placed, seen, hops + 1, out);
      seen.delete(next);
    }
  }
  return out;
}

/**
 * The tightest limit on the right of an atom whose wires start at `fromX`:
 * the placed atom downstream that leaves the least room per wire.
 */
function roomToTheRight(node, placed, fromX) {
  let best = null;
  for (const bound of placedDownstream(node, placed)) {
    // Wires from fromX to the atom, then on to the anchor
    const gaps = bound.hops + 1;
    const share = (bound.anchor.px - fromX) / gaps;
    if (!best || share < best.share) best = { ...bound, gaps, share };
  }
  return best;
}

/** Longest chain of atoms still to be placed upstream of this one. */
function stepsToTheLeft(node, placed, seen = new Set()) {
  let most = 0;
  for (const prev of node.preds) {
    if (placed.has(prev) || seen.has(prev)) continue;
    seen.add(prev);
    most = Math.max(most, 1 + stepsToTheLeft(prev, placed, seen));
    seen.delete(prev);
  }
  return most;
}

/** Keep an atom's center on the canvas, clear of its edges. */
function onCanvas(ctx, x) {
  return Math.min(ctx.view.width - 2 * ctx.r, Math.max(ctx.leftLimit, x));
}

/**
 * Column for an atom being placed: right of what feeds it, sharing the room
 * up to what it feeds with any atoms still to come between.
 */
function chooseX(ctx, node, placed, allowShift) {
  const { sp } = ctx;
  const before = node.preds.filter((p) => placed.has(p));
  if (before.length) {
    const leftOf = Math.max(...before.map((p) => p.px));
    const bound = roomToTheRight(node, placed, leftOf);
    if (!bound) {
      // Nothing placed downstream: a column right of what feeds it
      const x = leftOf + sp.colPref;
      return onCanvas(
        ctx,
        x <= ctx.rightLimit ? x : Math.max(ctx.rightLimit, leftOf + sp.colMin),
      );
    }
    if (bound.share < sp.colMin && allowShift && bound.anchor.role === ATOM) {
      makeRoom(
        ctx,
        bound.anchor.px,
        (sp.colMin - bound.share) * bound.gaps,
        placed,
      );
    }
    const share = (bound.anchor.px - leftOf) / bound.gaps;
    return onCanvas(ctx, leftOf + Math.min(sp.colPref, share));
  }
  // Only what it feeds is placed: go left of that, leaving room for any
  // chain still to come in front of it
  const after = node.succs.filter((s) => placed.has(s));
  const rightOf = Math.min(...after.map((s) => s.px));
  const needed = ctx.leftLimit + stepsToTheLeft(node, placed) * sp.colMin;
  let x = rightOf - sp.colPref;
  if (x < needed) {
    x = Math.max(rightOf - sp.colMin, needed);
    const anchor = after.find((s) => s.px === rightOf);
    if (x > rightOf - sp.colMin && allowShift && anchor?.role === ATOM) {
      makeRoom(ctx, rightOf, x - (rightOf - sp.colMin), placed);
    }
  }
  return onCanvas(ctx, x);
}

/** The atom's wires to its placed neighbors, if it stood at (x, y). */
function wiresAt(node, x, y, placed, r) {
  const saved = [node.px, node.py];
  node.px = x;
  node.py = y;
  const wires = [];
  for (const p of node.preds)
    if (placed.has(p)) wires.push(makeWire(p, node, r));
  for (const s of node.succs)
    if (placed.has(s)) wires.push(makeWire(node, s, r));
  [node.px, node.py] = saved;
  return wires;
}

/** Score of a spot: crossings, then wires behind atoms, then distance. */
function scoreSpot(ctx, node, x, y, placed, existing, wantX, wantY) {
  const { r, sp } = ctx;
  const mine = wiresAt(node, x, y, placed, r);
  let crossings = 0;
  let hidden = 0;
  for (const wire of existing) {
    if (wirePassesNear(wire, x, y, 1.2 * r)) hidden++;
    for (const own of mine) {
      if (!shareAnAtom(own, wire) && wiresCross(own, wire)) crossings++;
    }
  }
  for (const own of mine) {
    for (const other of placed) {
      if (other === own.from || other === own.to || other.role === "input")
        continue;
      if (wirePassesNear(own, other.px, other.py, 1.2 * r)) hidden++;
    }
  }
  return (
    10 * crossings +
    6 * hidden +
    Math.abs(y - wantY) / sp.rowMin +
    Math.abs(x - wantX) / sp.colMin
  );
}

function findSpot(ctx, node, wantX, wantY, placed, existing) {
  const { sp } = ctx;
  const step = sp.rowMin / 2;
  const xs = [wantX];
  for (let k = 1; k <= 4; k++) {
    xs.push(wantX + (k * sp.colMin) / 2, wantX - (k * sp.colMin) / 2);
  }
  const startY = Math.min(sp.bottom, Math.max(sp.top, wantY));
  const ys = [];
  for (let y = startY; y <= sp.bottom; y += step) ys.push(y);
  for (let y = startY - step; y >= sp.top; y -= step) ys.push(y);
  let best = null;
  for (const x of xs) {
    if (x !== wantX && (x < ctx.leftLimit - 1 || x > ctx.rightLimit + 1)) {
      continue;
    }
    for (const y of ys) {
      if (crowds(ctx, x, y, placed, node)) continue;
      const score = scoreSpot(ctx, node, x, y, placed, existing, wantX, wantY);
      if (!best || score < best.score) best = { x, y, score };
    }
    // A free spot in the wanted column beats a better one further away
    if (best && x === wantX) break;
  }
  return best || { x: wantX, y: startY };
}

function placeSome(ctx, allowShift) {
  const { sp } = ctx;
  const placed = new Set(ctx.nodes.filter((n) => !n.free));
  const pending = ctx.nodes.filter((n) => n.free);
  const { discovered } = walk(ctx.nodes);
  pending.sort((a, b) => discovered.get(a) - discovered.get(b));
  const existingWires = () =>
    ctx.edges
      .filter(({ from, to }) => placed.has(from) && placed.has(to))
      .map(({ from, to }) => makeWire(from, to, ctx.r));

  while (pending.length) {
    // Next: the first atom touching one already placed, so chains grow from
    // what stays
    let i = pending.findIndex((n) =>
      [...n.preds, ...n.succs].some((m) => placed.has(m)),
    );
    let node;
    if (i >= 0) {
      node = pending.splice(i, 1)[0];
      const x = chooseX(ctx, node, placed, allowShift);
      const near = [...node.preds, ...node.succs].filter((m) => placed.has(m));
      const wantY = mean(near.map((m) => m.py));
      const spot = findSpot(ctx, node, x, wantY, placed, existingWires());
      node.px = spot.x;
      node.py = spot.y;
    } else {
      // Nothing it's wired to is placed yet: start it in the first free spot
      // from the left, below what's there
      node = pending.shift();
      const lowest = Math.max(
        sp.top - sp.rowPref,
        ...[...placed].filter((n) => n.role === ATOM).map((n) => n.py),
      );
      const spot = findSpot(
        ctx,
        node,
        ctx.leftLimit + sp.colPref / 2,
        Math.min(sp.bottom, lowest + sp.rowPref),
        placed,
        existingWires(),
      );
      node.px = spot.x;
      node.py = spot.y;
    }
    placed.add(node);
  }
}

/**
 * Lay out a molecule's atoms. When every atom (other than its Inputs and
 * Output) is free, the whole molecule is laid out in columns by data flow;
 * otherwise only the free atoms are placed, among the others, which keep their
 * places unless they have to move right to make room.
 *
 * @param {{ nodes: LayoutNode[], edges: LayoutEdge[] }} graph
 * @param {LayoutView} view
 * @param {{ makeRoom?: boolean }} [options] makeRoom false keeps the others
 *   exactly where they are
 * @returns {Map<string, { x: number, y: number }>} new positions (fractions)
 *   of the atoms that moved
 */
export function layoutAtoms(graph, view, { makeRoom: allowShift = true } = {}) {
  const ctx = prepare(graph, view);
  const atoms = ctx.nodes.filter((n) => n.role === ATOM);
  const free = atoms.filter((n) => n.free);
  const moved = new Map();
  if (!free.length) return moved;
  if (free.length === atoms.length) layOutAll(ctx);
  else placeSome(ctx, allowShift);
  for (const node of ctx.output ? [...atoms, ctx.output] : atoms) {
    const x = round4(node.px / view.width);
    const y = round4(node.py / view.height);
    if (Math.abs(x - node.x0) > 1e-4 || Math.abs(y - node.y0) > 1e-4) {
      moved.set(node.id, { x, y });
    }
  }
  return moved;
}
