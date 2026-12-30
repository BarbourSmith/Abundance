/**
 * Bill of materials tags from older projects, which can hold their values only
 * in BOMitem. Opening one used to replace them with the defaults of the tag's
 * inputs, and saving the project then lost them.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/bom-old-projects.test.js
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("comlink", async (importOriginal) => ({
  ...(await importOriginal()),
  wrap: (rawWorker) => rawWorker.__proxy,
}));

import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";

const lampShade = {
  BOMitemName: "Lamp Shade",
  numberNeeded: 2,
  costUSD: 18.99,
  source: "https://www.amazon.com/dp/B0D9P225LJ",
};
const asInputs = ({ BOMitemName, numberNeeded, costUSD, source }) => [
  { name: "Made By", ioValue: "Buy" },
  { name: "Item Name", ioValue: BOMitemName },
  { name: "Material", ioValue: "" },
  { name: "Number Needed", ioValue: numberNeeded },
  { name: "Cost (USD)", ioValue: costUSD },
  { name: "Source Link", ioValue: source },
  { name: "List Even If Unused", ioValue: false },
];
const defaults = asInputs({
  BOMitemName: "New Item",
  numberNeeded: 1,
  costUSD: 0,
  source: "",
});

let realCad;

beforeEach(() => {
  realCad = GlobalVariables.cad;
  const canvas = document.createElement("canvas");
  GlobalVariables.canvas = { current: canvas };
  GlobalVariables.c = canvas.getContext("2d");
  GlobalVariables.writeToDisplay = () => {};
  GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Project" };
  GlobalVariables.cad = {
    rectangle: async () => ({
      geometry: "rectangle",
      color: "#5A5A5A",
      tags: [],
      bom: [],
    }),
  };
});

afterEach(() => {
  GlobalVariables.cad = realCad;
});

const atom = (atomType, uniqueID, values) => ({
  atomType,
  uniqueID,
  x: 0.5,
  y: 0.5,
  ...values,
});
const wire = (ap1ID, ap2ID, ap2Name) => ({ ap1ID, ap2ID, ap2Name });

/**
 * Open a project with a tagged rectangle. Returns the item in its bill of
 * materials, and the tag as the project would save it.
 */
async function open(tag, extraAtoms = [], extraWires = []) {
  const top = new Molecule({ owner: "tester", repoName: "Project" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = top;
  const project = atom("Molecule", "project", {
    topLevel: true,
    unitsKey: "MM",
    allAtoms: [
      atom("Output", "output"),
      atom("Rectangle", "rectangle"),
      atom("Add-BOM-Tag", "tag", tag),
      ...extraAtoms,
    ],
    allConnectors: [
      wire("rectangle", "tag", "geometry"),
      wire("tag", "output", "number or geometry"),
      ...extraWires,
    ],
  });
  await top.deserialize(structuredClone(project));
  await vi.waitFor(() => expect(top.status).toBe("ready"));
  expect(top.compiledBom).toHaveLength(1);
  const saved = top.serialize().allAtoms.find((a) => a.uniqueID === "tag");
  return { item: top.compiledBom[0], saved };
}

for (const [when, ioValues] of [
  ["before the tag had inputs", [{ name: "geometry", ioValue: 1718658360095 }]],
  ["with the inputs at their defaults", defaults],
]) {
  it(`keeps the values of a tag saved ${when}`, async () => {
    const { item, saved } = await open({ ioValues, BOMitem: lampShade });
    expect(item).toEqual(lampShade);
    expect(saved.BOMitem).toEqual(lampShade);
    expect(saved.ioValues).toMatchObject([{}, ...asInputs(lampShade)]);
    expect((await open(saved)).item).toEqual(lampShade);
  });
}

it("keeps what the inputs hold when they have a value of their own", async () => {
  const bolt = {
    BOMitemName: "12mm M3 Bolt",
    numberNeeded: 4,
    costUSD: 0.4,
    source: "https://www.mcmaster.com/91290A115",
  };
  const { item } = await open({ ioValues: asInputs(bolt), BOMitem: lampShade });
  expect(item).toEqual(bolt);
});

it("doesn't bring back the placeholder link of a tag that never had one", async () => {
  const { item } = await open({
    ioValues: defaults,
    BOMitem: { ...lampShade, source: "www.example.com" },
  });
  expect(item).toEqual({ ...lampShade, source: "" });
});

it("takes a connected input's value from its source, even a default one", async () => {
  const { item } = await open(
    { ioValues: defaults, BOMitem: lampShade },
    [atom("Equation", "cost", { currentEquation: "2-2" })],
    [wire("cost", "tag", "Cost (USD)")],
  );
  expect(item).toEqual({ ...lampShade, costUSD: 0 });
});

it("leaves the old item in place when a tag is switched to a part to cut", async () => {
  const { item, saved } = await open({
    ioValues: asInputs(lampShade).map((input) =>
      input.name === "Made By" ? { ...input, ioValue: "Cut" } : input,
    ),
    BOMitem: lampShade,
  });
  expect(item).toMatchObject({ BOMitemName: "Lamp Shade", madeBy: "Cut" });
  // Its price and link come back if it's switched back
  expect(saved.ioValues).toContainEqual({
    name: "Cost (USD)",
    ioValue: lampShade.costUSD,
  });
});

it("doesn't round up half of something when its field is left", async () => {
  await open({
    ioValues: asInputs({ ...lampShade, numberNeeded: 0.5 }),
    BOMitem: lampShade,
  });
  const tag = GlobalVariables.topLevelMolecule.nodesOnTheScreen.find(
    (a) => a.uniqueID === "tag",
  );
  const field = Object.values(tag.createInputParams(() => {})).find(
    (param) => param.label === "Number Needed",
  );
  expect(field.value).toBe(0.5);
  expect(field.min).toBeLessThanOrEqual(0.5);
});

it("names an old tag that never reaches the output, and changes nothing else", async () => {
  const { item, saved } = await open(
    { ioValues: asInputs(lampShade), BOMitem: lampShade },
    [atom("Add-BOM-Tag", "loose", { ioValues: asInputs(lampShade) })],
    [wire("rectangle", "loose", "geometry")],
  );
  expect(item).toEqual(lampShade);
  expect(saved.atomType).toBe("Add-BOM-Tag");
  const top = GlobalVariables.topLevelMolecule;
  expect(top.fabrication).toBeUndefined();
  expect(top.partsListWarnings(top.partsList())).toEqual([
    "Tagged but not in the finished design: Lamp Shade",
  ]);
});
