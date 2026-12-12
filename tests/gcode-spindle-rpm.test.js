/**
 * The G-code atom's "Spindle RPM" input sets the speed the spindle is started
 * at. These run the real Kiri:Moto engine, which quietly lowers a speed above
 * the device's spindleMax, leaves the spindle off at 0, and reverses it below
 * that.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/gcode-spindle-rpm.test.js
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
// Load the atom classes in the app's order; gcode.js alone hits an import cycle.
import "../src/prototypes/attachmentpoint.js";
import "../src/molecules/molecule.js";
import Gcode from "../src/molecules/gcode.js";
import GlobalVariables from "../src/js/globalvariables.js";

/** A 50 x 40 x 10 mm box, centred in XY, as a text STL. */
function boxStl() {
  const [x, y, z] = [25, 20, 10];
  const corners = [
    [-x, -y, 0],
    [x, -y, 0],
    [x, y, 0],
    [-x, y, 0],
    [-x, -y, z],
    [x, -y, z],
    [x, y, z],
    [-x, y, z],
  ];
  const triangles = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ];
  const facets = triangles.map(
    (triangle) =>
      `facet normal 0 0 0\nouter loop\n${triangle
        .map((i) => `vertex ${corners[i].join(" ")}`)
        .join("\n")}\nendloop\nendfacet`,
  );
  return `solid box\n${facets.join("\n")}\nendsolid box\n`;
}

function gcodeAtom(values = {}) {
  return new Gcode({ x: 0.5, y: 0.5, uniqueID: "gcode-spindle", ...values });
}

/** Cut the box with `atom` and list the spindle commands in its G-code. */
async function spindleCommands(atom) {
  const url = URL.createObjectURL(new Blob([boxStl()]));
  const gcode = await atom._generateGcodeForPart(url, [0, 0, 5], 1);
  expect(gcode).toMatch(/^G1 .*X/m);
  return [...new Set(gcode.match(/^M0?[34]\b[^;\n]*/gm)?.map((s) => s.trim()))];
}

describe("G-code atom Spindle RPM", () => {
  const realTop = GlobalVariables.topLevelMolecule;

  beforeAll(async () => {
    await import("../KirimotoUpdate.js");
  });

  afterEach(() => {
    GlobalVariables.topLevelMolecule = realTop;
    vi.restoreAllMocks();
  });

  it("starts the spindle at 20,000 rpm unless told otherwise", async () => {
    expect(await spindleCommands(gcodeAtom())).toEqual(["M3 S20000"]);
  }, 60000);

  it("starts the spindle at the speed asked for, however fast", async () => {
    for (const rpm of [12000, 30000]) {
      const atom = gcodeAtom({
        ioValues: [{ name: "Spindle RPM", ioValue: rpm }],
      });
      expect(await spindleCommands(atom)).toEqual([`M3 S${rpm}`]);
    }
  }, 60000);

  it("keeps the speed when the project is saved and reopened", () => {
    const atom = gcodeAtom();
    atom.inputs.find((input) => input.name === "Spindle RPM").value = 15000;

    const reopened = gcodeAtom({ ioValues: atom.serialize().ioValues });

    expect(reopened.findIOValue("Spindle RPM")).toBe(15000);
  });

  it("reports an error instead of cutting with the spindle off or reversed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const rpm of [0, -12000]) {
      const atom = gcodeAtom({
        ioValues: [{ name: "Spindle RPM", ioValue: rpm }],
      });
      atom.getAtomPath = () => "Gcode";
      atom.setError = vi.fn();
      atom._generateSheetsGcode = vi.fn();

      await atom._generateGcode();

      expect(atom.setError.mock.calls[0][0].message).toBe(
        "Spindle RPM must be greater than 0.",
      );
      expect(atom._generateSheetsGcode).not.toHaveBeenCalled();
    }
  });
});
