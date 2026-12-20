/**
 * The Part atom and the parts list: things to buy, cut and print, counted and
 * measured in the finished design.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/parts-list.test.js
 */
import { beforeAll, describe, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import Part from "../src/molecules/BOM.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { compileParts, formatSize, partSections } from "../src/js/BOM.js";
import { assembly, fusion } from "../src/worker/interaction.ts";
import { circle, rectangle } from "../src/worker/shapes.ts";
import { extrude, move, rotate } from "../src/worker/actions.ts";
import { measureParts } from "../src/worker/measureParts.ts";
import * as util from "../src/worker/util.ts";

let count = 0;
const newContext = () => ({ project: `parts-${Date.now()}-${count++}` });

const tag = async (geometry, values) => {
  const part = new Part({ uniqueID: `part-${count++}` });
  return part.compute({
    geometry,
    "Made By": "Buy",
    "Item Name": "New Item",
    Material: "",
    "Number Needed": 1,
    "Cost (USD)": 0,
    "Source Link": "",
    ...values,
  });
};
const cut = (geometry, name, material = "18 mm plywood") =>
  tag(geometry, { "Made By": "Cut", "Item Name": name, Material: material });

const box = async (w, d, h, context) =>
  extrude(await rectangle(w, d, context), h, context);

const measured = async (design, context) =>
  compileParts(
    util.extractBomList(design),
    await measureParts(design, context),
  );

beforeAll(async () => {
  await util.init();
});

describe("Part atom", () => {
  it("lists something to buy as Add BOM Tag did", async () => {
    const result = await tag(
      { geometry: "g", tags: [], bom: [] },
      {
        "Item Name": "Bolt",
        "Number Needed": 4,
        "Cost (USD)": 2,
        Material: "x",
      },
    );
    expect(result.tags).toEqual([]);
    expect({ ...result.bom[0] }).toEqual({
      id: expect.any(String),
      BOMitemName: "Bolt",
      numberNeeded: 4,
      costUSD: 2,
      source: "",
    });
  });

  it("tags a cut part with its material, and ignores what only buying needs", async () => {
    const result = await tag(
      { geometry: "g", tags: ["left"], bom: [] },
      {
        "Made By": "cut",
        "Item Name": "Side",
        Material: " 18 mm plywood ",
        "Number Needed": 4,
        "Cost (USD)": 2,
      },
    );
    expect(result.tags).toEqual(["left", "18 mm plywood"]);
    expect(result.bom[0]).toMatchObject({
      numberNeeded: 1,
      costUSD: 0,
      madeBy: "Cut",
      material: "18 mm plywood",
    });
  });

  it("shows the settings that go with how the part is made", () => {
    const part = new Part({ uniqueID: "settings" });
    const labels = () =>
      Object.values(part.createInputParams(() => {})).map((p) => p.label);
    expect(labels()).toEqual([
      "Made By",
      "Item Name",
      "Number Needed",
      "Cost (USD)",
      "Source Link",
      "List Even If Unused",
    ]);
    const cost = Object.values(part.createInputParams(() => {}))[3];
    expect(cost.value).toBe(0);
    part.inputs.find((i) => i.name === "Made By").value = "Print";
    expect(labels()).toEqual([
      "Made By",
      "Item Name",
      "Material",
      "List Even If Unused",
    ]);
  });

  it("is offered instead of Add BOM Tag, which still loads", () => {
    const types = Object.values(GlobalVariables.availableTypes);
    const offered = types.filter((t) => t.atomCategory === "Tags");
    expect(offered.map((t) => t.atomType)).toContain("Part");
    expect(offered.map((t) => t.atomType)).not.toContain("Add-BOM-Tag");
    expect(types.find((t) => t.atomType === "Add-BOM-Tag").creator).toBe(Part);
  });
});

describe("parts list", () => {
  it("measures a flat piece made of several sketches as a whole", async () => {
    const context = newContext();
    const notch = await rectangle(10, 5, context);
    const outline = await move(
      await rectangle(300, 200, context),
      100,
      0,
      0,
      context,
    );
    const sketches = {
      ...notch,
      geometry: [notch, outline],
      tags: [],
      bom: [],
    };
    const piece = await cut(sketches, "Seat cover", "velvet");
    const [row] = await measured(piece, context);
    // The notch is at the middle of the outline's left part, inside it
    expect(formatSize(row.size, "MM")).toBe("300 × 200 mm");

    const apart = await move(outline, 100, 0, 0, context);
    const wide = await cut(
      { ...sketches, geometry: [notch, apart] },
      "Seat cover",
      "velvet",
    );
    // From the notch's left edge at -5 to the outline's right edge at 350
    const [wideRow] = await measured(wide, context);
    expect(formatSize(wideRow.size, "MM")).toBe("355 × 200 mm");
  });

  it("counts placed copies and measures them whichever way they are turned", async () => {
    const context = newContext();
    const side = await cut(await box(400, 452, 18, context), "Side");
    const turned = await rotate(side, 90, 25, 40, context);
    const placed = await move(turned, 1000, 200, 30, context);
    const design = await assembly([side, placed], context);

    const [row, ...others] = await measured(design, context);
    expect(others).toEqual([]);
    expect(row.numberNeeded).toBe(2);
    expect(formatSize(row.size, "MM")).toBe("452 × 400 × 18 mm");
  });

  it("gives copies that came out different their own rows", async () => {
    const context = newContext();
    const panel = await cut(await box(400, 452, 18, context), "Side");
    const far = await move(panel, 1000, 0, 0, context);
    const hole = await extrude(await circle(4, context), 18, context);
    const design = await assembly([panel, far, hole], context);

    const rows = await measured(design, context);
    expect(rows.map((r) => [r.BOMitemName, r.numberNeeded])).toEqual([
      ["Side", 1],
      ["Side", 1],
    ]);
    // Without measurements they are one row
    expect(compileParts(util.extractBomList(design))).toHaveLength(1);
  });

  it("measures a round part", async () => {
    const context = newContext();
    const foot = await tag(
      await extrude(await circle(40, context), 30, context),
      { "Made By": "Print", "Item Name": "Foot", Material: "PLA" },
    );
    const [row] = await measured(
      await rotate(foot, 30, 0, 10, context),
      context,
    );
    expect(formatSize(row.size, "MM")).toBe("40 × 40 × 30 mm");
  });

  it("leaves parts that were fused together off the list", async () => {
    const context = newContext();
    const a = await cut(await box(100, 100, 10, context), "A");
    const screw = await tag(
      await move(await box(100, 100, 10, context), 50, 0, 0, context),
      { "Item Name": "Screw" },
    );
    const fused = await fusion([a, screw], false, context);
    expect(
      compileParts(util.extractBomList(fused)).map((r) => r.BOMitemName),
    ).toEqual(["Screw"]);
  });

  it("puts what to buy first, then each material", async () => {
    const entry = (BOMitemName, madeBy, material) => ({
      BOMitemName,
      numberNeeded: 1,
      costUSD: 0,
      source: "",
      ...(madeBy && { madeBy, material }),
    });
    const items = compileParts([
      entry("Foot", "Print", "PLA"),
      entry("Side", "Cut", "18 mm plywood"),
      entry("Screw"),
      entry("Back", "Cut", "6 mm plywood"),
      entry("Top", "Cut", "18 mm plywood"),
      entry("Jig", "Cut", ""),
    ]);
    expect(
      partSections(items).map((s) => [
        s.title,
        s.items.map((i) => i.BOMitemName),
      ]),
    ).toEqual([
      ["Buy", ["Screw"]],
      ["Cut", ["Jig"]],
      ["Cut from 18 mm plywood", ["Side", "Top"]],
      ["Cut from 6 mm plywood", ["Back"]],
      ["Print in PLA", ["Foot"]],
    ]);
  });
});

describe("a molecule's parts list", () => {
  it("gets sizes when measured, and saves the same file either way", async () => {
    const context = newContext();
    const molecule = new Molecule({ uniqueID: "top", topLevel: true });
    GlobalVariables.topLevelMolecule = molecule;
    molecule.unitsKey = "MM";
    molecule.value = await cut(await box(400, 452, 18, context), "Side");
    molecule.compiledBom = molecule.compileBom();
    const before = molecule.formatBom();

    const realCad = GlobalVariables.cad;
    GlobalVariables.cad = { measureParts: (v) => measureParts(v, context) };
    try {
      await molecule.measureParts();
    } finally {
      GlobalVariables.cad = realCad;
    }
    const rows = Object.values(molecule.createBom(() => {}));
    expect(rows).toMatchObject([
      { type: "heading", label: "Cut from 18 mm plywood" },
      { label: "Side", quantity: 1, value: "452 × 400 × 18 mm" },
      { type: "button" },
    ]);
    expect(molecule.formatBom()).toBe(before);
    expect(before).toContain("## Cut from 18 mm plywood");
    expect(before).toContain("|Side|1|");

    // A new design isn't shown with the old one's sizes
    molecule.value = { ...molecule.value };
    expect(molecule.partsList()[0].size).toBeUndefined();
  });
});
