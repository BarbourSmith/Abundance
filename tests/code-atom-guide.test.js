/**
 * Every complete example in the Code atom guide (AI_PROMPT_FOR_CODE_ATOMS.md,
 * which agents read through get_code_atom_guide) runs as written. Agents
 * paste these into set_code, so each one is transpiled as the agent bridge
 * transpiles set_code (esbuild, in Node, through the transpileCodeAtom
 * command in vitest.headless.config.ts), gets the inputs a Code atom gives
 * it, and runs in the Code atom executor. What it returns must pass
 * check_geometry's checks: a solid as it is, a 2D outline once an Extrude
 * atom gives it thickness.
 *
 * bridge/test/codeAtomGuide.test.js checks the method names in the guide's
 * lists, which aren't examples.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/code-atom-guide.test.js
 */
import { beforeAll, describe, expect, it } from "vitest";
import { commands } from "@vitest/browser/context";
import guide from "../AI_PROMPT_FOR_CODE_ATOMS.md?raw";
import { parseCodeHeader } from "../src/molecules/utils/code-header-parser.js";
import {
  addAsset,
  describeReferenceFile,
  getAsset,
} from "../src/js/referenceFiles.js";
import { executeCode } from "../src/worker/code.ts";
import { extrude } from "../src/worker/actions.ts";
import { rectangle } from "../src/worker/shapes.ts";
import { importReference, started } from "../src/worker/worker.ts";
import { diagnoseShape } from "../src/worker/geometryDiagnostics.ts";
import * as util from "../src/worker/util.ts";

const context = { project: "code-atom-guide" };

/**
 * The guide's complete examples: its TypeScript blocks with a run()
 * function, each titled by the heading above it. The signature under "Code
 * Structure Requirements" leaves its body out, so it isn't one.
 */
const examples = [...guide.matchAll(/```typescript\n([\s\S]*?)```/g)]
  .filter(
    ([, code]) =>
      code.includes("function run(") &&
      !code.includes("// ... implementation ..."),
  )
  .map((match) => ({
    title: [...guide.slice(0, match.index).matchAll(/^#+ (.+)$/gm)].at(-1)[1],
    code: match[1],
  }));

/** A 10 x 10 x 10 box, as Rectangle and Extrude atoms make it. */
async function box() {
  return extrude(await rectangle(10, 10, context), 10, context);
}

/**
 * An image reference, as an Import atom makes it from a PNG whose red
 * channel is `rows` (0-255), one pixel per value.
 */
async function heightmapImage(rows) {
  const canvas = new OffscreenCanvas(rows[0].length, rows.length);
  const context2d = canvas.getContext("2d");
  rows.forEach((row, y) =>
    row.forEach((red, x) => {
      context2d.fillStyle = `rgb(${red}, 0, 0)`;
      context2d.fillRect(x, y, 1, 1);
    }),
  );
  const blob = await canvas.convertToBlob({ type: "image/png" });
  const asset = await addAsset(blob, {
    name: "heights.png",
    mimeType: "image/png",
  });
  const { geometryType, info, placement } = await describeReferenceFile(asset, {
    type: "PNG",
    name: "heights.png",
    unitsKey: "MM",
  });
  return importReference(
    getAsset(asset).blob,
    {},
    geometryType,
    info,
    placement,
    context,
  );
}

/**
 * The arguments a Code atom passes run(): each input's default value, with
 * something connected to each geometry input (an image for code that reads
 * pixels, a box otherwise).
 */
async function inputsFor(code) {
  const args = {};
  for (const input of parseCodeHeader(code)) {
    if (input.type !== "geometry") {
      args[input.name] = input.defaultValue;
    } else if (code.includes(".pixels()")) {
      args[input.name] = await heightmapImage([
        [255, 0, 51],
        [102, 255, 0],
      ]);
    } else {
      args[input.name] = await box();
    }
  }
  return args;
}

describe("the code atom guide's examples", () => {
  beforeAll(async () => {
    await started;
  });

  it("are found", () => {
    expect(examples.length).toBeGreaterThan(5);
  });

  it.each(examples)("$title runs as written", async ({ title, code }) => {
    const js = await commands.transpileCodeAtom(code);
    const result = await executeCode(
      js,
      await inputsFor(code),
      context,
      1,
      "MM",
      `guide: ${title}`,
    );

    const solid = util.is3D(result)
      ? result
      : await extrude(result, 5, context);
    const parts = util.flattenAssembly(solid);
    expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) {
      const shape = await util.geometryProvider.get(part.geometry, context);
      const report = diagnoseShape(shape, 0);
      expect(report).toMatchObject({ kind: "solid", problems: [] });
      expect(report.volume).toBeGreaterThan(0);
    }
  });
});
