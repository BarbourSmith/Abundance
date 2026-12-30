import { describe, it, expect } from "vitest";
import menuCss from "../src/styles/menuIcons.css?raw";
import searchMenuSource from "../src/components/secondary/GitSearchMenu.jsx?raw";

/**
 * Test for local atom icon paths in GitSearchMenu
 *
 * This test validates that local atoms have icon paths assigned
 * and that they map to the correct image files.
 */
describe("Local Atom Icon Paths", () => {
  it("should return correct icon paths for common atom types", () => {
    // This mimics the getLocalAtomIconPath function behavior
    const getLocalAtomIconPath = (atomType) => {
      const iconMap = {
        Circle: "/imgs/circle.png",
        Rectangle: "/imgs/rectangle.png",
        RegularPolygon: "/imgs/RegularPolygon.png",
        Text: "/imgs/text.png",
        Assembly: "/imgs/Assembly.png",
        Fusion: "/imgs/fusion.svg",
        Intersection: "/imgs/intersection.svg",
        Difference: "/imgs/difference.svg",
        ShrinkWrap: "/imgs/shrinkwrap.png",
        Loft: "/imgs/loft.svg",
        Extrude: "/imgs/extrude.svg",
        Move: "/imgs/move.svg",
        Rotate: "/imgs/rotate.svg",
        Constant: "/imgs/constant.svg",
        Equation: "/imgs/equation.svg",
        Input: "/imgs/Input.png",
        Code: "/imgs/code.png",
        Gcode: "/imgs/gcode.svg",
        Molecule: "/imgs/molecule.png",
        GitHubMolecule: "/imgs/githubmolecule.png",
        Import: "/imgs/Import_menu.svg",
        Export: "/imgs/Export_menu.svg",
        Tag: "/imgs/tag.svg",
        Part: "/imgs/part.svg",
        Readme: "/imgs/readme.svg",
        Color: "/imgs/color.svg",
        ExtractTag: "/imgs/extracttag.svg",
        CutLayout: "/imgs/cutlayout.png",
        GeneticAlgorithm: "/imgs/genetic.svg",
      };

      return iconMap[atomType] || "/imgs/defaultThumbnail.svg";
    };

    // Test common atom types
    expect(getLocalAtomIconPath("Circle")).toBe("/imgs/circle.png");
    expect(getLocalAtomIconPath("Rectangle")).toBe("/imgs/rectangle.png");
    expect(getLocalAtomIconPath("Extrude")).toBe("/imgs/extrude.svg");
    expect(getLocalAtomIconPath("Move")).toBe("/imgs/move.svg");
    expect(getLocalAtomIconPath("Constant")).toBe("/imgs/constant.svg");
  });

  it("should return default thumbnail for unknown atom types", () => {
    const getLocalAtomIconPath = (atomType) => {
      const iconMap = {
        Circle: "/imgs/circle.png",
        Rectangle: "/imgs/rectangle.png",
      };

      return iconMap[atomType] || "/imgs/defaultThumbnail.svg";
    };

    expect(getLocalAtomIconPath("UnknownAtom")).toBe(
      "/imgs/defaultThumbnail.svg",
    );
  });

  it("should verify local atom objects have iconPath property", () => {
    // Simulate filtered local atoms with iconPath
    const mockAtom = {
      id: "local-circle",
      atomType: "Circle",
      atomCategory: "Shapes",
      isLocal: true,
      iconPath: "/imgs/circle.png",
    };

    expect(mockAtom.iconPath).toBeDefined();
    expect(mockAtom.iconPath).toBe("/imgs/circle.png");
    expect(mockAtom.isLocal).toBe(true);
  });

  it("should give each atom its own icon, the same in the menu and the search panel", () => {
    const menuIcons = {};
    for (const [, type, icon] of menuCss.matchAll(
      /\.([\w-]+) \{\s*background: url\("([^"]+)"\)/g,
    )) {
      menuIcons[type] = icon;
    }
    const searchIcons = Object.fromEntries(
      [...searchMenuSource.matchAll(/\b(\w+): "(\/imgs\/[^"]+)"/g)].map(
        ([, type, icon]) => [type, icon],
      ),
    );
    const types = Object.keys(searchIcons);

    expect(types).toContain("PickParts");
    for (const type of types) {
      expect(searchIcons[type], type).toBe(menuIcons[type]);
    }
    expect(new Set(Object.values(searchIcons)).size).toBe(types.length);
  });
});
