// The viewport draws the parts of a model that look alike from one merged
// geometry instead of one object per part (src/js/mergedDisplayGeometry.js),
// because a draw call per part set the frame rate on large assemblies. The
// merged geometry has to hold exactly what the separate ones did, and still
// let a ray find what it hits.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/merged-display-geometry.test.js

import { describe, expect, it, vi } from "vitest";
import {
  Box3,
  BufferGeometry,
  Color,
  LineSegments,
  Mesh,
  OrthographicCamera,
  Raycaster,
  Scene,
  Vector3,
} from "three";
import {
  syncFaces,
  syncLines,
  syncLinesFromFaces,
} from "../src/js/displayMeshGeometry.js";
import {
  GLASS_COLOR,
  KEEP_OUT_COLOR,
  disposeMerged,
  mergeDisplayMeshes,
  mergeEdges,
  mergeFaces,
  mergeKind,
  partBoxes,
  raycastParts,
} from "../src/js/mergedDisplayGeometry.js";
import { visibleBoundsInView } from "../src/hooks/useScreenshotCapture.js";

/** A display mesh entry: a cube of the given size with a corner at `at`. */
function cube(
  at,
  { size = 1, color = "#aad7f2", typed = true, ...extra } = {},
) {
  const [x, y, z] = at;
  const corners = [];
  for (const dz of [0, size]) {
    for (const dy of [0, size]) {
      for (const dx of [0, size]) corners.push(x + dx, y + dy, z + dz);
    }
  }
  // Two triangles a side; the corners are numbered x + 2y + 4z
  const triangles = [
    [0, 2, 1],
    [1, 2, 3],
    [4, 5, 6],
    [5, 7, 6],
    [0, 1, 4],
    [1, 5, 4],
    [2, 6, 3],
    [3, 6, 7],
    [0, 4, 2],
    [2, 4, 6],
    [1, 3, 5],
    [3, 7, 5],
  ].flat();
  const normals = corners.map((_, i) => ((i % 3) + 1) / 4);
  const edges = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ].flatMap(([a, b]) => [
    ...corners.slice(a * 3, a * 3 + 3),
    ...corners.slice(b * 3, b * 3 + 3),
  ]);
  return {
    color,
    cameraZoom: 1,
    faces: {
      vertices: typed ? new Float32Array(corners) : corners,
      normals: typed ? new Float32Array(normals) : normals,
      triangles: typed ? new Uint32Array(triangles) : triangles,
      faceGroups: [{ start: 0, count: triangles.length, faceId: 0 }],
    },
    edges: {
      lines: typed ? new Float32Array(edges) : edges,
      edgeGroups: [{ start: 0, count: edges.length / 3, edgeId: 0 }],
    },
    ...extra,
  };
}

/** Every triangle of a geometry as its three corner points and normals. */
function trianglesOf(geometry) {
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const index = geometry.index;
  const out = [];
  for (let i = 0; i < index.count; i++) {
    const v = index.getX(i);
    out.push(
      position.getX(v),
      position.getY(v),
      position.getZ(v),
      normal.getX(v),
      normal.getY(v),
      normal.getZ(v),
    );
  }
  return out;
}

/** What the viewport builds for one part by itself. */
function separate(entry) {
  const body = new BufferGeometry();
  const lines = new BufferGeometry();
  if (entry.faces) syncFaces(body, entry.faces);
  if (entry.edges) syncLines(lines, entry.edges);
  else if (entry.faces) syncLinesFromFaces(lines, body);
  return { body, lines };
}

describe("mergeKind", () => {
  it("merges solids and wires, and leaves the rest to be drawn alone", () => {
    expect(mergeKind(cube([0, 0, 0]))).toBe("body");
    const wire = { color: "#aad7f2", edges: { lines: [0, 0, 0, 1, 0, 0] } };
    expect(mergeKind(wire)).toBe("wire");
    expect(mergeKind({ point: [0, 0, 0], color: "#aad7f2" })).toBe("own");
    expect(mergeKind(cube([0, 0, 0], { color: GLASS_COLOR }))).toBe("own");
    expect(mergeKind(cube([0, 0, 0], { color: KEEP_OUT_COLOR }))).toBe("own");
    expect(mergeKind(cube([0, 0, 0], { vertexColors: [1, 0, 0] }))).toBe("own");
    expect(mergeKind({ color: "#aad7f2" })).toBe("own");
  });
});

describe("mergeFaces", () => {
  it("adds colours only when asked", () => {
    const plain = mergeFaces([cube([0, 0, 0])]);
    expect(plain.attributes.color).toBeUndefined();
    const colored = mergeFaces(
      [
        cube([0, 0, 0], { color: "#ff0000" }),
        cube([2, 0, 0], { color: "#00ff00" }),
      ],
      { colors: true },
    );
    const c = colored.attributes.color;
    expect([c.getX(0), c.getY(0), c.getZ(0)]).toEqual([1, 0, 0]);
    expect([c.getX(8), c.getY(8), c.getZ(8)]).toEqual([0, 1, 0]);
  });

  it("holds the triangles of every part, as each part alone has them", () => {
    const entries = [
      cube([0, 0, 0]),
      cube([5, 0, 0], { size: 2, typed: false }),
      cube([0, 9, 3], { size: 0.5 }),
    ];
    const merged = mergeFaces(entries);
    const apart = entries.flatMap((e) => trianglesOf(separate(e).body));
    expect(trianglesOf(merged)).toEqual(apart);
    expect(merged.index.count).toBe(36 * 3);
    expect(merged.attributes.position.count).toBe(8 * 3);
  });

  it("records where each part is and the box around it", () => {
    const merged = mergeFaces([cube([0, 0, 0]), cube([5, 0, 0], { size: 2 })]);
    const { parts } = merged.userData;
    expect(parts.map((p) => [p.start, p.count])).toEqual([
      [0, 36],
      [36, 36],
    ]);
    expect(parts[1].box.min.toArray()).toEqual([5, 0, 0]);
    expect(parts[1].box.max.toArray()).toEqual([7, 2, 2]);
    expect(merged.boundingBox.min.toArray()).toEqual([0, 0, 0]);
    expect(merged.boundingBox.max.toArray()).toEqual([7, 2, 2]);
  });

  it("works out normals for a part that came without them", () => {
    const bare = cube([3, 0, 0]);
    bare.faces.normals = new Float32Array(0);
    const merged = mergeFaces([cube([0, 0, 0]), bare]);
    const apart = [cube([0, 0, 0]), bare].flatMap((e) =>
      trianglesOf(separate(e).body),
    );
    expect(trianglesOf(merged)).toEqual(apart);
    // Real normals, not the zeros the buffer starts with
    const normal = merged.attributes.normal;
    expect(
      Math.hypot(normal.getX(8), normal.getY(8), normal.getZ(8)),
    ).toBeCloseTo(1);
  });

  it("gives an empty geometry for no parts", () => {
    const merged = mergeFaces([]);
    expect(merged.index.count).toBe(0);
    expect(merged.userData.parts).toEqual([]);
  });
});

describe("mergeEdges", () => {
  it("holds the edge segments of every part", () => {
    const entries = [cube([0, 0, 0]), cube([5, 0, 0], { typed: false })];
    const merged = mergeEdges(entries);
    const apart = entries.flatMap((e) =>
      Array.from(separate(e).lines.attributes.position.array),
    );
    expect(Array.from(merged.attributes.position.array)).toEqual(apart);
    expect(merged.userData.parts.map((p) => [p.start, p.count])).toEqual([
      [0, 24],
      [24, 24],
    ]);
  });

  it("finds the edges of a part that has only faces", () => {
    const entry = cube([2, 0, 0]);
    delete entry.edges;
    const merged = mergeEdges([cube([0, 0, 0]), entry]);
    const apart = Array.from(separate(entry).lines.attributes.position.array);
    expect(apart.length).toBe(12 * 2 * 3); // a cube's twelve edges
    expect(Array.from(merged.attributes.position.array).slice(72)).toEqual(
      apart,
    );
  });
});

describe("mergeDisplayMeshes", () => {
  const wire = {
    color: "#aad7f2",
    edges: { lines: new Float32Array([0, 0, 9, 1, 0, 9]) },
  };
  const entries = [
    cube([0, 0, 0], { color: "#aad7f2" }),
    cube([2, 0, 0], { color: GLASS_COLOR }),
    cube([4, 0, 0], { color: "#fc1010" }),
    { point: [1, 2, 3], color: "#aad7f2" },
    cube([6, 0, 0], { color: "#aad7f2" }),
    wire,
    cube([8, 0, 0], { color: KEEP_OUT_COLOR }),
    cube([10, 0, 0], { vertexColors: new Array(24).fill(0.5) }),
  ];

  it("makes one mesh for every colour and one set of lines", () => {
    const merged = mergeDisplayMeshes(entries);
    expect(merged.bodies).toHaveLength(1);
    const { geometry } = merged.bodies[0];
    expect(geometry.userData.parts).toHaveLength(3);
    // Each cube's eight corners carry its colour, in the order they came
    const colors = geometry.attributes.color;
    expect(colors.count).toBe(24);
    const at = (i) =>
      new Color(colors.getX(i), colors.getY(i), colors.getZ(i)).getHexString();
    expect([0, 7, 8, 15, 16, 23].map(at)).toEqual([
      "aad7f2",
      "aad7f2",
      "fc1010",
      "fc1010",
      "aad7f2",
      "aad7f2",
    ]);
    // Three cubes' edges and the wire, in the order they came
    const lineParts = merged.lines.userData.parts;
    expect(lineParts.map((p) => p.count)).toEqual([24, 24, 24, 2]);
    expect(lineParts[3].box.min.toArray()).toEqual([0, 0, 9]);
    disposeMerged(merged);
  });

  it("makes a mesh for each material", () => {
    const merged = mergeDisplayMeshes([
      cube([0, 0, 0], { color: "#aad7f2" }),
      cube([2, 0, 0], { color: "#888888", material: "metal" }),
      cube([4, 0, 0], { color: "#fc1010" }),
      cube([6, 0, 0], { color: "#ffffff", material: "glass" }),
      cube([8, 0, 0], { color: "#123456", material: "keepout" }),
    ]);
    expect(merged.bodies.map((b) => b.material)).toEqual(["default", "metal"]);
    expect(merged.bodies.map((b) => b.geometry.userData.parts.length)).toEqual([
      2, 1,
    ]);
    // Glass and keep outs by their material, whatever their colour
    expect(merged.own).toEqual([3, 4]);
    disposeMerged(merged);
  });

  it("leaves points, glass, keep outs and heat maps to be drawn alone", () => {
    const merged = mergeDisplayMeshes(entries);
    expect(merged.own).toEqual([1, 3, 6, 7]);
    disposeMerged(merged);
  });

  it("has no lines when nothing is merged", () => {
    const merged = mergeDisplayMeshes([entries[1], entries[3]]);
    expect(merged.bodies).toEqual([]);
    expect(merged.lines).toBeNull();
    expect(merged.own).toEqual([0, 1]);
    disposeMerged(merged); // nothing to free; must not throw
    disposeMerged(null);
  });
});

describe("raycastParts", () => {
  const entries = [
    cube([0, 0, 0]),
    cube([5, 0, 0]),
    cube([10, 0, 0]),
    cube([5, 0, 20]),
  ];
  const down = (x, y) => {
    const raycaster = new Raycaster(
      new Vector3(x, y, 100),
      new Vector3(0, 0, -1),
    );
    raycaster.params.Line.threshold = 0.1;
    return raycaster;
  };
  const summary = (hits) =>
    hits
      .map((h) => [h.distance, ...h.point.toArray()].map((n) => +n.toFixed(6)))
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  it("hits what a ray hits on the parts drawn separately", () => {
    const merged = new Mesh(mergeFaces(entries));
    merged.raycast = raycastParts;
    const apart = entries.map((e) => new Mesh(separate(e).body));
    for (const [x, y] of [
      [5.25, 0.25],
      [0.5, 0.75],
      [20, 20],
      [10.9, 0.1],
    ]) {
      const expected = down(x, y).intersectObjects(apart, false);
      const got = down(x, y).intersectObject(merged, false);
      expect(summary(got)).toEqual(summary(expected));
      got.forEach((hit) => expect(hit.object).toBe(merged));
    }
    // Both cubes at x = 5, each from the side it faces the ray with
    expect(down(5.25, 0.25).intersectObject(merged, false)).toHaveLength(2);
  });

  it("hits the edges a ray passes close to", () => {
    const merged = new LineSegments(mergeEdges(entries));
    merged.raycast = raycastParts;
    const apart = entries.map((e) => new LineSegments(separate(e).lines));
    for (const [x, y] of [
      [5.5, 0.05],
      [0.5, 0.5],
      [10.02, 0.5],
      [5.5, -0.08],
    ]) {
      const expected = down(x, y).intersectObjects(apart, false);
      const got = down(x, y).intersectObject(merged, false);
      expect(summary(got)).toEqual(summary(expected));
    }
    expect(
      down(5.5, 0.05).intersectObject(merged, false).length,
    ).toBeGreaterThan(0);
    expect(down(0.5, 0.5).intersectObject(merged, false)).toHaveLength(0);
  });

  it("tests only the parts the ray passes, and puts the draw range back", () => {
    const geometry = mergeFaces(entries);
    const merged = new Mesh(geometry);
    merged.raycast = raycastParts;
    const setDrawRange = vi.spyOn(geometry, "setDrawRange");
    down(5.25, 0.25).intersectObject(merged, false);
    // The two cubes at x = 5, then the range as it was
    expect(setDrawRange.mock.calls).toEqual([
      [36, 36],
      [108, 36],
      [0, Infinity],
    ]);
    expect(geometry.drawRange).toEqual({ start: 0, count: Infinity });
  });

  it("falls back to three.js for a geometry that isn't merged", () => {
    const mesh = new Mesh(separate(entries[1]).body);
    mesh.raycast = raycastParts;
    expect(down(5.25, 0.25).intersectObject(mesh, false)).toHaveLength(1);
  });
});

describe("partBoxes", () => {
  it("gives a merged geometry's parts, or the one box of any other", () => {
    const entries = [cube([0, 0, 0]), cube([5, 0, 0])];
    const boxes = partBoxes(mergeFaces(entries));
    expect(boxes.map((b) => b.min.x)).toEqual([0, 5]);
    const single = separate(entries[1]).body;
    single.boundingBox = null;
    const [box] = partBoxes(single);
    expect(box).toBeInstanceOf(Box3);
    expect(box.min.toArray()).toEqual([5, 0, 0]);
  });
});

describe("framing a thumbnail", () => {
  // Two small cubes at opposite corners, seen at an angle
  const entries = [cube([0, 0, 0]), cube([10, 10, 10])];
  const camera = new OrthographicCamera(-1, 1, 1, -1, -1000, 1000);
  camera.up.set(0, 0, 1);
  camera.position.set(30, -40, 25);
  camera.lookAt(5, 5, 5);
  const sceneOf = (...geometries) => {
    const scene = new Scene();
    geometries.forEach((geometry) => scene.add(new Mesh(geometry)));
    return scene;
  };
  const frame = (scene) => {
    const { min, max } = visibleBoundsInView(scene, camera);
    return [min.x, min.y, max.x, max.y].map((n) => +n.toFixed(6));
  };

  it("frames merged parts as closely as it framed them apart", () => {
    const apart = sceneOf(...entries.map((e) => separate(e).body));
    const together = sceneOf(mergeFaces(entries));
    expect(frame(together)).toEqual(frame(apart));
  });

  it("would be looser going by the one box around them all", () => {
    const whole = mergeFaces(entries);
    delete whole.userData.parts;
    const [left, bottom, right, top] = frame(sceneOf(mergeFaces(entries)));
    const [l, b, r, t] = frame(sceneOf(whole));
    expect((r - l) * (t - b)).toBeGreaterThan((right - left) * (top - bottom));
  });
});
