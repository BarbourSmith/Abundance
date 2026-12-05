import { describe, it, expect } from "vitest";
import records from "./fixtures/molecule-catalog.json";
import libraryNotes from "../src/agent/moleculeLibrary.notes.json";
import {
  tokenize,
  stem,
  editDistance,
  createIndex,
  search,
  buildCatalog,
  searchCatalog,
  mostUsed,
  longestWord,
  highlightParts,
} from "../src/js/moleculeSearch.js";

/**
 * The molecule search menu matches in the browser, against the list of
 * public projects. The fixture is every public molecule that another project
 * uses (as listed on 2026-12-03, with only the fields the search reads),
 * plus made-up projects, under owners with an underscore, for the cases the
 * real ones don't cover.
 */
const catalog = buildCatalog(records, { notes: libraryNotes });
const repo = (result) => `${result.doc.owner}/${result.doc.name}`;
const find = (query, options) => searchCatalog(catalog, query, options);
const found = (query, options) => find(query, options).results.map(repo);

describe("tokenize", () => {
  it("splits names the same way whatever separates their words", () => {
    expect(tokenize("RotatePattern")).toEqual(["rotate", "pattern"]);
    expect(tokenize("Rotate-Pattern")).toEqual(["rotate", "pattern"]);
    expect(tokenize("rotate_pattern")).toEqual(["rotate", "pattern"]);
    expect(tokenize("crv.MeshUnroll")).toEqual(["crv", "mesh", "unroll"]);
  });

  it("keeps sizes whole and drops accents and punctuation", () => {
    expect(tokenize("M3-Bolt")).toEqual(["m3", "bolt"]);
    expect(tokenize("#6 wood screw")).toEqual(["6", "wood", "screw"]);
    expect(tokenize("Étagère 35mm")).toEqual(["etagere", "35mm"]);
    expect(tokenize("")).toEqual([]);
    expect(tokenize(undefined)).toEqual([]);
  });
});

describe("stem", () => {
  it.each([
    ["bolts", "bolt"],
    ["bearings", "bearing"],
    ["mirrored", "mirroring"],
    ["holes", "hole"],
    ["slotted", "slots"],
    ["assemblies", "assembly"],
    ["unrolling", "unroll"],
    ["edges", "edge"],
  ])("gives %s and %s the same stem", (a, b) => {
    expect(stem(a)).toBe(stem(b));
  });

  it("leaves sizes and short words alone", () => {
    expect(stem("m3s")).toBe("m3s");
    expect(stem("nut")).toBe("nut");
    expect(stem("ring")).toBe("ring");
  });

  it("keeps different words apart", () => {
    expect(stem("bolt")).not.toBe(stem("boat"));
    expect(stem("flatten")).not.toBe(stem("flat"));
  });
});

describe("editDistance", () => {
  it("counts swapped neighbours as one edit", () => {
    expect(editDistance("beraing", "bearing", 2)).toBe(1);
    expect(editDistance("rectangel", "rectangle", 2)).toBe(1);
    expect(editDistance("trapazoid", "trapezoid", 2)).toBe(1);
  });

  it("stops counting past the limit", () => {
    expect(editDistance("bolt", "bracket", 1)).toBe(2);
    expect(editDistance("gear", "bearing", 1)).toBe(2);
  });
});

describe("buildCatalog", () => {
  const row = (key, from = catalog) =>
    from.docs.find((doc) => doc.key === key.toLowerCase());

  it("folds forks into the project they copy, through any number of forks", () => {
    expect(row("example_fork/Rounded_Rectangle")).toBeUndefined();
    expect(row("second_fork/Rounded_Rectangle")).toBeUndefined();
    expect(row("BarbourSmith/Rounded_Rectangle").copies).toBe(2);
  });

  it("gives the original the best usage tier of its copies", () => {
    expect(row("example_fork/HalfLap")).toBeUndefined();
    expect(row("tristan-huber/HalfLap").tier).toBe(2);
  });

  it("keeps a fork whose original isn't listed", () => {
    expect(row("example_fork/Orphan_Bracket")).toBeDefined();
  });

  it("folds -copy duplicates into the owner's original, if it is listed", () => {
    expect(row("example_maker/Garden_Bench").copies).toBe(2);
    expect(row("example_maker/Garden_Bench-copy")).toBeUndefined();
    expect(row("example_maker/Garden_Bench-copy-finished")).toBeUndefined();
    expect(row("example_maker/Lone_Shelf-copy")).toBeDefined();
  });

  it("lists the current user's own copies beside the original", () => {
    const theirs = buildCatalog(records, { currentUser: "Example_Fork" });
    expect(row("example_fork/M3-Bolt", theirs).copyOf).toBe(
      "barboursmith/m3-bolt",
    );
    expect(row("BarbourSmith/M3-Bolt", theirs).copies).toBe(0);
    expect(row("second_fork/Rounded_Rectangle", theirs)).toBeUndefined();
  });

  it("hands back the record it was given, untouched", () => {
    const record = records.find((r) => r.repoName === "Rounded_Rectangle");
    const before = JSON.stringify(record);
    expect(row("BarbourSmith/Rounded_Rectangle").record).toBe(record);
    expect(JSON.stringify(record)).toBe(before);
  });

  it("skips records without an owner or a name", () => {
    const small = buildCatalog([
      null,
      {},
      { owner: "a" },
      { owner: "a", repoName: "Thing" },
    ]);
    expect(small.docs.map((doc) => doc.key)).toEqual(["a/thing"]);
  });
});

describe("searchCatalog", () => {
  // [query, the molecules that would answer it]. One of them has to be in
  // the first three results.
  const SEARCHES = [
    // Several words, whatever the name puts between them
    ["linear pattern", ["alzatin/Linear-Pattern", "BarbourSmith/Linear-Pattern"]],
    ["rounded rectangle", ["BarbourSmith/Rounded_Rectangle"]],
    ["rectangle rounded", ["BarbourSmith/Rectangle-Rounded"]],
    ["m3 bolt", ["BarbourSmith/M3-Bolt"]],
    ["m8 bolt", ["BarbourSmith/M8-Bolt"]],
    ["m3 nut", ["BarbourSmith/M3-Locknut_"]],
    ["rotate pattern", ["BarbourSmith/RotatePattern"]],
    ["radial pattern", ["alzatin/Radial-Pattern"]],
    ["wood screw", ["BarbourSmith/-6-Wood-Screw", "alzatin/Wood-screw-"]],
    ["#6 wood screw", ["BarbourSmith/-6-Wood-Screw"]],
    ["hex bolt", ["BarbourSmith/14-20-Hex-Bolt"]],
    ["u bolt", ["BarbourSmith/5_Inch_U-Bolt", "BarbourSmith/Home_Depot_U_Bolt"]],
    ["t nut", ["BarbourSmith/12-20-T-Nut-", "BarbourSmith/3D_Printed_T-Nut"]],
    ["center xy", ["BarbourSmith/Center_XY"]],
    ["cross section", ["BarbourSmith/Cross-Section"]],
    ["2d slice", ["BarbourSmith/2D_Slice", "BarbourSmith/Slice_2D_2.0"]],
    ["offset 2d", ["BarbourSmith/Offset_2D"]],
    ["twist extrude", ["BarbourSmith/Twist_Extrude"]],
    ["concentric circles", ["BarbourSmith/Concentric_Circles"]],
    ["bounding box label", ["BarbourSmith/Label_Bounding_Box"]],
    ["involute gear", ["BarbourSmith/Involute_Gear"]],
    ["plywood sheet", ["BarbourSmith/Plywood-Sheet"]],
    ["fillet vertical edges", ["BarbourSmith/Filet_Vertical_Edges"]],
    ["fillet selected edges", ["tristan-huber/selected.Fillet"]],
    ["puzzle joint", ["tristan-huber/puzzle_joint"]],
    ["dog bone", ["tristan-huber/dogbone_joint"]],
    ["half lap", ["tristan-huber/HalfLap"]],
    ["door handle", ["BarbourSmith/Door-Pull", "example_maker/Door_handle"]],
    ["makita router", ["BarbourSmith/Makita-Router"]],
    ["person for scale", ["BarbourSmith/Person-For-Scale"]],
    ["wire between points", ["BarbourSmith/Wire_Between_Points"]],
    ["mesh unroll", ["tristan-huber/crv.MeshUnroll"]],
    // One word
    ["bolt", ["BarbourSmith/M3-Bolt", "BarbourSmith/M8-Bolt"]],
    ["mirror", ["alzatin/Mirror", "tristan-huber/util.Mirror"]],
    ["scale", ["BarbourSmith/Scale"]],
    ["sphere", ["alzatin/Sphere"]],
    ["hinge", ["example_maker/Folding_Frame_Parts_hinge", "example_maker/2x4-Hinge"]],
    ["chamfer", ["BarbourSmith/Chamfer", "BarbourSmith/selected.Chamfer"]],
    ["pulley", ["BarbourSmith/2GT_Pulley"]],
    ["servo", ["BarbourSmith/9G-Servo", "BarbourSmith/24_volt_servo"]],
    ["2x4", ["example_maker/2_by_4_lumber", "example_maker/2x4-Hinge"]],
    // Another form of the word, or run together, or misspelled
    ["bearings", ["BarbourSmith/30mm_Bearing", "BarbourSmith/35mm_bearing"]],
    ["bolts", ["BarbourSmith/M3-Bolt", "BarbourSmith/M8-Bolt"]],
    ["gears", ["BarbourSmith/Involute_Gear", "BarbourSmith/2D-Rounded-Gear"]],
    ["mirroring", ["alzatin/Mirror", "tristan-huber/util.Mirror"]],
    ["locknut", ["BarbourSmith/M3-Locknut_"]],
    ["lock nut", ["BarbourSmith/M3-Locknut_"]],
    ["tnut", ["BarbourSmith/12-20-T-Nut-", "BarbourSmith/3D_Printed_T-Nut"]],
    ["ubolt", ["BarbourSmith/5_Inch_U-Bolt", "BarbourSmith/Home_Depot_U_Bolt"]],
    ["dogbone joint", ["tristan-huber/dogbone_joint"]],
    ["rectangel rounded", ["BarbourSmith/Rounded_Rectangle", "BarbourSmith/Rectangle-Rounded"]],
    ["beraing", ["BarbourSmith/30mm_Bearing", "BarbourSmith/35mm_bearing"]],
    ["trapazoid", ["BarbourSmith/Trapezoid", "alzatin/Isosceles_Trapezoid"]],
    ["filet", ["BarbourSmith/Fillet-", "tristan-huber/selected.Fillet"]],
    // A different word from the author's
    ["flatten", ["tristan-huber/crv.Unroll", "tristan-huber/crv.MeshUnroll"]],
    ["unfold", ["tristan-huber/crv.Unroll", "tristan-huber/crv.MeshUnroll"]],
    ["circular pattern", ["BarbourSmith/RotatePattern", "alzatin/Radial-Pattern"]],
    ["polar array", ["BarbourSmith/RotatePattern", "alzatin/Radial-Pattern"]],
    ["array", ["alzatin/Linear-Pattern", "BarbourSmith/RotatePattern"]],
    ["bevel", ["BarbourSmith/Chamfer", "BarbourSmith/selected.Chamfer"]],
    ["cable", ["BarbourSmith/Wire_Between_Points"]],
    ["stepper", ["BarbourSmith/Maslow_Motor", "BarbourSmith/9G-Servo"]],
    ["round edges", ["BarbourSmith/Fillet-", "tristan-huber/selected.Fillet", "BarbourSmith/Filet_Vertical_Edges"]],
  ];

  it.each(SEARCHES)('finds what "%s" is after', (query, answers) => {
    const position = found(query).findIndex((name) => answers.includes(name));
    expect(position, `"${query}" gave ${found(query).slice(0, 5)}`).not.toBe(-1);
    expect(position, `"${query}" gave ${found(query).slice(0, 5)}`).toBeLessThan(3);
  });

  it("only names molecules that are in the fixture", () => {
    const listed = new Set(catalog.docs.map((doc) => `${doc.owner}/${doc.name}`));
    const missing = SEARCHES.flatMap(([, answers]) => answers).filter(
      (name) => !listed.has(name),
    );
    expect(missing).toEqual([]);
  });

  it("puts a name match above a mention in a description", () => {
    const results = found("bolt");
    expect(results.indexOf("BarbourSmith/M3-Bolt")).toBeLessThan(
      results.indexOf("example_maker/Boat_Frame_Corner"),
    );
    expect(results).toContain("example_maker/Boat_Frame_Corner");
  });

  it("puts the molecule more projects use first", () => {
    expect(found("rectangle")[0]).toBe("BarbourSmith/Rounded_Rectangle");
    expect(found("pattern").slice(0, 2).sort()).toEqual([
      "BarbourSmith/RotatePattern",
      "alzatin/Linear-Pattern",
    ]);
  });

  it("doesn't match a short word inside another", () => {
    expect(found("m3")).not.toContain("example_maker/Camper_WKM3");
  });

  it("doesn't match from the middle of one word into the next", () => {
    // "twisT_EXTrude" has "text" in it.
    expect(found("text")).not.toContain("BarbourSmith/Twist_Extrude");
    expect(found("text")).toContain("example_maker/Sign_Maker");
  });

  it("corrects only a word that finds nothing", () => {
    // "bolt" is one letter from "boat", but it is a word the catalog knows.
    expect(found("bolt", { limit: 500 })).not.toContain("example_maker/Row_Boat");
    expect(found("boat")).toContain("example_maker/Row_Boat");
  });

  it("ranks a synonym's matches below the word typed", () => {
    const results = found("screw", { limit: 500 });
    const firstBolt = results.indexOf("BarbourSmith/M3-Bolt");
    expect(firstBolt).toBeGreaterThan(0);
    for (const name of results.slice(0, firstBolt)) {
      expect(name.toLowerCase()).toContain("screw");
    }
  });

  it("follows a one-way synonym in one direction only", () => {
    expect(found("round edges")[0].toLowerCase()).toMatch(/fil+et/);
    expect(found("fillet", { limit: 500 })).not.toContain(
      "BarbourSmith/Rounded_Rectangle",
    );
  });

  it("doesn't require the little words", () => {
    expect(found("stand for a phone")[0]).toBe("example_maker/Phone_Stand");
    expect(find("stand for a phone").partial).toBe(false);
  });

  it("finds a molecule by the hand-written notes about it", () => {
    const hits = find("circular").results;
    expect(repo(hits[0])).toBe("BarbourSmith/RotatePattern");
    expect(hits[0].needles).toContain("circular");
  });

  it("finds a molecule by the name of one of its inputs", () => {
    expect(found("tilt")).toEqual(["example_maker/Phone_Stand"]);
  });

  it("offers the closest matches when nothing has every word", () => {
    const { results, partial } = find("countersunk m3 bolt");
    expect(partial).toBe(true);
    expect(repo(results[0])).toBe("BarbourSmith/M3-Bolt");
  });

  it("returns nothing for a word that is nowhere", () => {
    expect(find("zzqqxxyy")).toEqual({ results: [], total: 0, partial: false });
    expect(find("   ")).toEqual({ results: [], total: 0, partial: false });
  });

  it("puts a well-used molecule first when its name is the query", () => {
    for (const name of ["Scale", "Width", "Cone", "Sphere", "Mirror"]) {
      expect(found(name)[0].split("/")[1]).toBe(name);
    }
  });

  it("doesn't put untouched projects named like the query first", () => {
    expect(found("chair")[0]).toBe("example_maker/Adirondack_Chair");
    expect(found("box")[0]).toBe("BarbourSmith/Label_Bounding_Box");
    expect(found("chair")).toContain("first_timer_a/chair");
  });

  it("matches the start of a word, for results while typing", () => {
    expect(found("rounded rect")[0]).toBe("BarbourSmith/Rounded_Rectangle");
    expect(found("invol")[0]).toBe("BarbourSmith/Involute_Gear");
    expect(found("tnu").length).toBeGreaterThan(0);
  });

  it("matches a lone letter as a whole word, except on its own", () => {
    // "t nut" must not take every word starting with t for the "t".
    for (const name of found("t nut")) expect(name.toLowerCase()).toContain("nut");
    for (const name of found("r").slice(0, 5)) {
      expect(tokenize(name.split("/")[1]).some((w) => w.startsWith("r"))).toBe(true);
    }
  });

  it("limits the results and says how many there were", () => {
    const { results, total } = find("a", { limit: 4 });
    expect(results).toHaveLength(4);
    expect(total).toBeGreaterThan(4);
  });

  it("says which words to highlight", () => {
    const [first] = find("bearings").results;
    expect(first.needles).toEqual(["bearing"]);
    const [typo] = find("beraing").results;
    expect(typo.needles).toEqual(["bearing"]);
    const [typing] = find("invol").results;
    expect(typing.needles).toEqual(["invol"]);
  });
});

describe("search", () => {
  const atoms = createIndex(
    ["Rectangle", "RegularPolygon", "Readme", "ShrinkWrap", "CutLayout", "Add-BOM-Tag", "Difference", "Fusion"].map(
      (name) => ({ name, trusted: true }),
    ),
  );
  const names = (query, options) =>
    search(atoms, query, { allowPartial: false, ...options }).results.map(
      (result) => result.doc.name,
    );

  it("searches any list of named things, such as the built-in atoms", () => {
    expect(names("re")).toEqual(["Readme", "Rectangle", "RegularPolygon"]);
    expect(names("shrink wrap")).toEqual(["ShrinkWrap"]);
    expect(names("cut layout")).toEqual(["CutLayout"]);
    expect(names("bom")).toEqual(["Add-BOM-Tag"]);
    expect(names("polygon")).toEqual(["RegularPolygon"]);
  });

  it("uses the synonyms there too", () => {
    expect(names("subtract")).toEqual(["Difference"]);
    expect(names("union")).toEqual(["Fusion"]);
  });

  it("can refuse matches that lack one of the words", () => {
    expect(names("rectangle hinge")).toEqual([]);
    expect(names("rectangle hinge", { allowPartial: true })).toEqual(["Rectangle"]);
  });
});

describe("mostUsed", () => {
  it("lists the molecules other projects use, most used first", () => {
    const top = mostUsed(catalog, 12);
    expect(top).toHaveLength(12);
    expect(top.slice(0, 2).map((doc) => doc.name).sort()).toEqual([
      "Rounded_Rectangle",
      "selected.EdgesByShape",
    ]);
    const tiers = top.map((doc) => doc.tier);
    expect(tiers).toEqual([...tiers].sort((a, b) => b - a));
    expect(Math.min(...tiers)).toBeGreaterThanOrEqual(2);
  });

  it("leaves out the current user's own copies", () => {
    const theirs = buildCatalog(records, { currentUser: "example_fork" });
    const names = mostUsed(theirs, 500).map((doc) => doc.key);
    expect(names).not.toContain("example_fork/halflap");
    expect(names).toContain("barboursmith/rounded_rectangle");
  });
});

describe("longestWord", () => {
  it("picks the word that narrows a search service query the most", () => {
    expect(longestWord("m3 bolt")).toBe("bolt");
    expect(longestWord("#6 Wood-Screw")).toBe("screw");
    expect(longestWord("  ")).toBe("");
  });
});

describe("highlightParts", () => {
  const marked = (text, needles, options) =>
    highlightParts(text, needles, options)
      .map((part) => (part.hit ? `[${part.text}]` : part.text))
      .join("");

  it("marks the matched words, whatever their case", () => {
    expect(marked("Rounded_Rectangle", ["rounded", "rectangle"], { anywhere: true })).toBe(
      "[Rounded]_[Rectangle]",
    );
    expect(marked("An M3 bolt which cuts", ["m3", "bolt"])).toBe(
      "An [M3] [bolt] which cuts",
    );
  });

  it("marks inside a word only when asked to", () => {
    expect(marked("M3-Locknut_", ["nut"], { anywhere: true })).toBe("M3-Lock[nut]_");
    expect(marked("ten minutes", ["nut"])).toBe("ten minutes");
    expect(marked("RotatePattern", ["pattern"])).toBe("Rotate[Pattern]");
  });

  it("returns the text whole when nothing matched", () => {
    expect(highlightParts("Plain", [])).toEqual([{ text: "Plain", hit: false }]);
    expect(highlightParts("Plain", ["zzz"])).toEqual([{ text: "Plain", hit: false }]);
    expect(highlightParts("", ["a"])).toEqual([]);
  });
});
