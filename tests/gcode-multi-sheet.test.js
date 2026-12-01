/**
 * A Cut Layout over several sheets gives one G-code file per sheet, each with
 * its own sheet's centre as the origin. It used to give one file in which the
 * parts on sheet 2 and later were offset by a sheet height (plus a gap) each.
 * Input that never went through a Cut Layout still gives one unchanged file.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/gcode-multi-sheet.test.js
 */
import { afterEach, describe, expect, it, vi } from "vitest";
// Load the atom classes in the app's order; gcode.js alone hits an import cycle.
import "../src/prototypes/attachmentpoint.js";
import "../src/molecules/molecule.js";
import Gcode from "../src/molecules/gcode.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { Status } from "../src/prototypes/observableEntity.js";
import { groupPartsBySheet, sheetCenter } from "../src/worker/cutLayoutSheets";

/** Sheet info as Cut Layout records it on a 1000 x 500 sheet. */
function sheetInfo(index, height = 500) {
  return {
    index,
    center: sheetCenter(index, height),
    width: 1000,
    height,
  };
}

/** A fake part: a box from min to max (x, y, z), maybe on a sheet. */
function box(name, min, max, sheet) {
  const part = { geometry: name, min, max, tags: [] };
  if (sheet !== undefined) {
    part.tags = [`sheet:${sheet}`];
    part.metadata = { cutLayoutSheet: sheetInfo(sheet) };
  }
  return part;
}

/**
 * A stand-in for the CAD worker over fake boxes: move shifts the box, and
 * getBoundingBox reads it back. The other G-code steps pass the box through.
 */
function fakeCad() {
  return {
    move: vi.fn(async (part, x, y, z) => ({
      ...part,
      min: [part.min[0] + x, part.min[1] + y, part.min[2] + z],
      max: [part.max[0] + x, part.max[1] + y, part.max[2] + z],
    })),
    getBoundingBox: vi.fn(async (part) => ({ min: part.min, max: part.max })),
    isAssembly: vi.fn(async () => true),
    scale: vi.fn(async (part) => part),
    findFlatFaces: vi.fn(async () => []),
    visExport: vi.fn(async (part) => part),
    downExport: vi.fn(async () => new Blob(["solid"])),
  };
}

/**
 * A Gcode atom with the parts it's given. Kiri:Moto is replaced by a G-code
 * line naming the part and the centre it was cut about (KirimotoUpdate puts
 * the file's origin at the design origin, offset by that centre).
 */
function gcodeAtom(parts = []) {
  const atom = Object.create(Gcode.prototype);
  atom.partName = "shelf";
  atom.sortDirection = "Left";
  atom.gcodeFiles = [];
  atom.findIOValue = (name) => (name === "Part Name" ? "shelf" : "geometry");
  atom.getContext = () => ({ project: "test" });
  atom.getAtomPath = () => "Gcode";
  atom.setProcessing = () => {};
  atom.setReady = () => {};
  atom.setError = (err) => {
    throw err;
  };
  atom.parseGcodeString = vi.fn(async () => {});
  atom._extractPartsFromAssembly = async () => parts;
  atom.kiriCenters = [];
  atom._generateGcodeForPart = vi.fn(async (stlURL, center) => {
    atom.kiriCenters.push(center);
    return `; centre ${center[0]},${center[1]}\nG1 X0 Y0\nM30`;
  });
  return atom;
}

describe("groupPartsBySheet", () => {
  it("groups by sheet in sheet order, keeping each sheet's part order", () => {
    const sheets = groupPartsBySheet([
      box("b", [0, 0, 0], [1, 1, 1], 1),
      box("a", [0, 0, 0], [1, 1, 1], 0),
      box("c", [0, 0, 0], [1, 1, 1], 2),
      box("d", [0, 0, 0], [1, 1, 1], 1),
    ]);
    expect(sheets.map((s) => s.index)).toEqual([0, 1, 2]);
    expect(sheets.map((s) => s.center)).toEqual([
      [0, 0],
      sheetCenter(1, 500),
      sheetCenter(2, 500),
    ]);
    expect(sheets.map((s) => s.parts.map((p) => p.geometry))).toEqual([
      ["a"],
      ["b", "d"],
      ["c"],
    ]);
  });

  it("puts parts without sheet info on one sheet at the origin", () => {
    const sheets = groupPartsBySheet([
      { geometry: "a", tags: [] },
      { geometry: "b", tags: [], metadata: { other: true } },
    ]);
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toMatchObject({ index: 0, center: [0, 0] });
    expect(sheets[0].parts.map((p) => p.geometry)).toEqual(["a", "b"]);
  });
});

describe("G-code for a Cut Layout over several sheets", () => {
  const realCad = GlobalVariables.cad;
  afterEach(() => {
    GlobalVariables.cad = realCad;
  });

  it("makes one file per sheet, each centred on its own sheet", async () => {
    GlobalVariables.cad = fakeCad();
    const [, y1] = sheetCenter(1, 500);
    // Sheet 1 has two parts; sheet 2's part sits 100 left of its centre.
    const parts = [
      box("left", [-300, -20, 0], [-260, 20, 18], 0),
      box("upper", [-120, y1 - 20, 0], [-80, y1 + 20, 18], 1),
      box("right", [260, -20, 0], [300, 20, 18], 0),
    ];
    const atom = gcodeAtom(parts);

    await atom._generateGcode();

    // Sheet 1 is cut where it was laid out; sheet 2's part is cut about its
    // own sheet's centre, not 510 above it.
    expect(atom.kiriCenters).toEqual([
      [-280, 0, 9],
      [280, 0, 9],
      [-100, 0, 9],
    ]);
    expect(atom.gcodeFiles.map((f) => [f.sheet, f.sheetCount])).toEqual([
      [1, 2],
      [2, 2],
    ]);
    expect(atom.gcodeFiles.map((f) => f.center)).toEqual([
      [0, 0],
      [0, y1],
    ]);
    const [first, second] = atom.gcodeFiles.map((f) => f.gcode);
    expect(first).toContain("; Sheet 1\n");
    expect(first).toContain("; Total parts: 2");
    expect(first).toContain("; centre -280,0");
    expect(first).toContain("; centre 280,0");
    expect(first).not.toContain("; centre -100,0");
    expect(second).toMatch(/^; Sheet 2\n; Origin: the centre of this sheet\n/);
    expect(second).toContain("; centre -100,0");
    expect(second).not.toContain("280");
    // Callers that expect one file get the first sheet's.
    expect(atom.gcodeString).toBe(first);
    expect(atom.progress).toBe(1);
    // The preview gets each file with where its sheet sits in the layout.
    expect(atom.parseGcodeString).toHaveBeenCalledWith(atom.gcodeFiles);
    expect(atom.gcodeFileName(atom.gcodeFiles[1], "shelf")).toBe(
      "shelf-sheet-2.gcode",
    );
  });

  it("leaves input that never went through a Cut Layout as one unchanged file", async () => {
    GlobalVariables.cad = fakeCad();
    const parts = [
      box("right", [260, 60, 0], [300, 80, 18]),
      box("left", [100, 50, 0], [140, 90, 18]),
    ];
    const atom = gcodeAtom(parts);

    await atom._generateGcode();

    expect(GlobalVariables.cad.move).not.toHaveBeenCalled();
    // Sorted left to right and cut where they are in the design.
    expect(atom.kiriCenters).toEqual([
      [120, 70, 9],
      [280, 70, 9],
    ]);
    expect(atom.gcodeFiles).toHaveLength(1);
    expect(atom.gcodeFiles[0]).toMatchObject({
      sheet: 1,
      sheetCount: 1,
      center: [0, 0],
    });
    expect(atom.gcodeString).not.toContain("; Sheet");
    expect(atom.gcodeString).not.toContain("; Origin");
    // Same as before this change; only the time stamp differs.
    const stamp = (gcode) => gcode.replace(/^; Generated: .*$/m, "");
    expect(stamp(atom.gcodeString)).toBe(
      stamp(
        atom._concatenateGcode([
          "; centre 120,70\nG1 X0 Y0\nM30",
          "; centre 280,70\nG1 X0 Y0\nM30",
        ]),
      ),
    );
    expect(atom.gcodeFileName(atom.gcodeFiles[0], "shelf")).toBe("shelf.gcode");
  });

  it("keeps a single part as one file, exactly as Kiri:Moto made it", async () => {
    GlobalVariables.cad = {
      ...fakeCad(),
      isAssembly: vi.fn(async () => false),
    };
    const atom = gcodeAtom();
    const part = box("only", [0, 0, 0], [40, 40, 18]);
    atom.findIOValue = (name) => (name === "Part Name" ? "shelf" : part);

    await atom._generateGcode();

    expect(atom.gcodeString).toBe("; centre 20,20\nG1 X0 Y0\nM30");
    expect(atom.gcodeFiles).toHaveLength(1);
  });

  it("gives a one-sheet Cut Layout one file without sheet labels", async () => {
    GlobalVariables.cad = fakeCad();
    const atom = gcodeAtom([
      box("a", [-300, -20, 0], [-260, 20, 18], 0),
      box("b", [260, -20, 0], [300, 20, 18], 0),
    ]);

    await atom._generateGcode();

    expect(atom.gcodeFiles).toHaveLength(1);
    expect(atom.gcodeString).not.toContain("; Sheet");
    expect(atom.gcodeFileName(atom.gcodeFiles[0], "shelf")).toBe("shelf.gcode");
  });

  it("lists one file per sheet, each to download or send", async () => {
    GlobalVariables.cad = fakeCad();
    const [, y1] = sheetCenter(1, 500);
    const atom = gcodeAtom([
      box("a", [-20, -20, 0], [20, 20, 18], 0),
      box("b", [-20, y1 - 20, 0], [20, y1 + 20, 18], 1),
    ]);
    await atom._generateGcode();
    atom.status = Status.READY;
    atom.inputs = [];
    const downloads = [];
    atom.downloadGcode = (gcode, name) => downloads.push([name, gcode]);
    const sent = [];
    atom.sendToMaslow = (file) => sent.push(file.sheet);

    const params = atom.createInputParams(() => {});

    expect(Object.values(params).some((p) => p.type === "button")).toBe(false);
    const rows = Object.values(params).filter((p) => p.type === "fileRow");
    expect(rows.map((r) => [r.label, r.disabled])).toEqual([
      ["shelf-sheet-1.gcode", false],
      ["shelf-sheet-2.gcode", false],
    ]);
    rows[1].onDownload();
    expect(downloads).toEqual([
      ["shelf-sheet-2.gcode", atom.gcodeFiles[1].gcode],
    ]);
    rows[1].send.onSend();
    expect(sent).toEqual([2]);
  });

  it("lists the one file when there's no Cut Layout, disabled until it's made", async () => {
    GlobalVariables.cad = fakeCad();
    const atom = gcodeAtom([box("a", [-20, -20, 0], [20, 20, 18])]);
    atom.inputs = [];
    atom.status = Status.PROCESSING;
    const before = Object.values(atom.createInputParams(() => {})).filter(
      (p) => p.type === "fileRow",
    );
    expect(before.map((r) => [r.label, r.disabled])).toEqual([
      ["shelf.gcode", true],
    ]);

    await atom._generateGcode();
    atom.status = Status.READY;
    const downloads = [];
    atom.downloadGcode = (gcode, name) => downloads.push([name, gcode]);

    const rows = Object.values(atom.createInputParams(() => {})).filter(
      (p) => p.type === "fileRow",
    );
    expect(rows.map((r) => [r.label, r.disabled])).toEqual([
      ["shelf.gcode", false],
    ]);
    rows[0].onDownload();
    expect(downloads).toEqual([["shelf.gcode", atom.gcodeString]]);
  });

  it("checks the Maslow address before sending", async () => {
    const atom = gcodeAtom();
    atom.inputs = [];
    const [row] = Object.values(atom.createInputParams(() => {})).filter(
      (p) => p.type === "fileRow",
    );
    expect(row.send.saveAddress("https://maslow.local").error).toBeTruthy();
    expect(row.send.saveAddress("192.168.1.50")).toMatchObject({
      address: expect.stringContaining("192.168.1.50"),
    });
    expect(row.send.getAddress()).toContain("192.168.1.50");
    localStorage.removeItem("maslow-machine-address");
  });
});

describe("G-code preview", () => {
  const realTop = GlobalVariables.topLevelMolecule;
  afterEach(() => {
    GlobalVariables.topLevelMolecule = realTop;
  });

  it("draws each sheet's toolpaths where the sheet sits in the layout", async () => {
    const atom = new Gcode({ x: 0.5, y: 0.5, uniqueID: "gcode-preview" });
    GlobalVariables.topLevelMolecule = { unitsKey: "MM", disable() {} };
    const cut = "G0 X0 Y0 Z5\nG1 Z-1\nG1 X10 Y0\nG1 X10 Y10";

    await atom.parseGcodeString([
      { center: [0, 0], partsGcode: [cut] },
      { center: [0, 510], partsGcode: [cut, cut] },
    ]);

    const [preview] = atom.nonReplicadGeom.geometry;
    expect(preview.children).toHaveLength(2);
    const [sheet1, sheet2] = preview.children;
    // Sheet 1 is at the origin, drawn as before: the toolpaths themselves.
    expect(sheet1.rotation.x).toBeCloseTo(Math.PI / 2);
    expect(sheet1.position.toArray()).toEqual([0, 0, 0]);
    // Sheet 2 is moved up to its place in the layout.
    expect(sheet2.position.toArray()).toEqual([0, 510, 0]);
    expect(sheet2.children[0].rotation.x).toBeCloseTo(Math.PI / 2);
    expect(sheet2.children[0].children).toHaveLength(2);
  });
});
