/**
 * A project saved by a newer version of the app can contain atoms this one
 * doesn't have. They must be noticed and survive everything that copies the
 * project, rather than disappear with their wires.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/unknown-atoms.test.js
 */
import { beforeEach, expect, it } from "vitest";
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";
import { serializeProjectForChangeDetection } from "../src/js/projectSaveBaseline.js";
import { FILE_VERSION } from "../src/js/fileVersion.js";
import { unknownAtomsMessage } from "../src/js/unknownAtoms.js";

const project = (type) => ({
  atomType: "Molecule",
  name: "Top",
  uniqueID: "id-1",
  topLevel: true,
  allAtoms: [
    {
      atomType: "Molecule",
      name: "Hole",
      uniqueID: "id-2",
      allAtoms: [
        { atomType: "Circle", uniqueID: "id-3" },
        { atomType: type, uniqueID: "id-4", name: "New", special: { a: 1 } },
        { atomType: "Output", uniqueID: "id-5", name: "Output" },
      ],
      allConnectors: [
        { ap1ID: "id-3", ap2ID: "id-4", ap2Name: "geometry" },
        { ap1ID: "id-4", ap2ID: "id-5", ap2Name: "number or geometry" },
      ],
    },
  ],
  allConnectors: [],
});

async function load(json) {
  const top = new Molecule({ atomType: "Molecule", uniqueID: "id-1" });
  GlobalVariables.topLevelMolecule = top;
  GlobalVariables.currentMolecule = null;
  await top.deserialize(structuredClone(json));
  return top;
}
const hole = (json) => json.allAtoms.find((a) => a.name === "Hole");

beforeEach(() => {
  GlobalVariables.cad = { cancelAll() {} };
});

it("reports them and keeps them and their wires through save and reload", async () => {
  let saved = project("FromTheFuture");
  for (let i = 0; i < 2; i++) {
    const top = await load(saved);
    expect(unknownAtomsMessage(top)).toContain("FromTheFuture (1)");
    saved = JSON.parse(JSON.stringify(top.serialize()));
    const original = hole(project("FromTheFuture"));
    expect(hole(saved).allAtoms).toContainEqual(original.allAtoms[1]);
    expect(hole(saved).allConnectors).toHaveLength(2);
    expect(hole(saved).allConnectors).toEqual(
      expect.arrayContaining(original.allConnectors),
    );
    expect(() => serializeProjectForChangeDetection(top)).not.toThrow();
  }
});

it("doesn't hold a project back over a type that was removed", async () => {
  const top = await load(project("UploadSVG"));
  expect(unknownAtomsMessage(top)).toBe(null);
  expect(hole(top.serialize()).allAtoms).toHaveLength(2);
});

it("holds back a project from a newer file version, whatever is in it", async () => {
  const newer = { ...project("Extrude"), filetypeVersion: FILE_VERSION + 1 };
  expect(unknownAtomsMessage(await load(newer))).toMatch(/newer version/);
  for (const filetypeVersion of [1, FILE_VERSION]) {
    const top = await load({ ...project("Extrude"), filetypeVersion });
    expect(unknownAtomsMessage(top)).toBe(null);
    expect(top.serialize().fileTypeVersion).toBe(FILE_VERSION);
  }
});

it("says nothing about a project it can build", async () => {
  expect(unknownAtomsMessage(await load(project("Extrude")))).toBe(null);
});
