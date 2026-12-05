/**
 * A G-code atom hands each part to Kiri:Moto as an STL file. Kiri:Moto reads
 * a binary STL straight into an array of numbers, but it turns a text STL
 * into a string one character at a time and then picks it apart with regular
 * expressions, all on the main thread. For one part of a large project the
 * text file was 145 MB, and reading it froze the page for 10 seconds and took
 * about 3 GB, enough to run the tab out of memory.
 *
 * So G-code atoms ask the CAD worker for the binary form. STL files people
 * download are unchanged.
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
async function cylinder() {
  return extrude(await circle(40, context), 10, context);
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
    const binary = await worker.downExport(
      part,
      "STL",
      null,
      "MM",
      context,
      undefined,
      true,
    );
    const buffer = await binary.arrayBuffer();

    expect(isBinaryStl(buffer)).toBe(true);
    const fromText = textVertices(await text.text());
    const fromBinary = binaryVertices(buffer);
    expect(fromBinary.length).toBeGreaterThan(0);
    expect(fromBinary.length).toBe(fromText.length);
    // The text form keeps seven digits and the binary form 32-bit floats
    fromBinary.forEach((value, i) => {
      expect(Math.abs(value - fromText[i])).toBeLessThan(1e-4);
    });
    expect(binary.size).toBeLessThan(text.size / 3);
  });

  it("meshes the binary form to the tolerance it is given", async () => {
    const part = await cylinder();
    const size = async (tolerance) =>
      (
        await worker.downExport(
          part,
          "STL",
          null,
          "MM",
          context,
          tolerance,
          true,
        )
      ).size;
    expect(await size(0.5)).toBeLessThan(await size(0.005));
  });
});

describe("a G-code atom", () => {
  const realCad = GlobalVariables.cad;
  afterEach(() => {
    GlobalVariables.cad = realCad;
  });

  it("asks the CAD worker for a binary STL of each part", async () => {
    const part = { geometry: "part", tags: [] };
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

    const gcode = await atom._generatePartsGcode([part]);

    expect(gcode).toEqual(["G1 X0 Y0\nM30"]);
    const calls = GlobalVariables.cad.downExport.mock.calls;
    expect(calls).toHaveLength(1);
    const [exported, fileType, , units, , tolerance, binary] = calls[0];
    expect(exported).toBe(part);
    expect(fileType).toBe("STL");
    expect(units).toBe("MM");
    // The mesh itself is as fine as it was before
    expect(tolerance).toBeUndefined();
    expect(binary).toBe(true);
  });
});
