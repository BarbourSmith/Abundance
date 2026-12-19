// The Color atom's Custom choice: any colour from a picker, saved as its hex
// value, alongside the named colours.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/color-custom.test.js

import { describe, expect, it } from "vitest";
// Loads Atom before the molecules that extend it
import "../src/prototypes/attachmentpoint.js";
import Color, { CUSTOM_COLOR, customHex } from "../src/molecules/color.js";
import * as util from "../src/worker/util";

const leaf = () => ({
  geometry: "some-shape",
  tags: ["part"],
  color: "#aad7f2",
  plane: util.XYPlane,
});

describe("customHex", () => {
  it("takes #rrggbb colours, in lower case", () => {
    expect(customHex("#12AB9f")).toBe("#12ab9f");
  });

  it("refuses anything else", () => {
    for (const bad of ["red", "#fff", "12ab9f", "#12ab9g", null, undefined]) {
      expect(customHex(bad)).toBeNull();
    }
  });

  it("moves off the colours that mean Glass or Keep Out", () => {
    expect(customHex("#D9544D")).toBe("#d9544c");
    expect(customHex("#e6f3ff")).toBe("#e6f3fe");
  });
});

describe("a Color atom with a custom colour", () => {
  it("gives its geometry that colour, with no keep out tag", async () => {
    const atom = {
      colorOptions: { Default: "#aad7f2" },
      selectedColorIndex: 0,
      customColor: "#123456",
    };
    const input = { geometry: [leaf()], tags: [], plane: util.XYPlane };
    const result = await Color.prototype.compute.call(atom, {
      geometry: input,
    });
    expect(result.geometry[0].color).toBe("#123456");
    expect(result.geometry[0].tags).toEqual(["part"]);
  });

  it("saves and loads it", () => {
    const atom = new Color({});
    atom.customColor = "#123456";
    const saved = atom.serialize();
    expect(saved.selectedColor).toBe(CUSTOM_COLOR);
    expect(saved.customColor).toBe("#123456");

    const loaded = new Color(saved);
    expect(loaded.customColor).toBe("#123456");
    expect(loaded.currentColor()).toBe("#123456");
  });

  it("loads a named colour as before", () => {
    const loaded = new Color({ selectedColor: "Orange" });
    expect(loaded.customColor).toBeNull();
    expect(loaded.currentColor()).toBe("#FFB458");
    expect(loaded.serialize().customColor).toBeUndefined();
  });

  it("falls back to the first colour for a bad saved value", () => {
    const loaded = new Color({
      selectedColor: CUSTOM_COLOR,
      customColor: "not a colour",
    });
    expect(loaded.customColor).toBeNull();
    expect(loaded.currentColor()).toBe("#aad7f2");
  });
});
