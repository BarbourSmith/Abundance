// How a part is drawn apart from its colour (src/js/materials.js): set by
// the Color atom's Material and by the Keep Out atom, or, in projects from
// before those, by the Color atom's "Glass" and "Keep Out" colours.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/materials.test.js

import { describe, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import {
  GLASS_COLOR,
  KEEP_OUT_COLOR,
  displayMaterialOf,
} from "../src/js/materials.js";
import KeepOut from "../src/molecules/keepout.js";
import Color, { LEGACY_COLORS } from "../src/molecules/color.js";
import { comparisonGeometry } from "../src/js/versionComparison.js";
import * as util from "../src/worker/util";

const part = (extra = {}) => ({
  geometry: "some-shape",
  tags: ["part"],
  color: "#aad7f2",
  plane: util.XYPlane,
  ...extra,
});

describe("displayMaterialOf", () => {
  it("is default for a plain part", () => {
    expect(displayMaterialOf(part())).toBe("default");
    expect(displayMaterialOf(undefined)).toBe("default");
  });

  it("reads the saved material", () => {
    expect(displayMaterialOf(part({ metadata: { material: "metal" } }))).toBe(
      "metal",
    );
    expect(displayMaterialOf(part({ metadata: { material: "glass" } }))).toBe(
      "glass",
    );
    expect(displayMaterialOf(part({ metadata: { material: "chrome" } }))).toBe(
      "default",
    );
  });

  it("makes anything tagged keepout a keep out, whatever its colour", () => {
    const p = part({
      tags: ["keepout"],
      color: "#00ff00",
      metadata: { material: "glass" },
    });
    expect(displayMaterialOf(p)).toBe("keepout");
  });

  it("still reads older projects' colours", () => {
    expect(displayMaterialOf(part({ color: GLASS_COLOR }))).toBe("glass");
    expect(displayMaterialOf(part({ color: "#e6f3ff" }))).toBe("glass");
    expect(displayMaterialOf(part({ color: KEEP_OUT_COLOR, tags: [] }))).toBe(
      "keepout",
    );
  });
});

describe("the Keep Out atom", () => {
  it("tags every part and colours it keep-out red", async () => {
    const leaf = part();
    const input = {
      geometry: [leaf, part({ tags: [] })],
      tags: [],
      plane: util.XYPlane,
    };
    const result = await KeepOut.prototype.compute.call(
      {},
      { geometry: input },
    );
    for (const child of result.geometry) {
      expect(child.tags).toContain("keepout");
      expect(child.color).toBe(KEEP_OUT_COLOR);
      expect(displayMaterialOf(child)).toBe("keepout");
    }
    // Upstream's own value is left alone
    expect(leaf.tags).toEqual(["part"]);
  });

  it("stays a keep out under a later Color atom", async () => {
    const input = { geometry: [part()], tags: [], plane: util.XYPlane };
    const kept = await KeepOut.prototype.compute.call({}, { geometry: input });
    const recolored = await Color.prototype.compute.call(
      {
        colorOptions: { Red: "#fc1010" },
        selectedColorIndex: 0,
        material: "glass",
      },
      { geometry: kept },
    );
    expect(recolored.geometry[0].color).toBe("#fc1010");
    expect(displayMaterialOf(recolored.geometry[0])).toBe("keepout");
  });
});

describe("the Color atom's Material", () => {
  const compute = (atom, leaf) =>
    Color.prototype.compute.call(
      { colorOptions: { Default: "#aad7f2" }, selectedColorIndex: 0, ...atom },
      { geometry: { geometry: [leaf], tags: [], plane: util.XYPlane } },
    );

  it("puts the material on each part", async () => {
    const result = await compute({ material: "metal" }, part());
    expect(result.geometry[0].metadata.material).toBe("metal");
    expect(displayMaterialOf(result.geometry[0])).toBe("metal");
  });

  it("replaces one given earlier, and Default clears it", async () => {
    const metal = part({ metadata: { material: "metal", other: 1 } });
    const glass = await compute({ material: "glass" }, metal);
    expect(glass.geometry[0].metadata).toEqual({ material: "glass", other: 1 });
    const plain = await compute({ material: "default" }, metal);
    expect(plain.geometry[0].metadata).toEqual({ other: 1 });
    expect(metal.metadata.material).toBe("metal");
  });

  it("is saved by name, and left out when Default", () => {
    const atom = new Color({});
    expect(atom.serialize().material).toBeUndefined();
    atom.material = "metal";
    const saved = atom.serialize();
    expect(saved.material).toBe("metal");
    expect(new Color(saved).material).toBe("metal");
    expect(new Color({ ...saved, material: "chrome" }).material).toBe(
      "default",
    );
  });

  it("offers the old Glass and Keep Out colours only to an atom set to one", () => {
    const listOf = (atom) =>
      Object.values(atom.createInputParams()).find((p) => p.label === "Color")
        .options;
    const fresh = listOf(new Color({}));
    for (const old of LEGACY_COLORS) expect(fresh).not.toContain(old);
    expect(fresh).toContain("Custom");

    const oldGlass = new Color({ selectedColor: "Glass" });
    expect(listOf(oldGlass)).toContain("Glass");
    expect(oldGlass.currentColor()).toBe(GLASS_COLOR);
  });

  it("keeps an old Keep Out colour a keep out", async () => {
    const result = await compute(
      {
        colorOptions: { "Keep Out": KEEP_OUT_COLOR },
        selectedColorIndex: 0,
      },
      part(),
    );
    expect(result.geometry[0].tags).toContain("keepout");
  });
});

describe("a version comparison", () => {
  it("draws parts in its own colours, not their materials", () => {
    const glass = part({ metadata: { material: "glass" } });
    const shown = comparisonGeometry(
      { added: [glass], removed: [], unchanged: [] },
      { added: true, removed: true, unchanged: true },
    );
    expect(displayMaterialOf(shown.geometry[0])).toBe("default");
  });
});
