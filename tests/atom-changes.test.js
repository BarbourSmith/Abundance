/**
 * The Collaborate page's list of what changed between two project files.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/atom-changes.test.js
 */
import { describe, expect, it } from "vitest";
import { compareProjects, nameChanges, TOP } from "../src/js/atomChanges.js";

const atom = (uniqueID, atomType, name, values = {}, extra = {}) => ({
  atomType,
  name,
  uniqueID,
  x: 0.5,
  y: 0.5,
  ioValues: Object.entries(values).map(([io, ioValue]) => ({
    name: io,
    ioValue,
  })),
  ...extra,
});
const wire = (ap1ID, ap2ID, ap2Name = "geometry") => ({
  ap1ID,
  ap2ID,
  ap2Name,
});
const molecule = (allAtoms, allConnectors = [], extra = {}) => ({
  atomType: "Molecule",
  name: "Lamp",
  uniqueID: 1,
  topLevel: true,
  unitsKey: "MM",
  allAtoms,
  allConnectors,
  ...extra,
});
const base = () =>
  molecule(
    [
      atom(2, "Circle", "Circle", { diameter: 10 }),
      atom(3, "Move", "Move", { xDist: 5 }),
    ],
    [wire(2, 3)],
  );
const summary = (before, after) =>
  compareProjects(before, after).changes.map(
    ({ name, state, detail }) => `${state} ${name}: ${detail}`,
  );

describe("what changed", () => {
  it("is nothing when atoms only moved on the canvas", () => {
    const after = base();
    after.allAtoms[0].x = 0.1;
    after.uniqueID = 99;
    expect(compareProjects(base(), after)).toEqual({
      changes: [],
      molecules: new Map(),
    });
  });

  it("says what a value was and is", () => {
    const after = base();
    after.allAtoms[0].ioValues[0].ioValue = 12.5;
    expect(summary(base(), after)).toEqual([
      "changed Circle: Diameter 10, now 12.5",
    ]);
  });

  it("leaves out values that follow a wire", () => {
    const wired = (value) =>
      molecule(
        [
          atom(2, "Constant", "Constant", { number: 1 }),
          atom(3, "Circle", "Circle", { diameter: value }),
        ],
        [wire(2, 3, "diameter")],
      );
    expect(summary(wired(1), wired(7))).toEqual([]);
  });

  it("lists new atoms first and gone ones last, with their wires", () => {
    const after = base();
    after.allAtoms = [after.allAtoms[0], atom(4, "Rotate", "Rotate")];
    after.allConnectors = [wire(2, 4)];
    const { changes, molecules } = compareProjects(base(), after);
    expect(changes.map(({ name, state }) => [name, state])).toEqual([
      ["Rotate", "added"],
      ["Move", "removed"],
    ]);
    const { removedAtoms, removedWires } = molecules.get(TOP);
    expect(removedAtoms.map(({ uniqueID }) => uniqueID)).toEqual([3]);
    expect(removedWires).toEqual([wire(2, 3)]);
  });

  it("names a part by its molecule and says what changed inside", () => {
    const withPart = (diameter) =>
      molecule([
        {
          ...molecule([
            atom(5, "Circle", "Circle", { diameter }),
            atom(6, "Part", "Part", { "Item Name": "Lamp base" }),
          ]),
          uniqueID: 4,
          name: "Base",
          topLevel: false,
        },
      ]);
    const { changes, molecules } = compareProjects(withPart(10), withPart(20));
    expect(changes).toEqual([
      {
        id: 4,
        name: "Base",
        state: "changed",
        detail: "Circle: diameter 10, now 20",
        parts: ["Lamp base"],
      },
    ]);
    // Marked on the project's canvas and on the molecule's own
    expect(molecules.get(TOP).states.get(4)).toBe("changed");
    expect(molecules.get(4).states.get(5)).toBe("changed");
  });

  it("ignores settings that older versions of the app didn't save", () => {
    const after = base();
    after.allAtoms[0].someNewSetting = true;
    expect(summary(base(), after)).toEqual([]);
  });

  it("notices different units", () => {
    expect(summary(base(), { ...base(), unitsKey: "Inches" })).toEqual([
      "changed Units: MM, now Inches",
    ]);
  });
});

it("names changes in a sentence", () => {
  const named = (...names) => nameChanges(names.map((name) => ({ name })));
  expect(named("Base")).toBe("Base");
  expect(named("Base", "Lid", "Screws")).toBe("Base, Lid and Screws");
  expect(named("A", "B", "C", "D")).toBe("A, B and 2 more");
});

describe("what loading an older project adds", () => {
  const list = (before, after) => summary(molecule(before), molecule(after));

  it("isn't listed, unless it was set to something else", () => {
    const old = [atom(2, "Add-BOM-Tag", "Add BOM Tag", { "Item Name": "Leg" })];
    const saved = (madeBy) => [
      atom(2, "Add-BOM-Tag", "Add BOM Tag", {
        "Item Name": "Leg",
        "Made By": madeBy,
        "List Even If Unused": false,
      }),
    ];
    expect(list(old, saved("Buy"))).toEqual([]);
    expect(list(old, saved("Cut"))).toEqual([
      "changed Add BOM Tag: Made By now Cut",
    ]);
  });

  it("isn't listed when it was only on the parts list entry", () => {
    const BOMitem = { BOMitemName: "Leg", costUSD: 3 };
    expect(
      list(
        [atom(2, "Add-BOM-Tag", "Tag", {}, { BOMitem })],
        [
          atom(2, "Add-BOM-Tag", "Tag", {
            "Item Name": "Leg",
            "Cost (USD)": 3,
          }),
        ],
      ),
    ).toEqual([]);
  });

  it("leaves out a cut layout in the old format, which loading drops", () => {
    const layout = (extra) => [atom(2, "CutLayout", "Cut Layout", {}, extra)];
    const now = (placements) => layout({ placements, placementsVersion: 2 });
    expect(list(layout({ placements: [[1]] }), now([]))).toEqual([]);
    expect(list(now([[1]]), now([[2]]))).toHaveLength(1);
  });

  it("leaves out Fabricate until something is changed there", () => {
    const pick = atom(8, "PickParts", "Pick Parts", {}, { material: "PLA" });
    const { x: _x, y: _y, ...asMade } = pick;
    const canvas = (atoms) => [
      {
        ...molecule([atom(7, "FinishedDesign", "Finished Design"), ...atoms]),
        uniqueID: 6,
        name: "Fabrication",
        isFabrication: true,
        topLevel: false,
        chains: [{ atoms: [8], made: JSON.stringify([[asMade, [], [7]]]) }],
      },
    ];
    expect(list([], canvas([{ ...pick, y: 0.9 }]))).toEqual([]);
    for (const atoms of [
      [],
      [{ ...pick, material: "TPU" }],
      [pick, atom(9, "Export", "Export")],
    ]) {
      expect(list([], canvas(atoms))).toEqual(["added Fabricate: New part"]);
    }
  });
});
