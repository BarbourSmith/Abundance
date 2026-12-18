// The viewport draws parts that look alike from one merged geometry while
// the model is only being looked at, and goes back to an object for every
// part while parts are being picked, where each needs its own click target
// and highlight (src/components/render/ReplicadMesh.jsx).
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/viewport-merged-parts.test.jsx

import React, { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Canvas } from "@react-three/fiber";
import { RenderingProvider, useRendering } from "../src/contexts/index.js";
import ReplicadMesh from "../src/components/render/ReplicadMesh.jsx";

/** A display mesh entry: one triangle standing at x, with its three edges. */
function part(x, color) {
  const corners = [x, 0, 0, x + 1, 0, 0, x, 0, 1];
  return {
    color,
    cameraZoom: 1,
    faces: {
      vertices: new Float32Array(corners),
      normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0]),
      triangles: new Uint32Array([0, 1, 2]),
      faceGroups: [{ start: 0, count: 3, faceId: 0 }],
    },
    edges: {
      lines: new Float32Array([
        ...corners.slice(0, 6),
        ...corners.slice(3, 9),
        ...corners.slice(6, 9),
        ...corners.slice(0, 3),
      ]),
      edgeGroups: [{ start: 0, count: 6, edgeId: 0 }],
    },
  };
}

const BLUE = "#aad7f2";
const RED = "#fc1010";
const GLASS = "#E6F3FF";
const MODEL = [
  part(0, BLUE),
  part(2, RED),
  part(4, BLUE),
  part(6, GLASS),
  { point: [9, 0, 0], color: BLUE, cameraZoom: 1 },
];

/** Hands the viewport what the app would: a mesh and what is being picked. */
function Shown({ mesh, picking }) {
  const { setMesh, setSelectionModeAtom } = useRendering();
  useEffect(() => setMesh(mesh), [mesh, setMesh]);
  useEffect(
    () => setSelectionModeAtom(picking ?? null),
    [picking, setSelectionModeAtom],
  );
  return null;
}

function Viewport({ mesh, picking, onCreated }) {
  return (
    <RenderingProvider>
      <Shown mesh={mesh} picking={picking} />
      <div style={{ width: 300, height: 200 }}>
        <Canvas frameloop="demand" onCreated={onCreated}>
          <ReplicadMesh isSolid={false} cameraZoom={1} />
        </Canvas>
      </div>
    </RenderingProvider>
  );
}

/** What is in the scene, by kind of object and material. */
function drawn(scene) {
  const found = { bodies: [], glass: [], lines: [], points: [] };
  scene.traverse((object) => {
    if (object.isPoints) found.points.push(object);
    else if (object.isLine) found.lines.push(object);
    else if (object.isMesh) {
      const glass = object.material.type === "MeshPhysicalMaterial";
      (glass ? found.glass : found.bodies).push(object);
    }
  });
  return found;
}

const colorOf = (mesh) => "#" + mesh.material.color.getHexString();

async function show(props) {
  let three;
  const onCreated = (state) => (three = state);
  let view;
  await act(async () => {
    view = render(<Viewport {...props} onCreated={onCreated} />);
  });
  await vi.waitFor(() => expect(three).toBeDefined());
  return {
    scene: () => drawn(three.scene),
    update: (next) =>
      act(async () => {
        view.rerender(<Viewport {...props} {...next} onCreated={onCreated} />);
      }),
  };
}

describe("the viewport's parts", () => {
  afterEach(cleanup);

  it("are drawn together when nothing is being picked", async () => {
    const view = await show({ mesh: MODEL });
    await vi.waitFor(() => expect(view.scene().bodies).toHaveLength(1));
    const { bodies, glass, lines, points } = view.scene();
    // One mesh for the blue and red parts, coloured by its points
    expect(bodies[0].geometry.userData.parts).toHaveLength(3);
    expect(bodies[0].geometry.index.count).toBe(9);
    expect(bodies[0].material.vertexColors).toBe(true);
    expect(bodies[0].geometry.attributes.color.count).toBe(9);
    // Glass and points keep a material of their own
    expect(glass).toHaveLength(1);
    expect(points).toHaveLength(1);
    // The edges of the merged parts in one object, and the glass part's own
    expect(lines.map((l) => l.geometry.attributes.position.count)).toEqual([
      18, 6,
    ]);
  });

  it("are separate objects while parts are being picked", async () => {
    const picked = [];
    const picking = {
      type: "partselect",
      selectedLeafIndexes: [2],
      toggleLeafIndex: (index) => picked.push(index),
    };
    const view = await show({ mesh: MODEL, picking });
    // Every part with faces, the glass one included, can be clicked
    await vi.waitFor(() => expect(view.scene().bodies).toHaveLength(4));
    const { bodies, lines } = view.scene();
    expect(lines).toHaveLength(4);
    // The part already picked is highlighted; the others keep their colour
    expect(bodies.map(colorOf)).toEqual([
      BLUE.toLowerCase(),
      RED,
      "#ffdd00",
      GLASS.toLowerCase(),
    ]);
    // A click on a part picks it by its place in the model
    bodies.forEach((body) =>
      body.__r3f.handlers.onPointerDown({ stopPropagation() {} }),
    );
    expect(picked).toEqual([0, 1, 2, 3]);
  });

  it("go back to being drawn together when picking ends", async () => {
    const picking = {
      type: "partselect",
      selectedLeafIndexes: [],
      toggleLeafIndex() {},
    };
    const view = await show({ mesh: MODEL });
    await vi.waitFor(() => expect(view.scene().bodies).toHaveLength(1));
    const freed = vi.fn();
    view
      .scene()
      .bodies.forEach((b) => b.geometry.addEventListener("dispose", freed));

    await view.update({ picking });
    await vi.waitFor(() => expect(view.scene().bodies).toHaveLength(4));
    // The merged geometry is released, not left on the GPU
    expect(freed).toHaveBeenCalledTimes(1);

    await view.update({ picking: null });
    await vi.waitFor(() => expect(view.scene().bodies).toHaveLength(1));
    expect(view.scene().lines).toHaveLength(2);
  });

  it("follow the model as it changes", async () => {
    const view = await show({ mesh: MODEL });
    await vi.waitFor(() => expect(view.scene().bodies).toHaveLength(1));
    await view.update({ mesh: [part(0, RED), part(2, RED), part(4, RED)] });
    await vi.waitFor(() => {
      const { bodies, glass, points } = view.scene();
      expect(bodies).toHaveLength(1);
      expect(bodies[0].geometry.userData.parts).toHaveLength(3);
      expect(glass).toHaveLength(0);
      expect(points).toHaveLength(0);
    });
    await view.update({ mesh: [] });
    await vi.waitFor(() => {
      const { bodies, lines } = view.scene();
      expect(bodies).toHaveLength(0);
      expect(lines).toHaveLength(0);
    });
  });
});
