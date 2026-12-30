/**
 * The PDF Export: flat pieces on pages, at their real size. The files are read
 * back with pdf.js, and what the tests measure is in the file: page sizes and
 * the positions of lines, in points of 1/72 inch.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/pdf-export.test.js
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("file-saver", () => ({ saveAs: vi.fn() }));

import { saveAs } from "file-saver";
// Load order matters: attachmentpoint first, or molecule.js hits a circular import.
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import Export from "../src/molecules/export.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { makePatternPdf } from "../src/js/patternPdf.js";
import * as worker from "../src/worker/worker.ts";
import { circle, rectangle } from "../src/worker/shapes.ts";
import { extrude, move } from "../src/worker/actions.ts";
import { assemblyOf, init } from "../src/worker/util.ts";

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const pdfWorker =
  await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url");
pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker.default;
const { OPS } = pdfjs;

const times = ([a, b, c, d, e, f], [g, h, i, j, k, l]) => [
  a * g + c * h,
  b * g + d * h,
  a * i + c * j,
  b * i + d * j,
  a * k + c * l + e,
  b * k + d * l + f,
];
const apply = ([a, b, c, d, e, f], x, y) => [
  a * x + c * y + e,
  b * x + d * y + f,
];

const MM = 72 / 25.4;
const context = { project: `pdf-export-${Date.now()}` };

beforeAll(() => init(false));

const at = (part, x, y, z = 0) => move(part, x, y, z, context);
const rect = (w, h) => rectangle(w, h, context);
const tagged = (part, name, material, numberNeeded = 1) => ({
  ...part,
  bom: [{ BOMitemName: name, madeBy: "Cut", material, numberNeeded }],
});
const colored = (part, color) => ({ ...part, color });

const pdfOf = async (geometry, options) =>
  makePatternPdf(await worker.exportPieces(geometry, context), {
    name: "Pattern",
    units: "MM",
    ...options,
  });

/**
 * Read a PDF's pages: their size, their text, and the outlines of the drawing
 * on them as boxes on the page, with the clip they are seen through.
 */
async function read(blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const [, , width, height] = page.view;
    const { items } = await page.getTextContent();
    const { fnArray, argsArray } = await page.getOperatorList();
    let matrix = [1, 0, 0, 1, 0, 0];
    const saved = [];
    let clip = null;
    let inDrawing = false;
    const drawn = [];
    fnArray.forEach((fn, i) => {
      const args = argsArray[i];
      if (fn === OPS.save) saved.push(matrix);
      if (fn === OPS.restore) matrix = saved.pop();
      if (fn === OPS.transform) matrix = times(matrix, args);
      if (fn === OPS.paintFormXObjectBegin) {
        saved.push(matrix);
        if (args[0]) matrix = times(matrix, args[0]);
        inDrawing = true;
      }
      if (fn === OPS.paintFormXObjectEnd) {
        matrix = saved.pop();
        inDrawing = false;
      }
      if (fn !== OPS.constructPath) return;
      // How the path is painted, its steps, and the box around it
      const [paint, [path], { 0: x0, 1: y0, 2: x1, 3: y1 }] = args;
      const box = [...apply(matrix, x0, y0), ...apply(matrix, x1, y1)];
      // The page's only path that isn't painted is the window on the drawing
      if (paint === OPS.endPath) clip = box;
      else if (inDrawing) {
        const curved = Object.values(path)[3] === 2; // the first step
        drawn.push({ box, curved, filled: paint !== OPS.stroke, clip });
      }
    });
    pages.push({
      width,
      height,
      drawn,
      text: items.map(({ str }) => str).join(" "),
    });
  }
  return pages;
}

const sizeOf = ([left, bottom, right, top]) => [right - left, top - bottom];
const expectSize = (box, width, height) => {
  const [w, h] = sizeOf(box);
  expect(w).toBeCloseTo(width, 1);
  expect(h).toBeCloseTo(height, 1);
};

describe("the size of the print", () => {
  it("is real in mm: 100 mm is 283.46 points", async () => {
    const [page] = await read(await pdfOf(await rect(100, 60)));
    expect(page.drawn).toHaveLength(1);
    expectSize(page.drawn[0].box, 100 * MM, 60 * MM);
    expect(page.text).toContain("100 × 60 mm");
    expect(page.text).toContain("This box is 50 × 25 mm.");
  });

  it("is real in inches: 4 inches is 288 points", async () => {
    const [page] = await read(
      await pdfOf(await rect(4, 3), { units: "Inches" }),
    );
    expectSize(page.drawn[0].box, 288, 216);
    expect(page.text).toContain("4 × 3 in");
    expect(page.text).toContain("This box is 2 × 1 in.");
  });

  it("holds for a page as big as the piece", async () => {
    const pages = await read(await pdfOf(await rect(1900, 780)));
    expect(pages).toHaveLength(1);
    const [page] = pages;
    expectSize(page.drawn[0].box, 1900 * MM, 780 * MM);
    expect(page.width).toBeGreaterThan(1900 * MM);
    expect(page.width).toBeLessThan(1935 * MM);
    const [left, bottom, right, top] = page.drawn[0].box;
    expect(left).toBeGreaterThan(0);
    expect(bottom).toBeGreaterThan(0);
    expect(right).toBeLessThan(page.width);
    expect(top).toBeLessThan(page.height);
  });

  it("keeps curves as curves that stay on the circle", async () => {
    const pieces = await worker.exportPieces(
      await circle(80, context),
      context,
    );
    const [[loop]] = pieces[0].layers[0].shapes;
    expect(loop.steps.every((step) => step.length === 6)).toBe(true);
    let from = loop.start;
    for (const [x1, y1, x2, y2, x, y] of loop.steps) {
      for (const t of [0.2, 0.5, 0.8]) {
        const u = 1 - t;
        const mix = (a, b, c, d) =>
          u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d;
        const r = Math.hypot(mix(from[0], x1, x2, x), mix(from[1], y1, y2, y));
        expect(Math.abs(r - 40)).toBeLessThan(0.005);
      }
      from = [x, y];
    }
    const [page] = await read(
      makePatternPdf(pieces, { name: "Disc", units: "MM" }),
    );
    expect(page.drawn[0].curved).toBe(true);
    expectSize(page.drawn[0].box, 80 * MM, 80 * MM);
  });

  it("says so when a piece is longer than a PDF page can be", async () => {
    const long = await rect(6000, 100);
    await expect(pdfOf(long)).rejects.toThrow(/too long for one page/);
    expect((await read(await pdfOf(long, { pageSize: "A4" }))).length).toBe(24);
  });
});

describe("pages to tape together", () => {
  const PAPERS = { Letter: [612, 792], A4: [595, 842] };

  for (const pageSize of ["Letter", "A4"]) {
    it(`cover the piece without gaps on ${pageSize}`, async () => {
      const pages = await read(await pdfOf(await rect(700, 500), { pageSize }));
      const [plan, ...tiles] = pages;
      expect(plan.text).toContain(`${tiles.length} pages to tape together`);
      for (const { width, height } of pages) {
        expect([width, height].sort((a, b) => a - b)).toEqual(PAPERS[pageSize]);
      }
      // Each page shows a window on the piece. Put on the piece itself, the
      // windows have to overlap by 10 mm and cover it all.
      const windows = tiles.map(({ drawn: [{ box, clip }], text }) => {
        expectSize(box, 700 * MM, 500 * MM);
        return {
          name: text.match(/\b[A-Z]\d+\b/)[0],
          left: clip[0] - box[0],
          right: clip[2] - box[0],
          bottom: clip[1] - box[1],
          top: clip[3] - box[1],
        };
      });
      const named = new Map(windows.map((w) => [w.name, w]));
      expect(named.size).toBe(tiles.length);
      const rows = [...new Set(windows.map((w) => w.name[0]))].sort();
      const columns = [...new Set(windows.map((w) => +w.name.slice(1)))].sort();
      expect(rows.length * columns.length).toBe(tiles.length);
      rows.forEach((row, r) =>
        columns.forEach((column, c) => {
          const here = named.get(`${row}${column}`);
          const next = named.get(`${row}${column + 1}`);
          const below = named.get(`${rows[r + 1]}${column}`);
          if (next) expect(here.right - next.left).toBeCloseTo(10 * MM, 1);
          else expect(here.right).toBeGreaterThan(700 * MM);
          if (below) expect(below.top - here.bottom).toBeCloseTo(10 * MM, 1);
          else expect(here.bottom).toBeLessThan(0);
          if (c === 0) expect(here.left).toBeLessThan(0);
          if (r === 0) expect(here.top).toBeGreaterThan(500 * MM);
        }),
      );
    });
  }

  it("aren't used for a piece that fits on one", async () => {
    const pages = await read(
      await pdfOf(await rect(150, 150), { pageSize: "Letter" }),
    );
    expect(pages).toHaveLength(1);
    expect(pages[0].width).toBe(612);
    expectSize(pages[0].drawn[0].box, 150 * MM, 150 * MM);
  });

  it("leave out those outside the piece", async () => {
    const corner = assemblyOf([
      await rect(900, 60),
      await at(await rect(60, 900), -420, 420),
    ]);
    const pages = await read(await pdfOf(corner, { pageSize: "Letter" }));
    // Its box alone would take 5 rows of 4
    expect(pages.length).toBeLessThan(12);
  });
});

describe("what is printed", () => {
  it("is each piece with the marks on it, in their color", async () => {
    const label = colored(await at(await rect(20, 5), 10, 0, 1), "#2A3F7A");
    const pieces = await worker.exportPieces(
      assemblyOf([
        await rect(100, 60),
        label,
        await at(await rect(80, 40), 200, 0),
      ]),
      context,
    );
    expect(pieces.map(({ layers }) => layers.map((l) => l.color))).toEqual([
      [null, "#2A3F7A"],
      [null],
    ]);
    const pages = await read(
      makePatternPdf(pieces, { name: "Bag", units: "MM" }),
    );
    expect(pages.map(({ drawn }) => drawn.map((d) => d.filled))).toEqual([
      [false, true],
      [false],
    ]);
    expect(pages[1].text).toMatch(/Bag\s+Piece 2 of 2/);
  });

  it("outlines pieces that only touch or cross, rather than filling them", async () => {
    const [piece] = await worker.exportPieces(
      assemblyOf([
        await rect(100, 60),
        await at(await rect(40, 60), 70, 0),
        await at(await rect(20, 100), 0, 0),
      ]),
      context,
    );
    expect(piece.layers.map((l) => l.color)).toEqual([null, null, null]);
  });

  it("has the part's name, material and how many to cut", async () => {
    const pocket = tagged(await rect(100, 60), "Pocket", "Linen", 3);
    // Fabricate repeats a part as many times as its tag says it is needed
    for (const design of [pocket, assemblyOf([pocket, pocket, pocket])]) {
      const pages = await read(await pdfOf(design));
      expect(pages).toHaveLength(1);
      expect(pages[0].text).toContain("Pocket");
      expect(pages[0].text).toContain("Cut 3, Linen, 100 × 60 mm");
    }
  });

  it("counts identical pieces placed apart, and keeps parts apart", async () => {
    const side = (x, name = "Side") =>
      rect(100, 60).then(async (r) => tagged(await at(r, x, 7), name, "Felt"));
    const pieces = await worker.exportPieces(
      // The last lies on the first, but is a part of its own
      assemblyOf([await side(0), await side(300.123), await side(0, "Lining")]),
      context,
    );
    expect(pieces.map(({ name, count }) => [name, count])).toEqual([
      ["Side", 2],
      ["Lining", 1],
    ]);
  });

  it("is the outline of a solid seen from below", async () => {
    const [page] = await read(
      await pdfOf(await extrude(await rect(100, 60), 5, context)),
    );
    expectSize(page.drawn[0].box, 100 * MM, 60 * MM);
    expect(page.drawn[0].filled).toBe(false);
  });

  it("is shown in the 3D view with its marks", async () => {
    const design = assemblyOf([
      await rect(100, 60),
      await at(await rect(20, 5), 0, 0),
    ]);
    const shown = await worker.visExport(design, "PDF", context);
    expect(shown.geometry).toHaveLength(2);
    const solid = await extrude(await rect(10, 10), 5, context);
    const outline = await worker.visExport(solid, "PDF", context);
    expect(outline.geometryType).toBe("replicad.Drawing");
  });
});

describe("the Export atom", () => {
  let atom;
  beforeEach(async () => {
    saveAs.mockClear();
    const top = new Molecule({ name: "Bag", topLevel: true, unitsKey: "MM" });
    GlobalVariables.topLevelMolecule = top;
    GlobalVariables.currentMolecule = top;
    GlobalVariables.cad = {
      exportPieces: worker.exportPieces,
      visExport: worker.visExport,
    };
    atom = new Export({ parent: top, uniqueID: "export" });
    atom.getContext = () => context;
    const input = (name) => atom.inputs.find((i) => i.name === name);
    input("geometry").value = await rect(700, 500);
    input("File Type").value = "PDF";
  });

  const params = () => Object.values(atom.createInputParams(() => {}));
  const pageSize = () => params().find(({ label }) => label === "Page Size");

  it("offers Page Size for a PDF only", () => {
    expect(pageSize().value).toBe("One large page");
    expect(pageSize().options).toEqual(["One large page", "Letter", "A4"]);
    atom.inputs.find((i) => i.name === "File Type").value = "SVG";
    expect(pageSize()).toBeUndefined();
  });

  it("downloads the file at the size chosen", async () => {
    await atom.exportFile();
    pageSize().onChange("Letter");
    await atom.exportFile();
    const [[large, name], [tiled]] = saveAs.mock.calls;
    expect(name).toBe("Bag.pdf");
    expect(await read(large)).toHaveLength(1);
    expect((await read(tiled)).length).toBeGreaterThan(6);
  });

  it("saves Page Size once it is changed", () => {
    const saved = () =>
      atom.serialize().ioValues.find(({ name }) => name === "Page Size");
    expect(saved()).toBeUndefined();
    pageSize().onChange("A4");
    expect(saved().ioValue).toBe("A4");
  });
});
