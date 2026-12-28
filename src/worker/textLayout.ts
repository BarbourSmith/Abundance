/**
 * Where a Text atom puts each of its letters.
 *
 * Text is built one letter at a time, so the overlapping letters of a cursive
 * font stay separate shapes (see textGeom in shapes.ts). Each letter is drawn
 * on its own at the origin, then moved right until its right edge meets the
 * right edge of the text up to and including that letter.
 *
 * That edge used to be measured by drawing every prefix of the text with
 * replicad and reading its bounding box: about n²/2 glyph outlines for n
 * letters, which held the CAD worker for minutes on a 150-letter line. Here
 * it comes from the font, giving the same numbers. replicad draws text with
 * opentype.js, which places each glyph's outline points at its pen position
 * plus the point's x times the font scale. OpenCascade bounds those curves by
 * their control points, so a glyph's right edge is the largest x among its
 * points, control points included.
 */

/** A step of a glyph outline. x1 and x2 are Bezier control points. */
interface PathCommand {
  type: string;
  x?: number;
  y?: number;
  x1?: number;
  x2?: number;
}

interface LayoutGlyph {
  index: number;
  getPath(
    x: number,
    y: number,
    fontSize: number,
    options: object,
    font: LayoutFont,
  ): { commands: PathCommand[] };
}

/**
 * The parts of an opentype.js 2.0 font that placing letters reads. The
 * installed opentype.js types describe 1.x, so they aren't used.
 */
export interface LayoutFont {
  defaultRenderOptions: object;
  forEachGlyph(
    text: string,
    x: number,
    y: number,
    fontSize: number,
    options: object,
    callback: (glyph: LayoutGlyph, x: number) => void,
  ): number;
}

/** A glyph as laid out in a line: its pen position and right edge. */
interface PlacedGlyph {
  index: number;
  x: number;
  /** Undefined for a glyph that draws nothing, such as a space. */
  rightEdge: number | undefined;
}

/**
 * The right edge of a glyph drawn at x = 0, or undefined if it draws
 * nothing. This follows replicad's drawText (sketchFontCommands): it leaves
 * out segments that end where they start, with their control points, and
 * contours left with no segments.
 */
function outlineRightEdge(commands: PathCommand[]): number | undefined {
  let edge: number | undefined;
  let contour: { edge: number; drawn: boolean } | undefined;
  let last: PathCommand | undefined;
  const endContour = () => {
    if (contour?.drawn) edge = Math.max(edge ?? -Infinity, contour.edge);
    contour = undefined;
  };
  for (const command of commands) {
    if (command.type === "Z") {
      endContour();
      continue;
    }
    if (command.type === "M") {
      endContour();
      contour = { edge: command.x!, drawn: false };
      last = command;
      continue;
    }
    if (
      last &&
      Math.abs(command.x! - last.x!) < 1e-9 &&
      Math.abs(command.y! - last.y!) < 1e-9
    ) {
      continue;
    }
    last = command;
    if (contour && ["L", "Q", "C"].includes(command.type)) {
      contour.edge = Math.max(
        contour.edge,
        command.x!,
        command.x1 ?? -Infinity,
        command.x2 ?? -Infinity,
      );
      contour.drawn = true;
    }
  }
  endContour();
  return edge;
}

/** The right edge of a laid-out line, or undefined if it draws nothing. */
function lineRightEdge(line: PlacedGlyph[]): number | undefined {
  let edge: number | undefined;
  for (const glyph of line) {
    if (glyph.rightEdge !== undefined) {
      edge = Math.max(edge ?? -Infinity, glyph.x + glyph.rightEdge);
    }
  }
  return edge;
}

/**
 * How far right to move each letter of `text`, drawn on its own at the
 * origin by replicad's drawText, so its right edge meets the right edge of
 * the text drawn up to and including it.
 *
 * Returns one entry per letter of Array.from(text); spaces get undefined,
 * since they aren't drawn. A letter that draws nothing (a no-break space)
 * goes at its pen position.
 */
export function letterOffsets(
  font: LayoutFont,
  text: string,
  fontSize: number,
): (number | undefined)[] {
  // The options replicad's drawText lays text out with.
  const options = {
    ...font.defaultRenderOptions,
    drawLayers: false,
    drawSVG: false,
  };
  const rightEdges = new Map<number, number | undefined>();
  const layOut = (line: string): PlacedGlyph[] => {
    const placed: PlacedGlyph[] = [];
    font.forEachGlyph(line, 0, 0, fontSize, options, (glyph, x) => {
      if (!rightEdges.has(glyph.index)) {
        const { commands } = glyph.getPath(0, 0, fontSize, options, font);
        rightEdges.set(glyph.index, outlineRightEdge(commands));
      }
      placed.push({
        index: glyph.index,
        x,
        rightEdge: rightEdges.get(glyph.index),
      });
    });
    return placed;
  };
  const alone = new Map<string, PlacedGlyph[]>();
  const layOutAlone = (letter: string): PlacedGlyph[] => {
    if (!alone.has(letter)) alone.set(letter, layOut(letter));
    return alone.get(letter)!;
  };

  const letters = Array.from(text);
  const line = layOut(text);
  const offsets = new Array<number | undefined>(letters.length).fill(undefined);

  // Usually each letter is one glyph, the same one it is on its own. Then
  // the text up to any letter lays out as the start of the whole line, so one
  // pass gives the right edge of every prefix.
  const glyphPerLetter =
    text.length === letters.length &&
    line.length === letters.length &&
    letters.every((letter, i) => {
      const own = layOutAlone(letter);
      return own.length === 1 && own[0].index === line[i].index;
    });
  if (glyphPerLetter) {
    let prefixEdge: number | undefined;
    line.forEach(({ x, rightEdge }, i) => {
      if (rightEdge !== undefined) {
        prefixEdge = Math.max(prefixEdge ?? -Infinity, x + rightEdge);
      }
      if (letters[i] === " ") return;
      offsets[i] = rightEdge === undefined ? x : prefixEdge! - rightEdge;
    });
    return offsets;
  }

  // Ligatures, composed accents and characters outside the Basic
  // Multilingual Plane (such as emoji) can make a prefix lay out differently
  // from the start of the whole line, so lay out each prefix. These are the
  // prefixes the old measurement drew: it cut the text at UTF-16 units, so a
  // prefix after an emoji ends a letter early.
  letters.forEach((letter, i) => {
    if (letter === " ") return;
    const prefix = layOut(text.substring(0, i + 1));
    const prefixEdge = lineRightEdge(prefix);
    const ownEdge = lineRightEdge(layOutAlone(letter));
    offsets[i] =
      prefixEdge !== undefined && ownEdge !== undefined
        ? prefixEdge - ownEdge
        : (prefix[prefix.length - 1]?.x ?? 0);
  });
  return offsets;
}
