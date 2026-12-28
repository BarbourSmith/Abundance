// A Text atom draws each letter on its own and moves it so its right edge
// meets the right edge of the text up to and including that letter. That edge
// used to be measured by drawing every prefix of the text, which held the CAD
// worker for minutes on a 150-letter line; it now comes from the font's
// metrics (src/worker/textLayout.ts). These tests keep the old measurement as
// the reference and check that every letter lands where it used to.
//
// The fonts download from Google Fonts, so these tests need the network.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/text-letter-positions.test.ts

import * as replicad from "replicad";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { text } from "../src/worker/shapes";
import { loadFont } from "../src/worker/fonts";
import * as util from "../src/worker/util";

type Bounds = [[number, number], [number, number]];

const FONTS = ["ROBOTO", "PACIFICO"];
const FONT_SIZES = [5, 25];
const TEXTS = [
  "Cut 3/4 in - 12 mm",
  "LEFT EDGE / right edge - 600",
  "quick brown fox 0123456789",
  // Letters that tuck under the one before, so the line's right edge up to
  // the second letter is still the first letter's: "L'" in Roboto, the
  // comma and full stop after "T" and "F" in Pacifico.
  "L'eau T, F. T. F, 7.",
  // An accent typed as its own character, which Roboto composes into one
  // glyph with its letter, so each prefix is laid out on its own.
  "caf\u00e9 cafe\u0301",
  // A no-break space draws nothing but is still a letter.
  "a\u00a0b",
  // An emoji is outside the Basic Multilingual Plane. The old measurement cut
  // prefixes at UTF-16 units, which misplaces the letters after it; kept for
  // now so nothing moves.
  "go \u{1F600} ok",
];
// The old and new positions agree to rounding; the requirement is 0.01 mm.
const TOLERANCE = 1e-6;

let testCount = 0;
function newContext() {
  return { project: `text-letter-positions-${Date.now()}-${testCount++}` };
}

/** A drawing's bounds, or null if it draws nothing. */
function boundsOf(drawing: replicad.Drawing): Bounds | null {
  const bounds = drawing.boundingBox.bounds as Bounds;
  return bounds[0][0] > bounds[1][0] ? null : bounds;
}

/**
 * Each letter's bounds as the old code placed it, measured the way it was:
 * by drawing the text up to and including the letter.
 */
function oldLetterBounds(
  str: string,
  fontSize: number,
  fontFamily: string,
): (Bounds | null)[] {
  const options = { startX: 0, startY: 0, fontSize, fontFamily };
  const letters: (Bounds | null)[] = [];
  Array.from(str).forEach((letter, i) => {
    if (letter === " ") return;
    const own = boundsOf(replicad.drawText(letter, options));
    const prefix = boundsOf(
      replicad.drawText(str.substring(0, i + 1), options),
    );
    if (!own || !prefix) {
      letters.push(null);
      return;
    }
    const offset = prefix[1][0] - own[1][0];
    letters.push([
      [own[0][0] + offset, own[0][1]],
      [own[1][0] + offset, own[1][1]],
    ]);
  });
  return letters;
}

async function newLetterBounds(
  str: string,
  fontSize: number,
  fontFamily: string,
): Promise<(Bounds | null)[]> {
  const context = newContext();
  const result = await text(str, fontSize, fontFamily, context);
  const letters: (Bounds | null)[] = [];
  for (const leaf of util.flattenAssembly(result)) {
    expect(leaf.geometryType).toBe("replicad.Drawing");
    const drawing = (await util.geometryProvider!.get(
      leaf.geometry as string,
      context,
    )) as replicad.Drawing;
    letters.push(boundsOf(drawing));
  }
  return letters;
}

describe("Text letter positions", () => {
  beforeAll(async () => {
    await util.init();
    for (const font of FONTS) await loadFont(font);
  }, 60000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const fontFamily of FONTS) {
    for (const fontSize of FONT_SIZES) {
      it(`puts every letter where it was, ${fontFamily} at ${fontSize} mm`, async () => {
        for (const str of TEXTS) {
          const expected = oldLetterBounds(str, fontSize, fontFamily);
          const actual = await newLetterBounds(str, fontSize, fontFamily);
          expect(actual.length, str).toBe(expected.length);
          actual.forEach((bounds, i) => {
            const label = `${JSON.stringify(str)} letter ${i}`;
            if (expected[i] === null) {
              expect(bounds, label).toBeNull();
              return;
            }
            expect(bounds, label).not.toBeNull();
            const differences = [0, 1].flatMap((corner) =>
              [0, 1].map((axis) =>
                Math.abs(bounds![corner][axis] - expected[i]![corner][axis]),
              ),
            );
            expect(Math.max(...differences), label).toBeLessThan(TOLERANCE);
          });
        }
      }, 60000);
    }
  }

  it("draws each letter once and no longer draws the text up to each letter", async () => {
    const line =
      "Track saw: set the rail 1/4 in left of the pencil line, clamp both ends, then cut slowly at full depth - check 600 x 1200 mm sheets are square first.";
    const drawText = vi.spyOn(util.geometryProvider!, "drawText");
    const result = await text(line, 10, "ROBOTO", newContext());

    const letters = Array.from(line).filter((letter) => letter !== " ");
    expect(util.flattenAssembly(result)).toHaveLength(letters.length);
    const drawn = drawText.mock.calls.map(([drawnText]) => drawnText);
    expect(drawn.every((drawnText) => Array.from(drawnText).length === 1)).toBe(
      true,
    );
    expect(drawn.sort()).toEqual([...new Set(letters)].sort());
  });

  it("returns a one-letter text as the letter itself", async () => {
    const result = await text("A", 10, "ROBOTO", newContext());
    expect(util.isAssembly(result)).toBe(false);
    expect(result.geometryType).toBe("replicad.Drawing");
  });
});
