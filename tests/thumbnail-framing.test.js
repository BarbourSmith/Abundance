/**
 * How much of the default thumbnail a project fills.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/thumbnail-framing.test.js
 */
import { BoxGeometry } from "three";
import { expect, it } from "vitest";
import { generateMeshPNG } from "../src/js/meshPNGGenerator.js";

const SIZE = 200;

function box(width, depth, height) {
  const { attributes, index } = new BoxGeometry(width, depth, height);
  return {
    faces: {
      vertices: [...attributes.position.array],
      normals: [...attributes.normal.array],
      triangles: [...index.array],
      faceGroups: [],
    },
    color: "#b06030",
  };
}

/** The share of the image's longer way it fills, and whether it's cut off. */
async function filled(mesh) {
  const image = new Image();
  image.src = await generateMeshPNG([mesh], SIZE, SIZE);
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, SIZE, SIZE);
  const xs = [];
  const ys = [];
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 20) continue;
    xs.push(((i - 3) / 4) % SIZE);
    ys.push(Math.floor((i - 3) / 4 / SIZE));
  }
  const ends = [xs, ys].map((all) => [Math.min(...all), Math.max(...all)]);
  return {
    share: Math.max(...ends.map(([min, max]) => (max - min + 1) / SIZE)),
    isCut: ends.some(([min, max]) => min === 0 || max === SIZE - 1),
  };
}

it.each([
  ["cube", 100, 100, 100],
  ["sofa", 2700, 900, 800],
  ["plank", 2400, 100, 20],
  ["lamp", 200, 200, 1500],
  ["panel", 1200, 1200, 12],
])("fills it with a %s", async (_name, ...size) => {
  const { share, isCut } = await filled(box(...size));
  expect(share).toBeGreaterThan(0.65);
  expect(isCut).toBe(false);
});
