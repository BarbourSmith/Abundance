// Results found in the cache must equal the results computed the first time.
// Assemblies and Code atoms find their cached results by hashing their
// inputs, so if a value differs between being computed and being found,
// everything downstream recomputes on the next load. On Maslow_Mini this made
// the first reload after any computation take ~90s instead of ~5s.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/cache-key-stability.test.js
import { beforeAll, describe, expect, it, vi } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import { assembly, difference } from "../src/worker/interaction.ts";
import { rectangle } from "../src/worker/shapes.ts";
import { extrude, move } from "../src/worker/actions.ts";
import { executeCode } from "../src/worker/code.ts";
import * as util from "../src/worker/util.ts";
import Color from "../src/molecules/color.js";

let projectCount = 0;
const newContext = () => ({ project: `cache-key-${Date.now()}-${projectCount++}` });

async function box(size, context) {
  return extrude(await rectangle(size, size, context), size, context);
}

beforeAll(async () => {
  await util.init();
});

describe("Assembly cache keys", () => {
  it("returns the same value from the cache as when it computed it", async () => {
    const context = newContext();
    // A Difference of an assembly is a branch built by actOnLeafs, the case
    // that used to add an empty {} to the assembly's label list.
    const pair = await assembly(
      [await box(10, context), await move(await box(10, context), 5, 0, 0, context)],
      context,
    );
    // Branches from other atoms (and older saves) often have no label list.
    delete pair.nonReplicadSerialized;
    const cut = await difference(pair, await box(4, context), context);
    const inputs = [cut, await move(await box(6, context), 0, 3, 0, context)];

    const computed = await assembly(structuredClone(inputs), context);
    const cached = await assembly(structuredClone(inputs), context);

    expect(JSON.stringify(cached)).toBe(JSON.stringify(computed));
    expect(computed.nonReplicadSerialized).toEqual([]);
  });

  it("finds its cached result when an input's bounding box differs", async () => {
    const context = newContext();
    const inputs = [await box(10, context), await move(await box(10, context), 5, 0, 0, context)];
    const first = await assembly(structuredClone(inputs), context);

    const cut = vi.spyOn(util.geometryProvider, "cut");
    try {
      const shifted = structuredClone(inputs);
      shifted[0].boundingBox = { min: [0, 0, 0], max: [0, 0, 0] };
      const second = await assembly(shifted, context);
      expect(cut).not.toHaveBeenCalled();
      expect(second.geometry.map((g) => g.geometry)).toEqual(
        first.geometry.map((g) => g.geometry),
      );
    } finally {
      cut.mockRestore();
    }
  });
});

describe("stableStringify", () => {
  it("gives the same text whatever order properties were added in", () => {
    const a = { geometry: "id", tags: ["b", "a"], plane: { origin: [0, 0, 0], normal: [0, 0, 1] } };
    const b = { plane: { normal: [0, 0, 1], origin: [0, 0, 0] }, tags: ["b", "a"], geometry: "id" };
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
    expect(util.stableStringify(a)).toBe(util.stableStringify(b));
  });

  it("keeps the order of arrays, and tells different values apart", () => {
    expect(util.stableStringify(["b", "a"])).not.toBe(util.stableStringify(["a", "b"]));
    expect(util.stableStringify({ a: 1 })).not.toBe(util.stableStringify({ a: 2 }));
    expect(util.stableStringify({ a: 1 })).not.toBe(util.stableStringify({ b: 1 }));
  });

  it("treats an undefined property like a missing one, as JSON does", () => {
    expect(util.stableStringify({ a: 1, selection: undefined })).toBe(
      util.stableStringify({ a: 1 }),
    );
  });

  it("leaves out the named properties at any depth", () => {
    const withBoxes = {
      geometry: [{ geometry: "id", boundingBox: { min: [0, 0, 0], max: [1, 1, 1] } }],
      boundingBox: { min: [0, 0, 0], max: [1, 1, 1] },
    };
    expect(util.stableStringify(withBoxes, ["boundingBox"])).toBe(
      util.stableStringify({ geometry: [{ geometry: "id" }] }),
    );
  });
});

// A part can reach an atom with its properties in a different order from one
// load to the next. A TypeScript Code atom's result has `selection: undefined`
// when it is computed and no `selection` at all when it is read back from the
// cache, so an edge-select Input's `{ ...part, selection }` leaves the picks
// in a different place. Keys built from JSON.stringify then changed, the atom
// downstream ran again under new shape ids, and so did everything after it:
// on a large project that redid a 63 s fuse on every reload.
describe("cache keys and property order", () => {
  /** What a select Input does to the part wired into it. */
  const withPicks = (leaf) => ({
    ...leaf,
    selection: { ...(leaf.selection || {}), edges: [0] },
  });
  const MAKE = `function run(size) { return replicad.makeBaseBox(size, size, size); }`;
  const USE = `function run(part) { return part.geometry.clone().translate(0, 0, 5); }`;
  const LEGACY_USE = `//Inputs:[Shape];\nreturn await Move(Shape, 0, 0, 5);`;
  const ids = (result) => util.flattenAssembly(result).map((leaf) => leaf.geometry);

  /** The same part twice: as it was computed, and as found in the cache. */
  async function computedAndCached(context) {
    const computed = await executeCode(MAKE, { size: 10 }, context, 1, "MM", "make");
    const cached = await executeCode(MAKE, { size: 10 }, context, 1, "MM", "make");
    const pair = [withPicks(computed), withPicks(cached)];
    // The same part, with its properties in a different order.
    expect(pair[1]).toEqual(pair[0]);
    expect(JSON.stringify(pair[1])).not.toBe(JSON.stringify(pair[0]));
    return pair;
  }

  it("a TypeScript Code atom finds its result for a part computed or found in the cache", async () => {
    const context = newContext();
    const [fresh, stored] = await computedAndCached(context);
    const endBatch = vi.spyOn(util.geometryProvider, "endBatchOperation");
    try {
      const first = await executeCode(USE, { part: fresh }, context, 1, "MM", "use");
      const second = await executeCode(USE, { part: stored }, context, 1, "MM", "use");
      expect(ids(second)).toEqual(ids(first));
      // A batch is only ended after computing: the second run found the first's result.
      expect(endBatch).toHaveBeenCalledTimes(1);
    } finally {
      endBatch.mockRestore();
    }
  });

  it("a legacy Code atom does too", async () => {
    const context = newContext();
    const [fresh, stored] = await computedAndCached(context);
    const endBatch = vi.spyOn(util.geometryProvider, "endBatchOperation");
    try {
      const first = await executeCode(LEGACY_USE, { Shape: fresh }, context, 0, "MM", "legacy");
      const second = await executeCode(LEGACY_USE, { Shape: stored }, context, 0, "MM", "legacy");
      expect(ids(second)).toEqual(ids(first));
      expect(endBatch).toHaveBeenCalledTimes(1);
    } finally {
      endBatch.mockRestore();
    }
  });

  it("an Assembly does too", async () => {
    const context = newContext();
    const [fresh, stored] = await computedAndCached(context);
    const other = await move(await box(10, context), 5, 0, 0, context);
    const first = await assembly([fresh, structuredClone(other)], context);
    const cut = vi.spyOn(util.geometryProvider, "cut");
    try {
      const second = await assembly([stored, structuredClone(other)], context);
      expect(cut).not.toHaveBeenCalled();
      expect(ids(second)).toEqual(ids(first));
    } finally {
      cut.mockRestore();
    }
  });
});

describe("a cached Assembly", () => {
  it("is returned without loading its inputs' shapes to measure them", async () => {
    const context = newContext();
    // Neither part comes with a bounding box, so computing the assembly has
    // to load both to measure them. Finding it in the cache must not.
    const inputs = [await box(10, context), await move(await box(10, context), 5, 0, 0, context)];
    expect(inputs.map((leaf) => leaf.boundingBox)).toEqual([undefined, undefined]);
    const first = await assembly(structuredClone(inputs), context);

    const get = vi.spyOn(util.geometryProvider, "get");
    try {
      const second = await assembly(structuredClone(inputs), context);
      expect(get).not.toHaveBeenCalled();
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    } finally {
      get.mockRestore();
    }
  });
});

describe("collectNonReplicadSerialized", () => {
  it("drops empty entries and keeps single items", () => {
    const label = { type: "Label", text: "a" };
    expect(
      util.collectNonReplicadSerialized([
        { nonReplicadSerialized: [{}, label] },
        { nonReplicadSerialized: {} },
        { nonReplicadSerialized: label },
        {},
      ]),
    ).toEqual([label, label]);
  });
});

describe("Color", () => {
  it("adds the keepout tag without changing its input", async () => {
    const leaf = {
      geometry: "some-shape",
      tags: ["part"],
      color: "#aad7f2",
      plane: util.XYPlane,
    };
    const input = { geometry: [leaf], tags: [], plane: util.XYPlane };
    const atom = { colorOptions: { Red: "#D9544D" }, selectedColorIndex: 0 };

    const result = await Color.prototype.compute.call(atom, { geometry: input });

    expect(result.geometry[0].tags).toEqual(["part", "keepout"]);
    expect(leaf.tags).toEqual(["part"]);
  });
});
