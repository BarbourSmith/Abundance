/**
 * A G-code atom hands each part to Kiri:Moto as an STL file. Two things about
 * that file decided how much memory loading a project took.
 *
 * Text or binary. Kiri:Moto reads a binary STL straight into an array of
 * numbers, but it turns a text STL into a string one character at a time and
 * then picks it apart with regular expressions, all on the main thread. For
 * one part of a large project the text file was 145 MB, and reading it froze
 * the page for 10 seconds and took about 3 GB, enough to run the tab out of
 * memory.
 *
 * How fine the mesh is. Given no tolerance, replicad meshes to 0.001 mm, which
 * made that part 457,450 triangles, and Kiri:Moto took about 1 GB and 26 to
 * 30 s to slice it on every load. At 0.05 mm, an Export atom's default, it is
 * a small fraction of that.
 *
 * How far the mesh may turn between facets. Kiri:Moto writes a G-code move
 * for every facet it is given. On a small circle the angle limit, not the
 * tolerance, sets the number of facets: 126 at replicad's default of 0.1,
 * which is more moves than the 0.001 mm mesh ended up with for holes under
 * 13 mm. At 0.2 a circle is 64 facets.
 *
 * So G-code atoms ask the CAD worker for a binary STL meshed to 0.05 mm with
 * an angle limit of 0.2. STL files people download are unchanged.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/gcode-binary-stl.test.js
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
// Load the atom classes in the app's order; gcode.js alone hits an import cycle.
import "../src/prototypes/attachmentpoint.js";
import "../src/molecules/molecule.js";
import Gcode from "../src/molecules/gcode.js";
import GlobalVariables from "../src/js/globalvariables.js";
import * as worker from "../src/worker/worker.ts";
import { circle } from "../src/worker/shapes.ts";
import { extrude } from "../src/worker/actions.ts";

const context = { project: `gcode-binary-stl-${Date.now()}` };

/**
 * Whether Kiri:Moto reads `buffer` as a binary STL: its length must be the
 * 84-byte header plus 50 bytes for each triangle the header counts. This is
 * the test its STL parser applies (STL.parse in engine.js); anything else is
 * read as text.
 */
function isBinaryStl(buffer) {
  return (
    buffer.byteLength >= 84 &&
    buffer.byteLength === 84 + new DataView(buffer).getUint32(80, true) * 50
  );
}

/** A cylinder: curved, so its mesh depends on the tolerance. */
async function cylinder(diameter = 40) {
  return extrude(await circle(diameter, context), 10, context);
}

/**
 * A part as a binary STL, meshed to `tolerance` with the angle limit `angle`
 * (replicad's defaults where not given).
 */
async function binaryStl(part, tolerance, angle) {
  const blob = await worker.downExport(
    part,
    "STL",
    null,
    "MM",
    context,
    tolerance,
    true,
    angle,
  );
  return blob.arrayBuffer();
}

/** The corners of every triangle in a text STL, in file order. */
function textVertices(text) {
  const numbers = [];
  for (const match of text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) {
    numbers.push(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  return numbers;
}

/** The corners of every triangle in a binary STL, in file order. */
function binaryVertices(buffer) {
  const view = new DataView(buffer);
  const count = view.getUint32(80, true);
  const numbers = [];
  for (let triangle = 0; triangle < count; triangle++) {
    // 12 bytes of normal, then three corners of three floats each
    const start = 84 + triangle * 50 + 12;
    for (let i = 0; i < 9; i++) {
      numbers.push(view.getFloat32(start + i * 4, true));
    }
  }
  return numbers;
}

/**
 * Where the corners on the rim of a meshed cylinder of `radius` about the z
 * axis are, as sorted angles. Their number is the number of facets around it.
 */
function rimAngles(vertices, radius) {
  const angles = new Set();
  for (let i = 0; i < vertices.length; i += 3) {
    const [x, y] = [vertices[i], vertices[i + 1]];
    if (Math.abs(Math.hypot(x, y) - radius) < 1e-3) {
      // Rounded so the same corner, shared by several triangles, counts once
      angles.add(Math.round(Math.atan2(y, x) * 1e6) / 1e6);
    }
  }
  return [...angles].sort((a, b) => a - b);
}

/**
 * How far the flat facets of a meshed cylinder of `radius` about the z axis
 * cut inside its true surface: the sagitta of the widest gap between
 * neighbouring corners on its rim.
 */
function rimDeviation(vertices, radius) {
  const sorted = rimAngles(vertices, radius);
  let widest = sorted[0] + 2 * Math.PI - sorted[sorted.length - 1];
  for (let i = 1; i < sorted.length; i++) {
    widest = Math.max(widest, sorted[i] - sorted[i - 1]);
  }
  return radius * (1 - Math.cos(widest / 2));
}

beforeAll(async () => {
  await worker.started;
});

describe("the CAD worker's STL export", () => {
  it("writes text unless asked for binary, so downloads don't change", async () => {
    const blob = await worker.downExport(
      await cylinder(),
      "STL",
      null,
      "MM",
      context,
    );
    const buffer = await blob.arrayBuffer();
    expect(isBinaryStl(buffer)).toBe(false);
    expect(new TextDecoder().decode(buffer.slice(0, 5))).toBe("solid");
  });

  it("writes the same triangles in binary, in a fraction of the size", async () => {
    const part = await cylinder();
    const text = await worker.downExport(part, "STL", null, "MM", context);
    const buffer = await binaryStl(part);

    expect(isBinaryStl(buffer)).toBe(true);
    const fromText = textVertices(await text.text());
    const fromBinary = binaryVertices(buffer);
    expect(fromBinary.length).toBeGreaterThan(0);
    expect(fromBinary.length).toBe(fromText.length);
    // The text form keeps seven digits and the binary form 32-bit floats
    fromBinary.forEach((value, i) => {
      expect(Math.abs(value - fromText[i])).toBeLessThan(1e-4);
    });
    expect(buffer.byteLength).toBeLessThan(text.size / 3);
  });

  it("keeps a curved part's mesh within the tolerance it is given", async () => {
    // 400 mm across, wide enough that the tolerance, not the angle between
    // facets, decides how many facets it gets
    const part = await cylinder(400);
    const coarse = await binaryStl(part, 0.05);
    const fine = await binaryStl(part);

    const deviation = rimDeviation(binaryVertices(coarse), 200);
    expect(deviation).toBeLessThanOrEqual(0.05 + 1e-6);
    // No finer than it has to be, either
    expect(deviation).toBeGreaterThan(0.05 / 4);
    expect(rimDeviation(binaryVertices(fine), 200)).toBeLessThan(0.002);
    expect(coarse.byteLength).toBeLessThan(fine.byteLength / 3);
  });

  it("gives a small circle fewer facets when the angle limit is raised", async () => {
    // 8 mm across: the angle limit decides, since even a few facets are
    // within 0.05 mm of so small a circle
    const part = await cylinder(8);
    const facets = async (angle) =>
      rimAngles(binaryVertices(await binaryStl(part, 0.05, angle)), 4).length;

    const atDefault = await facets(undefined);
    const atPointTwo = await facets(0.2);
    expect(atDefault).toBeGreaterThan(100);
    // About half as many, and still round: no facet turns more than 0.2 rad
    expect(atPointTwo).toBeLessThan(atDefault * 0.6);
    expect(atPointTwo).toBeGreaterThanOrEqual(Math.ceil((2 * Math.PI) / 0.2));
  });
});

describe("a G-code atom", () => {
  const realCad = GlobalVariables.cad;
  // Set directly: the topLevelMolecule setter disables the molecule it replaces
  const realTopLevel = GlobalVariables._topLevelMolecule;
  afterEach(() => {
    GlobalVariables.cad = realCad;
    GlobalVariables._topLevelMolecule = realTopLevel;
  });

  /** Runs a G-code atom on one part with a stand-in for the CAD worker. */
  async function exportOnePart(unitsKey) {
    const part = { geometry: "part", tags: [] };
    GlobalVariables._topLevelMolecule = { unitsKey };
    GlobalVariables.cad = {
      scale: vi.fn(async (value) => value),
      findFlatFaces: vi.fn(async () => []),
      visExport: vi.fn(async (value) => value),
      downExport: vi.fn(async () => new Blob([new ArrayBuffer(84)])),
      getBoundingBox: vi.fn(async () => ({ min: [0, 0, 0], max: [1, 1, 1] })),
    };
    const atom = Object.create(Gcode.prototype);
    atom.getContext = () => context;
    atom.getAtomPath = () => "Gcode";
    atom._generateGcodeForPart = vi.fn(async () => "G1 X0 Y0\nM30");

    expect(await atom._generatePartsGcode([part])).toEqual(["G1 X0 Y0\nM30"]);
    expect(GlobalVariables.cad.downExport.mock.calls).toHaveLength(1);
    return {
      part,
      scale: GlobalVariables.cad.scale.mock.calls[0],
      downExport: GlobalVariables.cad.downExport.mock.calls[0],
    };
  }

  it("asks the CAD worker for a binary STL of each part, meshed to 0.05 mm and 0.2 rad", async () => {
    const { part, scale, downExport } = await exportOnePart("MM");

    expect(scale[1]).toBe(1);
    const [exported, fileType, , units, , tolerance, binary, angle] =
      downExport;
    expect(exported).toBe(part);
    expect(fileType).toBe("STL");
    expect(units).toBe("MM");
    expect(tolerance).toBe(0.05);
    expect(binary).toBe(true);
    expect(angle).toBe(0.2);
  });

  it("meshes an inch project's parts to 0.05 mm too, after scaling them to mm", async () => {
    const { scale, downExport } = await exportOnePart("Inches");

    expect(scale[1]).toBe(25.4);
    const [, , , units, , tolerance, binary, angle] = downExport;
    // "MM" stops the worker converting the part, or the tolerance, again
    expect(units).toBe("MM");
    expect(tolerance).toBe(0.05);
    expect(binary).toBe(true);
    expect(angle).toBe(0.2);
  });
});
