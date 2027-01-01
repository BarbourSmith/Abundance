/**
 * A STEP file names the part it describes (its PRODUCT entity), and slicers
 * and CAD programs show that name for the part they import, not the file's
 * name. replicad's blobSTEP left OpenCascade's default, so Bambu Studio listed
 * every part exported from Abundance as "Open CASCADE STEP translator 8.0 1",
 * with the number counting up on every export.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/step-export-name.test.js
 */
import { describe, expect, it, vi } from "vitest";
import * as replicad from "replicad";
import * as worker from "../src/worker/worker.ts";
import { stepString } from "../src/worker/worker.ts";
import { circle } from "../src/worker/shapes.ts";
import { extrude } from "../src/worker/actions.ts";

vi.mock("file-saver", () => ({ saveAs: vi.fn() }));

const context = { project: `step-export-name-${Date.now()}` };

/** A cylinder 20 across and 10 tall. */
const part = async () => extrude(await circle(20, context), 10, context);

/** A part exported as STEP, as text. */
async function exportStep(name) {
  const blob = await worker.downExport(
    await part(),
    "STEP",
    null,
    "MM",
    context,
    undefined,
    undefined,
    undefined,
    name,
  );
  return blob.text();
}

/** The PRODUCT entities' id and name strings, as written in the file. */
function productNames(step) {
  const flat = step.replace(/\r?\n/g, "");
  return [
    ...flat.matchAll(
      /=\s*PRODUCT\s*\(\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'/g,
    ),
  ].map((m) => [m[1], m[2]]);
}

describe("the part's name in an exported STEP file", () => {
  it("names the product after the part, exactly, on every export", async () => {
    for (let i = 0; i < 3; i++) {
      const step = await exportStep("Bracket");
      expect(productNames(step)).toEqual([["Bracket", "Bracket"]]);
      expect(step).not.toContain("Open CASCADE STEP translator");
    }
  });

  it("encodes quotes, backslashes and letters outside ASCII as STEP requires", async () => {
    const step = await exportStep('Bob\'s \\ "Pièce" Ø20 部品 😀');
    const encoded =
      "Bob''s \\\\ \"Pi\\X2\\00E8\\X0\\ce\" \\X2\\00D8\\X0\\20 " +
      "\\X2\\90E8\\X0\\\\X2\\54C1\\X0\\ \\X4\\0001F600\\X0\\";
    expect(productNames(step)).toEqual([[encoded, encoded]]);
    // Only ASCII is left in the file
    expect(/[^\x00-\x7f]/.test(step)).toBe(false);
  });

  it("keeps the shape: the file reads back as the same solid", async () => {
    const step = await exportStep("Bob's $& part");
    expect(productNames(step)[0][1]).toBe("Bob''s $& part");
    const shape = await replicad.importSTEP(new Blob([step]));
    expect(replicad.measureVolume(shape)).toBeCloseTo(Math.PI * 100 * 10, 1);
  });

  it("leaves OpenCascade's setting as it was for files written without a name", async () => {
    await exportStep("Bracket");
    const [[, name]] = productNames(await exportStep(undefined));
    expect(name).toMatch(/^Open CASCADE STEP translator/);
  });

  it("writes control characters as spaces", () => {
    expect(stepString("a\tb\nc")).toBe("a b c");
  });
});

describe("the Export atom", () => {
  it("names the STEP file's part with its Part Name, as it names the file", async () => {
    await import("../src/prototypes/attachmentpoint.js");
    await import("../src/molecules/molecule.js");
    const Export = (await import("../src/molecules/export.js")).default;
    const GlobalVariables = (await import("../src/js/globalvariables.js"))
      .default;
    const { saveAs } = await import("file-saver");
    const geometry = await part();
    const calls = [];
    const cad = GlobalVariables.cad;
    GlobalVariables.cad = {
      downExport: async (...args) => {
        calls.push(args);
        return new Blob(["STEP"]);
      },
    };
    GlobalVariables.topLevelMolecule = { unitsKey: "MM" };
    try {
      const atom = new Export({
        x: 0.5,
        y: 0.5,
        uniqueID: GlobalVariables.generateUniqueID(),
      });
      atom.findIOValue = (name) =>
        ({ "File Type": "STEP", "Part Name": "Lid Hinge", geometry })[name];
      await atom.exportFile();
    } finally {
      GlobalVariables.cad = cad;
    }
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe("STEP");
    expect(calls[0][8]).toBe("Lid Hinge");
    expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), "Lid Hinge.step");
  });

  it("makes a file of each bed of a print layout, centered on its bed", async () => {
    await import("../src/prototypes/attachmentpoint.js");
    await import("../src/molecules/molecule.js");
    const Export = (await import("../src/molecules/export.js")).default;
    const GlobalVariables = (await import("../src/js/globalvariables.js"))
      .default;
    const { saveAs } = await import("file-saver");
    const { assemblyOf } = await import("../src/worker/util.ts");
    // One part in the middle of the first bed, and two on the next one
    const on = async (index, x) => ({
      ...(await worker.move(await part(), x, index * 110, 0, context)),
      metadata: { cutLayoutSheet: { index, center: [0, index * 110] } },
    });
    const geometry = assemblyOf([
      await on(0, 0),
      await on(1, -20),
      await on(1, 20),
    ]);
    const cad = GlobalVariables.cad;
    GlobalVariables.cad = worker;
    GlobalVariables.topLevelMolecule ??= { unitsKey: "MM" };
    saveAs.mockClear();
    const inputs = { "File Type": "STEP", "Part Name": "Feet", geometry };
    const read = async ([blob, name]) => {
      const shape = await replicad.importSTEP(blob);
      const [[x0, y0], [x1, y1]] = shape.boundingBox.bounds;
      return [name, ...[x0, y0, x1, y1].map(Math.round)];
    };
    try {
      const atom = new Export({ x: 0.5, y: 0.5, uniqueID: "beds" });
      atom.findIOValue = (name) => inputs[name];
      atom.getContext = () => context;
      atom.parent = { printsFrom: () => true };
      expect(Object.values(atom.fileRows()).map((row) => row.label)).toEqual([
        "Feet-sheet-1.step",
        "Feet-sheet-2.step",
        "All 2 sheets",
      ]);
      await atom.exportFile();
      await atom.exportFile([1]);
      // Parts that were cut, or never laid out, stay in one file
      atom.parent = { printsFrom: () => false };
      await atom.exportFile();
    } finally {
      GlobalVariables.cad = cad;
    }
    const files = await Promise.all(saveAs.mock.calls.map(read));
    expect(files).toEqual([
      ["Feet-sheet-1.step", -10, -10, 10, 10],
      ["Feet-sheet-2.step", -30, -10, 30, 10],
      ["Feet-sheet-2.step", -30, -10, 30, 10],
      ["Feet.step", -30, -10, 30, 120],
    ]);
  }, 60000);
});
