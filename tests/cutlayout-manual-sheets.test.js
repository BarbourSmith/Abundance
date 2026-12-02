/**
 * Cut Layout lets the user add an empty sheet, move parts between sheets and
 * remove empty sheets, and keeps manual sheets when the project is saved and
 * loaded again.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/cutlayout-manual-sheets.test.js
 */
import { afterEach, describe, expect, it, vi } from "vitest";
// Load the atom classes in the app's order to avoid an import cycle.
import "../src/prototypes/attachmentpoint.js";
import "../src/molecules/molecule.js";
import CutLayout from "../src/molecules/cutlayout.js";

function placement(id, x = 10, y = 20, rotate = 0) {
  return { id, translate: { x, y }, rotate };
}

describe("Cut Layout manual sheets", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A Cut Layout atom holding these placements, without a canvas or worker. */
  function cutLayout(placements) {
    const atom = Object.create(CutLayout.prototype);
    atom.placements = placements;
    atom.placementsFor = "geometry";
    atom.computing = false;
    return atom;
  }

  it("adds an empty sheet after the last one", () => {
    const atom = cutLayout([[placement(0), placement(1)]]);
    expect(atom.addSheet()).toBe(true);
    expect(atom.placements).toEqual([[placement(0), placement(1)], []]);
  });

  it("adds no sheet before there is a layout", () => {
    const atom = cutLayout([]);
    expect(atom.addSheet()).toBe(false);
    expect(atom.placements).toEqual([]);
  });

  it("moves a part to another sheet, keeping its place on the sheet", () => {
    const atom = cutLayout([[placement(0), placement(1, 30, 40, 90)], []]);
    expect(atom.movePartToSheet(1, 1)).toBe(true);
    expect(atom.placements).toEqual([
      [placement(0)],
      [placement(1, 30, 40, 90)],
    ]);
    // Already there, a missing part or a missing sheet: nothing moves.
    expect(atom.movePartToSheet(1, 1)).toBe(false);
    expect(atom.movePartToSheet(7, 0)).toBe(false);
    expect(atom.movePartToSheet(0, 2)).toBe(false);
    expect(atom.movePartToSheet(0, -1)).toBe(false);
    expect(atom.placements).toEqual([
      [placement(0)],
      [placement(1, 30, 40, 90)],
    ]);
  });

  it("removes empty sheets and moves later sheets down", () => {
    const atom = cutLayout([[], [placement(0)], [], [placement(1)], []]);
    expect(atom.removeEmptySheets()).toBe(3);
    expect(atom.placements).toEqual([[placement(0)], [placement(1)]]);
    expect(atom.removeEmptySheets()).toBe(0);
  });

  it("keeps one sheet when every sheet is empty", () => {
    const atom = cutLayout([[], []]);
    expect(atom.removeEmptySheets()).toBe(1);
    expect(atom.placements).toEqual([[]]);
  });

  describe("the parameter panel", () => {
    function panel(atom) {
      // The panel's own inputs (sheet size and so on) come from Atom; only
      // the Cut Layout controls are under test here.
      atom.inputs = [];
      atom.uniqueID = 42;
      atom.handleNewPlacements = vi.fn();
      const setInputChanged = vi.fn();
      return [atom.createInputParams(setInputChanged), setInputChanged];
    }

    it("offers Add Sheet once there is a layout", () => {
      expect(panel(cutLayout([]))[0]["Add Sheet"]).toBeUndefined();
      const atom = cutLayout([[placement(0)]]);
      const [params, setInputChanged] = panel(atom);
      params["Add Sheet"].onClick();
      expect(atom.placements).toEqual([[placement(0)], []]);
      expect(atom.handleNewPlacements).toHaveBeenCalledWith(
        atom.placements,
        "geometry",
        true,
      );
      expect(setInputChanged).toHaveBeenCalled();
    });

    it("has a sheet choice per part only when there are several sheets", () => {
      const [one] = panel(cutLayout([[placement(0)]]));
      expect(one["42sheet0"]).toBeUndefined();
      expect(one["42position0"]).toBeDefined();

      const atom = cutLayout([[placement(0), placement(1)], []]);
      const [params] = panel(atom);
      expect(params["42sheet0"]).toMatchObject({
        type: "select",
        value: "1",
        options: ["1", "2"],
      });
      // Each choice follows its part's position.
      const keys = Object.keys(params);
      expect(keys.indexOf("42sheet0")).toBe(keys.indexOf("42position0") + 1);

      params["42sheet1"].onChange("2");
      expect(atom.placements).toEqual([[placement(0)], [placement(1)]]);
      expect(atom.handleNewPlacements).toHaveBeenCalled();
    });

    it("offers Remove Empty Sheets only when a sheet is empty", () => {
      expect(
        panel(cutLayout([[placement(0)], [placement(1)]]))[0][
          "Remove Empty Sheets"
        ],
      ).toBeUndefined();
      const atom = cutLayout([[placement(0)], []]);
      const [params] = panel(atom);
      params["Remove Empty Sheets"].onClick();
      expect(atom.placements).toEqual([[placement(0)]]);
    });
  });

  it("saves and loads empty manual sheets unchanged", () => {
    const placements = [[placement(0)], [], [placement(1, 5, 6, 180)]];
    const atom = cutLayout(placements);
    atom.placementsVersion = 2;
    vi.spyOn(
      Object.getPrototypeOf(CutLayout.prototype),
      "serialize",
    ).mockReturnValue({ atomType: "Cut Layout" });
    const saved = JSON.parse(JSON.stringify(atom.serialize()));
    expect(saved.placements).toEqual(placements);

    const loaded = cutLayout(saved.placements);
    expect(loaded.getPlacements()).toEqual(placements);
  });

  it("still loads a project saved with one sheet of placements", () => {
    // Older projects saved a flat list for a single sheet.
    const atom = cutLayout([placement(0), placement(1)]);
    expect(atom.getPlacements()).toEqual([[placement(0), placement(1)]]);
  });
});
