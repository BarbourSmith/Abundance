// OpenCascade's mesher builds a working model of the whole shape it is given
// before it makes a triangle. A solid with 2,600 faces took 0.9 GB that way,
// and WebAssembly memory never shrinks. meshFaces gives a shape with many
// faces to the mesher a run of faces at a time. What it returns has to be
// exactly what one call would have: where the runs can't be shown to agree,
// it meshes the shape in one go.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/bounded-mesh.test.js

import { beforeAll, describe, expect, it } from "vitest";
import * as replicad from "replicad";
import * as util from "../src/worker/util.ts";
import {
  chooseRuns,
  meshFaces,
  runsOfFaces,
  tyingEdges,
} from "../src/worker/boundedMesh.ts";

const OPTIONS = { tolerance: 0.1, angularTolerance: 0.5 };

/**
 * Counts the calls to the mesher while `work` runs, and those given the
 * whole of `shape` rather than a run of its faces.
 */
function countingMesherCalls(work, shape) {
  const extractor = replicad.getOC().ReplicadMeshExtractor;
  const real = extractor.extract;
  let calls = 0;
  let wholeCalls = 0;
  const counted = function (...args) {
    calls++;
    if (shape && args[0].IsSame(shape.wrapped)) wholeCalls++;
    return real.apply(this, args);
  };
  // embind keeps a method's overloads on the function itself
  for (const key of Object.getOwnPropertyNames(real)) {
    if (!(key in counted)) counted[key] = real[key];
  }
  extractor.extract = counted;
  try {
    return {
      result: work(),
      calls: () => calls,
      wholeCalls: () => wholeCalls,
    };
  } finally {
    extractor.extract = real;
  }
}

/** A plate with a grid of round holes: flat faces meeting curved ones. */
function plateWithHoles(columns, rows) {
  const holes = [];
  for (let i = 0; i < columns; i++) {
    for (let j = 0; j < rows; j++) {
      holes.push(
        replicad.makeCylinder(4, 20, [10 + i * 20, 10 + j * 20, -5], [0, 0, 1]),
      );
    }
  }
  return replicad
    .makeBaseBox(columns * 20, rows * 20, 6)
    .translate(columns * 10, rows * 10, 0)
    .cut(replicad.makeCompound(holes));
}

/** A tube with holes through its wall: curved faces meeting along curves. */
function tubeWithHoles(count) {
  let tube = replicad
    .makeCylinder(30, 200, [0, 0, 0], [0, 0, 1])
    .cut(replicad.makeCylinder(27, 200, [0, 0, 0], [0, 0, 1]));
  const holes = [];
  for (let i = 0; i < count; i++) {
    const angle = (i * 2 * Math.PI) / 9;
    holes.push(
      replicad.makeCylinder(
        3,
        80,
        [-40 * Math.cos(angle), -40 * Math.sin(angle), 10 + i * 8],
        [Math.cos(angle), Math.sin(angle), 0],
      ),
    );
  }
  tube = tube.cut(replicad.makeCompound(holes));
  return tube;
}

const SHAPES = {
  box: () => replicad.makeBaseBox(40, 30, 20),
  "filleted box": () => replicad.makeBaseBox(40, 30, 20).fillet(4),
  "sphere on a post": () =>
    replicad
      .makeSphere(20)
      .fuse(replicad.makeCylinder(8, 60, [0, 0, -30], [0, 0, 1])),
  "crossed tubes": () =>
    replicad
      .makeCylinder(10, 60, [0, 0, -30], [0, 0, 1])
      .fuse(replicad.makeCylinder(7, 60, [-30, 0, 0], [1, 0, 0])),
  // Meshed apart, the ball's face and the flat faces cut into it get
  // different points along the edges they share
  "ball with a corner cut out": () =>
    replicad
      .makeSphere(25)
      .cut(replicad.makeBaseBox(30, 30, 30).translate(10, 10, 0)),
  "drilled ellipsoid": () =>
    replicad
      .makeEllipsoid(30, 20, 10)
      .cut(replicad.makeCylinder(4, 80, [5, 3, -40], [0, 0, 1]))
      .cut(replicad.makeCylinder(3, 80, [-40, 2, 1], [1, 0, 0])),
  "plate with holes": () => plateWithHoles(4, 4),
  "tube with holes": () => tubeWithHoles(12),
  "two solids": () =>
    replicad.makeCompound([
      replicad.makeBaseBox(10, 10, 10),
      replicad.makeSphere(8).translate(30, 0, 0),
    ]),
};

beforeAll(async () => {
  await util.init(false);
});

describe("meshFaces", () => {
  it("gives what meshing in one go gives, however small the runs", () => {
    const different = [];
    for (const [name, make] of Object.entries(SHAPES)) {
      const shape = make();
      const faces = shape.mesh(OPTIONS);
      const edges = shape.meshEdges(OPTIONS);
      // Runs of one face, then two, three and five: every pair of
      // neighbouring faces ends up divided in one of them
      for (const facesPerRun of [1, 2, 3, 5]) {
        const inRuns = meshFaces(shape, OPTIONS, facesPerRun, facesPerRun * 4);
        const edgesAfter = shape.meshEdges(OPTIONS);
        if (
          JSON.stringify(inRuns) !== JSON.stringify(faces) ||
          JSON.stringify(edgesAfter) !== JSON.stringify(edges)
        ) {
          different.push(`${name}, ${facesPerRun} face(s) to a run`);
        }
      }
    }
    expect(different).toEqual([]);
  }, 120000);

  it("meshes a shape with few faces in one go", () => {
    const shape = plateWithHoles(3, 3); // nine holes and the plate's six faces
    const { result, calls } = countingMesherCalls(() =>
      meshFaces(shape, OPTIONS),
    );
    expect(calls()).toBe(1);
    expect(result).toEqual(shape.mesh(OPTIONS));
  });

  it("meshes a shape with many faces in runs", () => {
    // 16 x 8 holes and the plate's six faces: 134 faces
    const shape = plateWithHoles(16, 8);
    const whole = shape.mesh(OPTIONS);
    const wholeEdges = shape.meshEdges(OPTIONS);
    expect(whole.faceGroups.length).toBeGreaterThan(100);

    const { result, calls, wholeCalls } = countingMesherCalls(
      () => meshFaces(shape, OPTIONS),
      shape,
    );
    expect(calls()).toBeGreaterThan(1);
    expect(wholeCalls()).toBe(0);
    expect(result).toEqual(whole);
    expect(shape.meshEdges(OPTIONS)).toEqual(wholeEdges);
  }, 120000);

  it("tells apart edges that share a hash code", () => {
    // Two different edges sometimes get the same hash code; here every edge
    // does. Taken for one edge, they would tie faces into one run or be found
    // to have different points along them, and the shape meshed in one go.
    const shape = plateWithHoles(16, 8);
    const whole = shape.mesh(OPTIONS);
    const hasher = replicad.getOC().ReplicadShapeHasher;
    const hashCode = hasher.HashCode;
    hasher.HashCode = () => 1;
    let counted;
    try {
      counted = countingMesherCalls(() => meshFaces(shape, OPTIONS), shape);
    } finally {
      hasher.HashCode = hashCode;
    }
    expect(counted.wholeCalls()).toBe(0);
    expect(counted.calls()).toBeGreaterThan(1);
    expect(counted.result).toEqual(whole);
  }, 120000);

  it("meshes in one go when the runs don't agree along an edge", () => {
    const shape = SHAPES["ball with a corner cut out"]();
    const whole = shape.mesh(OPTIONS);
    // Four faces in four runs, then all four again together
    const { result, calls } = countingMesherCalls(() =>
      meshFaces(shape, OPTIONS, 1, 1),
    );
    expect(calls()).toBeGreaterThan(1);
    expect(calls()).toBeLessThanOrEqual(whole.faceGroups.length + 1);
    expect(result).toEqual(whole);
  });
});

describe("dividing faces into runs", () => {
  const face = (flat, ...edgeIds) => ({ flat, edgeIds });

  it("fills each run to about the number of edges asked for", () => {
    const faces = Array.from({ length: 10 }, (_, i) => face(true, i, i + 1));
    expect(runsOfFaces(faces, 6)).toEqual([
      [0, 3],
      [3, 6],
      [6, 9],
      [9, 10],
    ]);
    // A face with many edges is a run by itself
    const big = [face(true, 1, 2), face(true, 3, 4, 5, 6, 7, 8, 9), ...faces];
    expect(runsOfFaces(big, 6).slice(0, 2)).toEqual([
      [0, 2],
      [2, 5],
    ]);
  });

  it("ties faces that aren't flat by the curved edges they share", () => {
    // Faces 0 and 3 aren't flat and share edge 7; face 1 shares edge 5 with
    // face 0 but is flat; faces 2 and 4 share edge 9, which is straight.
    const faces = [
      face(false, 5, 7),
      face(true, 5, 6),
      face(false, 9, 1),
      face(false, 7, 2),
      face(false, 9, 3),
    ];
    const tying = tyingEdges(faces, (i, k) => faces[i].edgeIds[k] === 9);
    expect([...tying]).toEqual([7]);
    // No run ends between faces 0 and 3
    expect(runsOfFaces(faces, 2, tying)).toEqual([
      [0, 4],
      [4, 5],
    ]);
    expect(runsOfFaces(faces, 2)).toHaveLength(5);
  });

  it("divides freely when tying would leave one run with most of the shape", () => {
    // A long chain of faces that aren't flat, each tied to the next
    const chain = Array.from({ length: 40 }, (_, i) => face(false, i, i + 1));
    const tying = new Set(chain.flatMap((f) => f.edgeIds));
    expect(runsOfFaces(chain, 8, tying)).toHaveLength(1);
    expect(chooseRuns(chain, 8, tying)).toHaveLength(10);
    // Tied in small groups, they stay together
    const pairs = Array.from({ length: 40 }, (_, i) =>
      face(false, 100 + Math.floor(i / 2), 200 + i),
    );
    const pairTying = new Set(pairs.map((f) => f.edgeIds[0]));
    for (const [from, to] of chooseRuns(pairs, 7, pairTying)) {
      expect(from % 2).toBe(0);
      expect(to % 2).toBe(0);
    }
  });
});
