import * as replicad from "replicad";
import { loadFont } from "./fonts";
import { LayoutFont, letterOffsets } from "./textLayout";
import * as util from "./util";
import { AbundanceLeaf, AbundanceObject } from "./util";
import { RequestContext } from "./geometryProvider";

/**
 * Methods in this file create a new geometry from non-geometric inputs. Eg:
 * create a circle from a diameter. Almost all projects will start with
 * these methods.
 */

/**
 * Creates a point (vertex) geometry at the specified 3D coordinates.
 * @param {number} x - The X coordinate of the point
 * @param {number} y - The Y coordinate of the point
 * @param {number} z - The Z coordinate of the point
 * @returns AbundanceLeaf containing a point
 */
async function vertex(
  x: number,
  y: number,
  z: number,
  context: RequestContext,
): Promise<AbundanceLeaf> {
  await util.init();
  return {
    geometry: await util.geometryProvider!.drawVertex(x, y, z, context),
    geometryType: "replicad.Vertex",
    tags: [],
    plane: util.XYPlane,
    color: util.defaultColor,
    bom: [],
  };
}

/**
 * Creates a circle geometry with the specified diameter and stores it in the library.
 * @param {number} diameter - The diameter of the circle
 * @returns Assembly containing a circle on the XY plane
 */
async function circle(
  diameter: number,
  context: RequestContext,
): Promise<AbundanceLeaf> {
  await util.init();
  return {
    geometry: await util.geometryProvider!.drawCircle(diameter / 2, context),
    geometryType: "replicad.Drawing",
    tags: [],
    plane: util.XYPlane,
    color: util.defaultColor,
    bom: [],
  };
}

/**
 * Creates a rectangle geometry with the specified dimensions and stores it in the library.
 * @param {number} x - The width of the rectangle
 * @param {number} y - The height of the rectangle
 * @returns Assembly containing a rectangle on the XY plane
 */
async function rectangle(
  x: number,
  y: number,
  context: RequestContext,
): Promise<AbundanceLeaf> {
  await util.init();
  return {
    geometry: await util.geometryProvider!.drawRectangle(x, y, context),
    geometryType: "replicad.Drawing",
    plane: util.XYPlane,
    color: util.defaultColor,
    tags: [],
    bom: [],
  };
}

/**
 * Creates a regular polygon geometry with the specified radius and number of sides, and stores it in the library.
 * @param {number} radius - The radius of the polygon (distance from center to vertex)
 * @param {number} numberOfSides - The number of sides of the polygon
 * @returns Assembly containing a regular polygon on the XY plane
 */
async function regularPolygon(
  radius: number,
  numberOfSides: number,
  context: RequestContext,
): Promise<AbundanceLeaf> {
  if (numberOfSides < 3) {
    throw new Error("Number of sides must be at least 3 for a polygon.");
  }
  if (numberOfSides % 1.0 !== 0) {
    throw new Error("Number of sides must be an integer.");
  }
  await util.init();
  return {
    geometry: await util.geometryProvider!.drawPolysides(
      radius,
      numberOfSides,
      context,
    ),
    geometryType: "replicad.Drawing",
    tags: [],
    plane: util.XYPlane,
    color: util.defaultColor,
    bom: [],
  };
}

/**
 * Creates text geometry with each letter as a separate element in an assembly.
 * This prevents issues with overlapping letters in cursive fonts and allows proper handling
 * of each character independently.
 *
 * Spaces are handled specially: they don't create geometry but do affect the positioning
 * of subsequent characters.
 *
 * @param {string} text - The text content to be rendered
 * @param {number} fontSize - The size of the font
 * @param {string} fontFamily - The font family to use for rendering the text
 * @returns {Promise<AbundanceObject>} Promise of an Assembly containing one leaf per character
 * @throws {Error} Throws an error if the font fails to load
 */
async function textGeom(
  text: string,
  fontSize: number,
  fontFamily: string,
  context: RequestContext,
): Promise<AbundanceObject> {
  await util.init();
  await loadFont(fontFamily);

  // Handle empty string - return empty assembly
  if (!text || text.length === 0) {
    return {
      geometry: [],
      tags: [],
      plane: util.XYPlane,
      color: util.defaultColor,
      bom: [],
    };
  }

  const textOptions = {
    startX: 0,
    startY: 0,
    fontSize: fontSize,
    fontFamily: fontFamily,
  };

  // Each letter is drawn on its own at the origin, then moved to its place
  // in the line (see textLayout.ts). Array.from splits by code point, as
  // letterOffsets counts letters.
  const letters = Array.from(text);
  // replicad's drawText uses its default font if this one isn't loaded, so
  // the letters are laid out with whichever font draws them.
  const font = (replicad.getFont(fontFamily) ??
    replicad.getFont()) as unknown as LayoutFont;
  const offsets = letterOffsets(font, text, fontSize);
  const drawnLetters = new Map<string, string>();
  const letterGeometries: AbundanceLeaf[] = [];

  for (let i = 0; i < letters.length; i++) {
    const offset = offsets[i];
    // Spaces aren't drawn, though they still move the letters after them.
    if (offset === undefined) {
      continue;
    }

    const letter = letters[i];
    let letterGeomId = drawnLetters.get(letter);
    if (letterGeomId === undefined) {
      letterGeomId = await util.geometryProvider!.drawText(
        letter,
        textOptions,
        context,
      );
      drawnLetters.set(letter, letterGeomId);
    }

    const movedGeomId = await util.geometryProvider!.move(
      letterGeomId,
      offset,
      0,
      0,
      context,
    );

    letterGeometries.push({
      geometry: movedGeomId,
      geometryType: "replicad.Drawing",
      tags: [],
      plane: util.XYPlane,
      color: util.defaultColor,
      bom: [],
    });
  }

  if (letterGeometries.length === 1) {
    // If there's only one character, return it directly as a leaf instead of an assembly
    return letterGeometries[0];
  } else {
    // Return as assembly (branch) with each letter as a separate leaf
    return {
      geometry: letterGeometries,
      tags: [],
      plane: util.XYPlane,
      color: util.defaultColor,
      bom: [],
    };
  }
}

export { vertex, circle, rectangle, regularPolygon, textGeom as text };
