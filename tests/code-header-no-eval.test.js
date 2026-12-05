/**
 * Code atom headers are read on the main thread when any project opens,
 * including other people's projects and library molecules. They must be
 * parsed as plain data and never run as code.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/code-header-no-eval.test.js
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { parseLiteral } from "../src/molecules/utils/parse-literal.js";
import { parseCodeHeader } from "../src/molecules/utils/code-header-parser.js";

describe("parseLiteral", () => {
  it("parses plain data", () => {
    expect(parseLiteral("[1, -2.5, +3, .5, 1e3, 0x10, 1_000]")).toEqual([
      1, -2.5, 3, 0.5, 1000, 16, 1000,
    ]);
    expect(parseLiteral(`["a", 'b', \`c\`, "x]\\n\\u0041"]`)).toEqual([
      "a",
      "b",
      "c",
      "x]\nA",
    ]);
    expect(parseLiteral("[true, false, null, undefined]")).toEqual([
      true,
      false,
      null,
      undefined,
    ]);
    expect(
      parseLiteral(`[
        {inputName: "shape", type: "geometry", defaultValue: null}, // note
        {'inputName': "dist", "type": "number", defaultValue: [0, 0],},
        /* trailing comma */
      ];`),
    ).toEqual([
      { inputName: "shape", type: "geometry", defaultValue: null },
      { inputName: "dist", type: "number", defaultValue: [0, 0] },
    ]);
    expect(parseLiteral("([1, 2])")).toEqual([1, 2]);
    expect(parseLiteral("-Infinity")).toBe(-Infinity);
  });

  it("keeps a __proto__ key as data", () => {
    const value = parseLiteral(`{"__proto__": {"polluted": 1}}`);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.keys(value)).toEqual(["__proto__"]);
    expect({}.polluted).toBeUndefined();
  });

  it.each([
    "alert(1)",
    "[fetch('https://evil.example')]",
    "[(() => 1)()]",
    "[window]",
    "[localStorage.getItem('gh_access_token')]",
    "[1 + 1]",
    "[...[1]]",
    "[`${1}`]",
    "[{get a() { return 1; }}]",
    "[{[k]: 1}]",
    "[1, 2]); alert(1); ([",
    "[1,,2]",
    "[1] [0]",
    "[new Image()]",
  ])("rejects %s", (text) => {
    expect(() => parseLiteral(text)).toThrow();
  });
});

describe("Code atom headers never run", () => {
  let top;

  beforeEach(() => {
    globalThis.__headerRan = false;
    const canvas = document.createElement("canvas");
    GlobalVariables.canvas = { current: canvas };
    GlobalVariables.c = canvas.getContext("2d");
    GlobalVariables.writeToDisplay = () => {};
    top = new Molecule({
      x: 0.5,
      y: 0.5,
      parent: null,
      uniqueID: GlobalVariables.generateUniqueID(),
      topLevel: true,
      unitsKey: "MM",
    });
    GlobalVariables.topLevelMolecule = top;
    GlobalVariables.currentMolecule = top;
  });

  afterEach(() => {
    delete globalThis.__headerRan;
  });

  const place = (code, interpreterVersion) =>
    top.placeAtom(
      {
        atomType: "Code",
        name: "Code",
        uniqueID: GlobalVariables.generateUniqueID(),
        x: 0.4,
        y: 0.4,
        code,
        interpreterVersion,
      },
      false,
    );

  it("does not run a legacy const Inputs header", async () => {
    await place(
      `const Inputs = [{inputName: "a", type: "number", defaultValue: (globalThis.__headerRan = true, 1)}];\nreturn a;`,
      0,
    );
    expect(globalThis.__headerRan).toBe(false);
  });

  it("does not run a TypeScript array default", async () => {
    expect(() =>
      parseCodeHeader(
        "function run(a: number[] = [(globalThis.__headerRan = true, 1)]) { return a; }",
      ),
    ).toThrow();
    await place(
      "function run(a: number[] = [(globalThis.__headerRan = true, 1)]) { return a; }",
      1,
    );
    expect(globalThis.__headerRan).toBe(false);
  });

  it("still reads normal legacy const Inputs headers", async () => {
    const atom = await place(
      `const Inputs = [
        {inputName: "shape", type: "geometry", defaultValue: null},
        {inputName: "dist", type: "number", defaultValue: 5},
      ];
      return shape;`,
      0,
    );
    const names = atom.inputs.map((i) => i.name);
    expect(names).toEqual(expect.arrayContaining(["shape", "dist"]));
    expect(atom.inputs.find((i) => i.name === "dist").value).toBe(5);
  });

  it("still reads TypeScript array defaults", () => {
    const [arg] = parseCodeHeader(
      'function run(tags: string[] = ["x]", "y, z"]) { return tags; }',
    );
    expect(arg.defaultValue).toEqual(["x]", "y, z"]);
  });
});
