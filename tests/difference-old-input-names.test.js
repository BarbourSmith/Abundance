/**
 * Difference's inputs were renamed from geometry1 and geometry2 to retain and
 * remove, and saves from before then still name the old inputs in their
 * connectors. Some of those saves also store the Difference with no ioValues
 * at all. The old names were only learned from ioValues, so opening such a
 * save dropped both connections and the Difference waited forever: the
 * project never finished loading.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/difference-old-input-names.test.js
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Atom from "../src/prototypes/atom.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";

const atom = (atomType, uniqueID, values) => ({
  atomType,
  uniqueID,
  x: 0.5,
  y: 0.5,
  ...values,
});
const wire = (ap1ID, ap2ID, ap2Name) => ({ ap1ID, ap2ID, ap2Name });
const rectangle = (uniqueID, width) =>
  atom("Rectangle", uniqueID, {
    ioValues: [{ name: "x length", ioValue: width }],
  });
const placeholders = (...names) =>
  names.map((name) => ({ name, ioValue: "__GEOMETRY_INPUT__" }));

let realCad;
let differences;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  differences = [];
  const shape = (geometry) => ({
    geometry,
    color: "#5A5A5A",
    tags: [],
    bom: [],
  });
  GlobalVariables.cad = {
    rectangle: async (width) => shape(`rectangle ${width}`),
    difference: async (retain, remove) => {
      differences.push([retain?.geometry, remove?.geometry]);
      return shape("difference");
    },
  };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
});

/**
 * Open a project as the app does: a wide rectangle wired into the Difference
 * as the shape to keep and a narrow one as the shape to cut away.
 */
async function open(difference, [retainName, removeName]) {
  const top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  const project = atom("Molecule", "project", {
    topLevel: true,
    unitsKey: "MM",
    allAtoms: [
      atom("Output", "output"),
      rectangle("wide", 20),
      rectangle("narrow", 5),
      difference,
    ],
    allConnectors: [
      wire("wide", "difference", retainName),
      wire("narrow", "difference", removeName),
      wire("difference", "output", "number or geometry"),
    ],
  });
  await top.deserialize(structuredClone(project));
  return top;
}

for (const [save, difference, inputNames] of [
  [
    // As BarbourSmith/Huum_Chimney stores both of its Differences.
    "an old save with no ioValues",
    atom("Difference", "difference"),
    ["geometry1", "geometry2"],
  ],
  [
    "an old save with ioValues",
    atom("Difference", "difference", {
      ioValues: placeholders("geometry1", "geometry2"),
    }),
    ["geometry1", "geometry2"],
  ],
  [
    "a current save",
    atom("Difference", "difference", {
      ioValues: placeholders("retain", "remove"),
    }),
    ["retain", "remove"],
  ],
]) {
  it(`connects a Difference from ${save} and finishes loading`, async () => {
    const top = await open(difference, inputNames);

    const atomOf = (ap) => ap.parentMolecule.uniqueID;
    const sources = (name) => {
      const input = top.nodesOnTheScreen
        .find((node) => node.uniqueID === "difference")
        .inputs.find((ap) => ap.name === name);
      return input.connectors.map((c) => atomOf(c.attachmentPoint1));
    };
    expect(sources("retain")).toEqual(["wide"]);
    expect(sources("remove")).toEqual(["narrow"]);

    await vi.waitFor(() => expect(top.status).toBe("ready"));
    expect(differences.at(-1)).toEqual(["rectangle 20", "rectangle 5"]);
  });
}

it("gives no old names to inputs named like Object.prototype keys", () => {
  // Looking the name up with `in` found Object.prototype.constructor, and
  // matching a saved value against that as a list of old names threw.
  const plain = new Atom({});
  plain.addAllIOs([
    { name: "constructor", valueType: "number" },
    { name: "toString", valueType: "number" },
  ]);
  plain.setValues({
    ioValues: [
      { name: "toString", ioValue: 3 },
      { name: "constructor", ioValue: 4 },
    ],
  });
  expect(plain.inputs.map((ap) => [ap.name, ap.value, ap.oldNames])).toEqual([
    ["constructor", 4, []],
    ["toString", 3, []],
  ]);
});
