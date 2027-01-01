import "./replicadInstrument"; // MUST be first — patches FinalizationRegistry before replicad loads
import {
  getReplicadLiveCounts,
  enableCreationStackTracking,
  disableCreationStackTracking,
  getTopFinalizedSites,
} from "./replicadInstrument";
import { expose } from "comlink";
import type { AnyShape, Edge, Shape3D } from "replicad";
import * as replicad from "replicad";
import { drawSVG } from "replicad-decorate";
import { chamfer, extrude, fillet, move, rotate, scale } from "./actions";
import { executeCode as code } from "./code";
import {
  createAndDisplayDefaultLayout,
  displayLayout,
  partFootprints,
  layout,
  orient,
  displayOrientation,
  restingFaces,
  clearRotateCache,
} from "./cutlayout";
import { compareShapes, stopComparing } from "./compare";
import { RequestContext } from "./geometryProvider";
import { measureParts } from "./measureParts";
import { reportCadProgress, reportCadWorkerLoaded } from "./progress";
import {
  assembly,
  difference,
  fuseAssembly,
  fusion,
  intersect,
  loftShapes,
  shrinkWrapSketches,
} from "./interaction";
import { circle, rectangle, regularPolygon, text, vertex } from "./shapes";
import { MARK_COLOR, shapesOf, svgFile } from "./exportOutline";
import { PrintPiece, printPieces } from "./printOutlines";
import { AbundanceObject, AbundanceLeaf } from "./util";
import { findCopies } from "./samePart";
import * as util from "./util";
import {
  ReferenceGeometryType,
  ReferenceInfo,
  isReferenceType,
  referenceBaseId,
} from "./references";
import { rotationXYZ, transformId } from "./lazyTransform";
// @ts-ignore: plain JS module shared with the main thread
import { displayMaterialOf } from "../js/materials.js";

// --- Type Definitions ---
const started: Promise<boolean> = util.init();
// First in line, so the main thread hears of a failure before the calls
// waiting for this fail.
started.then(
  () => reportCadWorkerLoaded(),
  (error) => reportCadWorkerLoaded(String(error?.message ?? error)),
);
void started.then(() => util.startHeapMonitor("geometryWorker"));

// ---------------------------------------------------------------------------
// Debug serial queue + per-task memory metrics
// ---------------------------------------------------------------------------

let _debugSerialMode = false;
let _serialQueue: Promise<unknown> = Promise.resolve();

/** Snapshot of live-object counts + WASM heap size taken around a task. */
interface TaskSnapshot {
  live: number;
  registered: number;
  wasmHeapBytes: number;
}

function _takeSnapshot(): TaskSnapshot {
  const counts = getReplicadLiveCounts();
  return {
    live: counts.live,
    registered: counts.registered,
    wasmHeapBytes: util.wasmHeapBytes(),
  };
}

function _logTaskMetrics(
  name: string,
  before: TaskSnapshot,
  after: TaskSnapshot,
): void {
  const liveDelta = after.live - before.live;
  const regDelta = after.registered - before.registered;
  const heapDelta = after.wasmHeapBytes - before.wasmHeapBytes;
  const heapMB = (after.wasmHeapBytes / 1024 / 1024).toFixed(1);
  const heapDeltaKB = (heapDelta / 1024).toFixed(0);
  console.log(
    `[task] ${name} | created: ${regDelta} | live leak: ${liveDelta >= 0 ? "+" : ""}${liveDelta}` +
      ` | heap: ${heapMB}MB (${heapDelta >= 0 ? "+" : ""}${heapDeltaKB}KB)`,
  );
}

/**
 * Enable debug serial mode: worker tasks execute one at a time with
 * live-object and WASM-heap snapshots logged before and after each task.
 * Disable before production use — serial execution may be noticeably slower
 * on projects that rely on concurrent atom computation.
 */
function enableDebugSerialMode(): void {
  _debugSerialMode = true;
  console.log("[worker] debug serial mode ENABLED");
}

function disableDebugSerialMode(): void {
  _debugSerialMode = false;
  console.log("[worker] debug serial mode DISABLED");
}

/**
 * Replace this worker's set of known-hanging boolean cuts. Called from the main
 * thread on every (re)start so a fresh worker skips cuts that previously hung
 * (surfacing the two offending parts in red) instead of hanging again.
 */
function setBadCuts(pairs: Array<{ toCut: string; cutter: string }>): void {
  util.geometryProvider!.setBadCuts(pairs);
}

/**
 * Returns the z-values of flat faces in the geometry, which can be used for area operations in gcode generation.
 * @param {AbundanceObject} input - The geometry to export
 * @returns {Promise<number[]>} A promise that resolves to an array of z-values corresponding to flat faces in the geometry
 */
function findFlatFaces(
  input: AbundanceObject,
  context: RequestContext,
): Promise<number[]> {
  return started.then(async () => {
    const zValues: number[] = [];
    const geometryToFilter = util.extractKeepOut(input);
    if (!geometryToFilter) {
      throw new Error(
        "Geometry To Export has no geometry after keepout is applied",
      );
    }
    //// Algo overview:
    // collect all prospective horizontal flats to pass to area operation
    const threshold = 0.01;
    await util.actOnLeafs(geometryToFilter, async (leaf: AbundanceLeaf) => {
      let geom = await util.geometryProvider!.get(leaf.geometry, context);
      if (!("faces" in geom)) {
        // geom is a 2D object.
        return leaf;
        // TODO: add a warning here
      } else if (geom.faces.length == 0) {
        // unexpectedly no faces on this geometry. TODO: add a warning here.
        return leaf;
      }
      geom = geom as Shape3D; // Safe to cast b/c we checked for faces above.

      // In order to be considered, a face must be...
      //  1) a flat PLANE, not a cylinder, or sphere or other curved face type.

      const isHorizontal = (normal: replicad.Vector) =>
        Math.abs(normal.x) < threshold &&
        Math.abs(normal.y) < threshold &&
        Math.abs(Math.abs(normal.z) - 1) < threshold;

      const horizontalFaces = geom.faces.filter((face) => {
        const normal = face.normalAt ? face.normalAt() : null;
        const result = normal && isHorizontal(normal);

        return result;
      });

      horizontalFaces.forEach((face) => {
        const center = face.center;
        const zVal = center.z;
        zValues.push(zVal);
      });
    });
    // Remove duplicate z values
    const uniqueZValues = Array.from(new Set(zValues));
    //Exclude the smallest and the largest z values as those are likely the floor and ceiling, and return the rest as potential flat faces for area operations.
    const filteredZValues = uniqueZValues.filter((z) => {
      return (
        z > Math.min(...uniqueZValues) + threshold &&
        z < Math.max(...uniqueZValues) - threshold
      );
    });

    return filteredZValues;
  });
}
/**
 * Prepares geometry for visualization export in various file formats (STL, STEP, GLB, SVG, PDF, TXT).
 * @param {AbundanceObject|string} input - The geometry to export (AbundanceObject for 3D formats, string for TXT)
 * @param {string} fileType - The file type for export ("STL", "STEP", "GLB", "SVG", "PDF", or "TXT")
 * @returns {Promise<targetID>} A promise that resolves to ID of the result when the export preparation is completed successfully
 */
function visExport(
  input: AbundanceObject | string,
  fileType: string,
  context: RequestContext,
): Promise<AbundanceObject> {
  return started.then(async () => {
    // TXT format doesn't need geometry processing, just return input as-is
    if (fileType == "TXT") {
      if (typeof input === "string") {
        return input as any;
      }
      throw new Error("TXT export requires string input");
    }
    if (typeof input === "string") {
      throw new Error(
        "String input is not valid for this export format. Use TXT export for string data.",
      );
    }

    const geometryToExport = util.extractKeepOut(input);
    if (!geometryToExport) {
      throw new Error(
        "Geometry To Export has no geometry after keepout is applied",
      );
    }
    // GLB keeps each part separate with its color, so show it that way.
    if (fileType == "GLB") return geometryToExport;
    // A PDF prints drawings with what is drawn on them, and solids as outlines
    const isFlat = util
      .flattenAssembly(geometryToExport)
      .every((leaf) => leaf.geometryType === "replicad.Drawing");
    if (fileType == "PDF" && isFlat) return geometryToExport;
    if (fileType == "SVG" || fileType == "PDF") {
      const { cut, marks } = await svgOutline(geometryToExport, context);
      const pieces: AbundanceLeaf = {
        ...geometryToExport,
        geometry: cut,
        geometryType: "replicad.Drawing",
        color: "#fefffa",
      };
      const drawing = await loadDrawing(marks, context);
      if (shapesOf(drawing).length === 0) return pieces;
      // Just above the pieces, or the two would flicker in the 3D view
      const { width, height } = (await loadDrawing(cut, context)).boundingBox;
      const lift = Math.max(width, height) / 2000;
      return util.assemblyOf([
        { ...pieces, plane: util.XYPlane },
        {
          geometry: marks,
          geometryType: "replicad.Drawing",
          color: MARK_COLOR,
          tags: [],
          bom: [],
          plane: { ...util.XYPlane, origin: [0, 0, lift] },
        },
      ]);
    }
    const fusedGeometry = await fuseAssembly(geometryToExport, context);
    return {
      ...fusedGeometry,
      color: "#fefffa",
    };
  });
}

async function loadDrawing(
  id: string,
  context: RequestContext,
): Promise<replicad.Drawing> {
  const drawing = await util.geometryProvider!.get(id, context);
  if (!(drawing instanceof replicad.Drawing)) {
    throw new Error("SVG export requires 2D geometry");
  }
  return drawing;
}

/**
 * The ids of the drawings an SVG Export makes of `geometry`. What to cut is
 * its drawings as they are and its 3D parts as seen from below, as closed
 * outlines. Parts that overlap are fused into one outline; parts that don't
 * are left apart rather than fused, so a plan with hundreds of letters exports
 * in seconds. The marks are the flat shapes that lie on those pieces (see
 * exportOutline.ts). Wires and points have no outline and are left out.
 */
function svgOutline(
  geometry: AbundanceObject,
  context: RequestContext,
): Promise<{ cut: string; marks: string }> {
  const parts = util
    .flattenAssembly(geometry)
    .filter(
      (leaf) =>
        leaf.geometryType === "replicad.Drawing" ||
        leaf.geometryType === "replicad.Shape3D",
    );
  return util.geometryProvider!.svgOutline(
    parts.map((leaf) => leaf.geometry),
    context,
  );
}

/** What a PDF Export of `input` prints. See printOutlines.ts. */
async function exportPieces(
  input: AbundanceObject,
  context: RequestContext,
): Promise<PrintPiece[]> {
  await started;
  if (typeof input === "string") {
    throw new Error("PDF export needs a shape. Use TXT export for text.");
  }
  const geometry = util.extractKeepOut(input);
  if (!geometry) {
    throw new Error(
      "Geometry To Export has no geometry after keepout is applied",
    );
  }
  return printPieces(geometry, context);
}

/**
 * Exports geometry to downloadable file formats (STL, STEP, SVG, TXT).
 * @param {AbundanceObject|string} input - The geometry to export (AbundanceObject for 3D formats, string for TXT)
 * @param {string} fileType - The file type for export ("STL", "STEP", "SVG", or "TXT")
 * @param {number} svgResolution - The resolution for SVG export
 * @param {string} units - The units for scaling ("Inches", "MM", or other)
 * @param {number} [stlTolerance] - Max chordal deviation, in project units, when meshing for STL export
 * @param {boolean} [stlBinary] - Write the STL in its binary form instead of as text. The triangles are the same and the file is about a sixth of the size. Kiri:Moto must be given this form (see the Gcode atom).
 * @param {number} [stlAngularTolerance] - Largest angle, in radians, the mesh may turn through between facets of a curved face when meshing for STL export. On tight curves this, not stlTolerance, decides how many facets there are. replicad's default (0.1) if not given.
 * @param {string} [partName] - The part's name, written into a STEP file as its product name, which slicers and CAD programs show for the imported part. OpenCascade's default if not given.
 * @returns {Promise<Blob>} A promise that resolves to a Blob containing the exported file data
 */
async function downExport(
  input: AbundanceObject | string,
  fileType: string,
  svgResolution: number,
  units: string,
  context: RequestContext,
  stlTolerance?: number,
  stlBinary?: boolean,
  stlAngularTolerance?: number,
  partName?: string,
): Promise<Blob> {
  await started;
  // TXT export
  if (fileType == "TXT") {
    if (typeof input === "string") {
      const blob = new Blob([input], { type: "text/plain;charset=utf-8" });
      return blob;
    }
    throw new Error(
      "TXT export requires string input (e.g., from a cutlist or text atom)",
    );
  }
  console.log(input);
  if (typeof input === "string") {
    throw new Error(
      "String input is not valid for this export format. Use TXT export for string data.",
    );
  }
  // For 3D exports (STL, STEP) and SVG, we need to process the geometry
  const geometryToExport = util.extractKeepOut(input);
  if (!geometryToExport) {
    throw new Error(
      "Geometry To Export has no geometry after keepout is applied",
    );
  }

  if (fileType == "SVG") {
    // The same drawings the Export atom shows, from the cache if it has run
    const { cut, marks } = await svgOutline(geometryToExport, context);
    const scaleUnit = units == "Inches" ? 1 : units == "MM" ? 25.4 : 1;
    const svg = svgFile(
      await loadDrawing(cut, context),
      await loadDrawing(marks, context),
      svgResolution / scaleUnit,
    );
    return new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  }

  // As with visexport, fuse the result before exporting.
  const fusedGeometry = await fuseAssembly(geometryToExport, context);
  const geom = await util.geometryProvider!.get(
    fusedGeometry.geometry,
    context,
  );
  // STL carries no units and replicad writes STEP as millimeters, so inch
  // projects have to be converted or downstream tools shrink them by 25.4x.
  const mmScale = units == "Inches" ? 25.4 : 1;
  if (fileType == "STL") {
    if ("blobSTL" in geom == false) {
      throw new Error("STL export requires 3D geometry");
    }
    const stlShape = geom.clone();
    // Meshing happens after the mm conversion, so convert the tolerance too.
    const tolerance =
      stlTolerance && stlTolerance > 0 ? stlTolerance * mmScale : undefined;
    return (mmScale === 1 ? stlShape : stlShape.scale(mmScale)).blobSTL({
      tolerance,
      angularTolerance:
        stlAngularTolerance && stlAngularTolerance > 0
          ? stlAngularTolerance
          : undefined,
      binary: stlBinary === true,
    });
  } else {
    if ("blobSTEP" in geom == false) {
      throw new Error("STEP export requires 3D geometry");
    }
    const stepShape = geom.clone();
    return await stepFile(
      mmScale === 1 ? stepShape : stepShape.scale(mmScale),
      partName,
    );
  }
}

/** OpenCascade's setting for the name of the product a STEP file describes. */
const STEP_PRODUCT_NAME = "write.step.product.name";

/** Stands in for the part's name while OpenCascade writes a STEP file. */
const STEP_NAME_MARKER = "AbundancePartName";

/**
 * A shape as a STEP file whose product is named `name`. Slicers and CAD
 * programs (Bambu Studio, PrusaSlicer, Fusion) show that name for the part
 * they import, not the file's name. Without it, OpenCascade names the product
 * "Open CASCADE STEP translator" and its version.
 *
 * OpenCascade numbers the products it writes, counting every export since the
 * worker started ("Bracket 7"), and writes letters outside ASCII as they are
 * rather than encoded as STEP files require, so it writes a stand-in that the
 * name then replaces.
 */
async function stepFile(shape: AnyShape, name?: string): Promise<Blob> {
  const text = String(name ?? "").trim();
  if (!text) return shape.blobSTEP();
  const oc = replicad.getOC();
  // OpenCascade adds its STEP settings when the first STEP writer is made;
  // until then there is no setting to change
  new oc.STEPControl_Writer().delete();
  const before = oc.Interface_Static.CVal(STEP_PRODUCT_NAME);
  let blob: Blob;
  oc.Interface_Static.SetCVal(STEP_PRODUCT_NAME, STEP_NAME_MARKER);
  try {
    blob = shape.blobSTEP();
  } finally {
    // The setting applies to everything the worker writes afterwards
    oc.Interface_Static.SetCVal(STEP_PRODUCT_NAME, before);
  }
  const encoded = `'${stepString(text)}'`;
  const step = (await blob.text()).replace(
    new RegExp(`'${STEP_NAME_MARKER}(?: [0-9.]+)?'`, "g"),
    () => encoded,
  );
  return new Blob([step], { type: blob.type });
}

/**
 * `text` written as the contents of a string in a STEP file (ISO 10303-21):
 * quotes and backslashes doubled, other characters outside printable ASCII
 * as their Unicode code points.
 */
export function stepString(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (char === "'") out += "''";
    else if (char === "\\") out += "\\\\";
    else if (code >= 0x20 && code <= 0x7e) out += char;
    else if (code < 0x20 || code === 0x7f) out += " ";
    else if (code <= 0xffff) {
      out += `\\X2\\${code.toString(16).toUpperCase().padStart(4, "0")}\\X0\\`;
    } else {
      out += `\\X4\\${code.toString(16).toUpperCase().padStart(8, "0")}\\X0\\`;
    }
  }
  return out;
}

/**
 * Meshes each solid part of `input` for a mesh export (GLB), keeping parts
 * separate so each keeps its color. Keep-outs are left out, as are 2D
 * drawings, wires, and points, which have no surface to export.
 * @param input - The geometry to export
 * @param tolerance - Max chordal deviation, in project units
 * @returns One mesh per part, in project units
 */
async function exportMeshes(
  input: AbundanceObject,
  context: RequestContext,
  tolerance?: number,
): Promise<{ faces: replicad.ShapeMesh; color: string; material: string }[]> {
  await started;
  if (!util.isAbundanceObject(input)) {
    throw new Error("GLB export requires 3D geometry");
  }
  const geometryToExport = util.extractKeepOut(input);
  if (!geometryToExport) {
    throw new Error(
      "Geometry To Export has no geometry after keepout is applied",
    );
  }
  const meshes = [];
  for (const leaf of util.flattenAssembly(geometryToExport)) {
    if (
      util.isReferenceLeaf(leaf) ||
      leaf.geometry === util.geometryProvider!.EMPTY_SHAPE_SENTINEL
    ) {
      continue;
    }
    const shape = (await util.geometryProvider!.get(
      leaf.geometry,
      context,
    )) as AnyShape;
    if (!replicad.isShape3D(shape)) continue;
    meshes.push({
      faces: shape.mesh({
        tolerance: tolerance && tolerance > 0 ? tolerance : 0.1,
        angularTolerance: 0.5,
      }),
      color: leaf.color,
      material: displayMaterialOf(leaf),
    });
  }
  if (meshes.length === 0) {
    throw new Error("GLB export requires 3D geometry");
  }
  return meshes;
}

/**
 * Imports a STEP file and stores the resulting geometry in the library.
 * @param {File} file - The STEP file to import
 */
async function importingSTEP(
  file: File,
  context: RequestContext,
): Promise<AbundanceObject> {
  await started;
  const STEPresult = await util.replicad.importSTEP(file);
  if (!util.geometryProvider!.isShape3D(STEPresult)) {
    throw new Error(
      "Imported STEP file describes a " +
        typeof STEPresult +
        ". Must be a Solid, Shell, Compound, or CompSolid.",
    );
  }

  return {
    geometry: await util.geometryProvider!.addSingularToCache(
      STEPresult,
      context,
      "import-step",
      [await util.hashFileContents(file)],
    ),
    tags: [],
    color: util.defaultColor,
    bom: [],
    geometryType: "replicad.Shape3D",
    plane: util.XYPlane,
  };
}

/**
 * Read an STL file into a BRep solid with replicad.
 *
 * replicad's importSTL expects OpenCascade's StlAPI_Reader to return the
 * triangles sewn into one shell. The OpenCascade build replicad-opencascadejs
 * ships since 1.0 (1.2.1 included) returns them as a compound of loose faces
 * instead, so importSTL throws Standard_TypeMismatch on every file. This does
 * the same steps with the sewing replicad's makeSolid does: read the
 * triangles, sew them into a solid (or a shell when the mesh isn't closed),
 * then merge coplanar triangles into single faces.
 */
async function readSTLAsSolid(file: Blob): Promise<AnyShape> {
  const oc = replicad.getOC();
  const [r, gc] = replicad.localGC();
  const fileName = `stl-import-${crypto.randomUUID()}.stl`;
  oc.FS.writeFile(`/${fileName}`, new Uint8Array(await file.arrayBuffer()));
  try {
    const reader = r(new oc.StlAPI_Reader());
    const triangles = r(new oc.TopoDS_Shell());
    if (!reader.Read(triangles, fileName)) {
      throw new Error("Failed to load STL file");
    }
    const faces = replicad.cast(triangles).faces;
    if (faces.length === 0) {
      throw new Error("STL file contains no triangles");
    }
    let sewn: AnyShape;
    try {
      sewn = replicad.makeSolid(faces);
    } catch {
      // Not a closed mesh: keep it as an open shell.
      sewn = replicad.weldShellsAndFaces(faces, true);
    }
    return sewn.simplify();
  } finally {
    oc.FS.unlink(`/${fileName}`);
    gc();
  }
}

/**
 * Imports an STL file and stores the resulting geometry in the library.
 * @param {File} file - The STL file to import
 */
async function importingSTL(
  file: File,
  context: RequestContext,
): Promise<AbundanceObject> {
  await started;
  const STLresult = await readSTLAsSolid(file);
  if (!util.geometryProvider!.isShape3D(STLresult)) {
    throw new Error(
      "Imported STL file describes a " +
        typeof STLresult +
        ". Must be a Solid, Shell, Compound, or CompSolid.",
    );
  }
  return {
    geometry: await util.geometryProvider!.addSingularToCache(
      STLresult,
      context,
      "import-stl",
      [await util.hashFileContents(file)],
    ),
    tags: [],
    color: util.defaultColor,
    bom: [],
    plane: util.XYPlane,
    geometryType: "replicad.Shape3D",
  };
}

/**
 * Imports an SVG file and creates 2D geometry, then stores it in the library.
 * @param {string|Blob} svg - The SVG content, either as a string or as the
 * uploaded File/Blob (fresh uploads hand us the File directly)
 * @param {number} width - The width to scale the SVG to
 * @throws {Error} Throws an error if the SVG import fails
 */
async function importingSVG(
  svg: string | Blob,
  context: RequestContext,
  width: number,
): Promise<AbundanceObject> {
  await started;
  // The SVG parser only accepts a string, but callers coming from a fresh
  // upload pass the File through untouched, so read it here.
  const svgString = typeof svg === "string" ? svg : await svg.text();

  try {
    const drawnSVG = await drawSVG(svgString, { width: width });
    const center = drawnSVG.boundingBox.center;

    return {
      geometry: await util.geometryProvider!.addSingularToCache(
        drawnSVG.clone().translate(-center[0], -center[1]),
        context,
        "import-svg",
        [await util.hashString(svgString), width],
      ),
      tags: [],
      plane: util.XYPlane,
      color: util.defaultColor,
      bom: [],
      geometryType: "replicad.Drawing",
    };
  } catch (error) {
    //add alert  ----> Try tweaking your file here https://iconly.io/tools/svg-convert-stroke-to-fill "

    console.error("Error importing SVG:", error);
    throw error;
  }
}

/**
 * Visualizes G-code by parsing movement commands and creating 3D wire geometry.
 * @param {string} gcode - The G-code string to visualize
 */
/**
 * Helper function to parse gcode and create edges
 * @param gcode - Gcode string to parse
 * @param currentPosition - Current position state (modified in place)
 * @returns Array of edges created from the gcode
 */
function parseGcodeToEdges(
  gcode: string,
  currentPosition: [number, number, number],
): Edge[] {
  const edges: Edge[] = [];
  const lines = gcode.split("\n");

  lines.forEach((line) => {
    const cmd = line.trim().toUpperCase();
    if (cmd.startsWith("G0") || cmd.startsWith("G1")) {
      const xMatch = cmd.match(/X([\d.-]+)/);
      const yMatch = cmd.match(/Y([\d.-]+)/);
      const zMatch = cmd.match(/Z([\d.-]+)/);

      const x = xMatch ? Number(xMatch[1]) : currentPosition[0];
      const y = yMatch ? Number(yMatch[1]) : currentPosition[1];
      const z = zMatch ? Number(zMatch[1]) : currentPosition[2];

      const threshold = 0.001;
      if (
        Math.abs(x - currentPosition[0]) < threshold &&
        Math.abs(y - currentPosition[1]) < threshold &&
        Math.abs(z - currentPosition[2]) < threshold
      ) {
        return;
      }

      edges.push(util.replicad.makeLine(currentPosition, [x, y, z]));
      currentPosition[0] = x;
      currentPosition[1] = y;
      currentPosition[2] = z;
    }
  });

  return edges;
}

/**
 * Visualize gcode incrementally by processing individual parts and assembling wires
 * instead of assembling all edges at once. This is more efficient for projects with many parts.
 * @param gcodeArray - Array of individual gcode strings for each part
 * @param context - Request context for caching
 * @returns Promise<AbundanceObject> - The assembled visualization
 */
async function visualizeGcodeIncremental(
  gcodeArray: string[],
  context: RequestContext,
): Promise<AbundanceObject> {
  return visualizeGcodeIncrementalInternal(gcodeArray, context, false);
}

/**
 * Internal implementation of gcode visualization
 * @param gcodeArray - Array of individual gcode strings for each part
 * @param context - Request context for caching
 * @param forceVisualization - Skip edge count validation if true
 * @returns Promise<AbundanceObject> - The assembled visualization
 */
async function visualizeGcodeIncrementalInternal(
  gcodeArray: string[],
  context: RequestContext,
  forceVisualization: boolean = false,
): Promise<AbundanceObject> {
  // Create a generation-specific ID by hashing all gcode content together
  // This ensures each unique set of gcode strings gets a unique generation ID
  const generationId = util.hashString(gcodeArray.join("|||"));

  // Maintain position across all parts to avoid phantom lines back to origin
  const currentPosition: [number, number, number] = [0, 0, 0];

  // Collect edges per part for individual wire assembly
  const edgesPerPart: Edge[][] = [];

  // Process each gcode part separately to create edges
  for (let i = 0; i < gcodeArray.length; i++) {
    const gcode = gcodeArray[i];
    const partEdges = parseGcodeToEdges(gcode, currentPosition);

    if (partEdges.length > 0) {
      edgesPerPart.push(partEdges);
    }
  }

  // Check edge statistics to help diagnose issues
  if (edgesPerPart.length > 0) {
    const edgeCounts = edgesPerPart.map((edges) => edges.length);
    const maxEdges = Math.max(...edgeCounts);

    // Check if any part has unusually high edge count (unless forced)
    if (!forceVisualization && maxEdges > 35000) {
      const error: any = new Error(
        "HIGH_EDGE_COUNT: Your parts have an unusually high number of edges, continuing might stall the project. Try changing your tool size or number of passes. You can still download the gcode and visualize it elsewhere.",
      );
      error.type = "HIGH_EDGE_COUNT";
      error.maxEdges = maxEdges;
      throw error;
    }
  }

  if (edgesPerPart.length === 0) {
    throw new Error("No valid gcode movements found to visualize");
  }

  // Assemble individual wires and create separate AbundanceObjects
  const wireObjects: AbundanceObject[] = [];

  for (let i = 0; i < edgesPerPart.length; i++) {
    try {
      const edges = edgesPerPart[i];
      const edgeCount = edges.length;

      // Check for potential issues that might cause hanging
      if (edgeCount === 0) {
        console.warn(
          `  ⚠️ Warning: Part ${i + 1} has 0 edges, skipping wire assembly`,
        );
        continue;
      }

      if (edgeCount > 20000) {
        console.warn(
          `  ⚠️ Warning: Part ${i + 1} has unusually high edge count (${edgeCount})`,
        );
      }

      const wire = util.replicad.assembleWire(edges);

      // Create a unique hash for this part using generation ID, index, and gcode content
      // The generationId (hash of all gcode) ensures different generations don't collide in cache
      const partHash = util.hashString(
        `gcode-part-${generationId}-${i}-${gcodeArray[i]}`,
      );

      wireObjects.push({
        geometry: await util.geometryProvider!.addSingularToCache(
          wire,
          context,
          `gcode-part-${i}`,
          [partHash],
        ),
        tags: [],
        plane: util.XYPlane,
        color: util.defaultColor,
        bom: [],
        geometryType: "replicad.Shape3D",
      });
    } catch (err) {
      console.error(`  ❌ Failed to create wire for part ${i + 1}:`, err);
      // Continue processing other parts even if one fails
    }
  }

  // Return as an assembly if multiple wires, single wire if only one
  if (wireObjects.length === 0) {
    throw new Error("No valid wires could be created");
  }

  if (wireObjects.length === 1) {
    return wireObjects[0];
  }

  // Use the assembly function to combine multiple wires
  return await assembly(wireObjects, context);
}

function getBoundingBox(
  geometry: AbundanceObject,
  context: RequestContext,
): Promise<{ min: number[]; max: number[] }> {
  return util.getBounds(geometry, context);
}

/**
 * Check if the given geometry ID represents an assembly
 * @param {string} inputID - The geometry ID to check
 * @returns {Promise<boolean>} True if it's an assembly, false otherwise
 */
async function isAssembly(geometry: AbundanceObject): Promise<boolean> {
  await started;
  return util.isAssembly(geometry);
}

/**
 * Extract individual parts from an assembly. Returns a list of leaf nodes.
 */
async function extractParts(
  assembly: AbundanceObject,
): Promise<AbundanceLeaf[]> {
  await started;
  return util.flattenAssembly(assembly);
}

/**
 * Resets the view by returning an empty array.
 * @returns {Promise<Array>} A promise that resolves to an empty array
 */
function resetView() {
  return started.then(() => {
    return [];
  });
}

async function clearCache(context: RequestContext): Promise<boolean> {
  await started;
  return util.geometryProvider!.clearCache(context);
}

/**
 * Which of these shapes aren't in the cache, by the ids they are stored
 * under (see GeometryProvider.missingShapes): js/missingShapes.js asks, to
 * make all of them again at once.
 */
async function missingShapes(
  ids: string[],
  context: RequestContext,
): Promise<string[]> {
  await started;
  return util.geometryProvider!.missingShapes(ids, context);
}

async function sweepCache(
  shapesToRetain: Set<AbundanceObject>,
  context: RequestContext,
): Promise<number> {
  await started;

  // Filter down to the set of distinct geometry ids from the given abundance objects
  // Callers pass an array at runtime despite the Set type, so count via spread.
  console.warn(
    `[sweepCache] phase: collecting ids to retain from ${[...shapesToRetain].length} objects`,
  );
  reportCadProgress("sweepCache: collecting ids to retain");
  const idsToRetainSet = new Set<string>();
  for (const abundanceObj of shapesToRetain) {
    for (const leaf of await util.flattenAssembly(abundanceObj)) {
      idsToRetainSet.add(leaf.geometry);
    }
  }

  return util.geometryProvider!.sweepCache(idsToRetainSet, context);
}

/**
 * Brings a reference file (an image, PDF or 3D model; see references.ts) into
 * the geometry cache and returns the leaf naming it. The main thread reads the
 * file to describe it (`info`); this stores its bytes under their hash.
 *
 * @param file - The file
 * @param resources - A .gltf's other files, by their path in the .gltf
 * @param geometryType - "image", "pdf" or "gltf"
 * @param info - How it is drawn; contentBounds are in the file's own units
 * @param placement - Scale from the file's units to the project's, then
 *   rotation in degrees about X, Y and Z (a glTF's Y-up to Z-up)
 */
async function importReference(
  file: Blob,
  resources: Record<string, Blob> | undefined,
  geometryType: ReferenceGeometryType,
  info: ReferenceInfo,
  placement: { scale?: number; rotation?: [number, number, number] },
  context: RequestContext,
): Promise<AbundanceLeaf> {
  await started;
  if (!isReferenceType(geometryType)) {
    throw new Error("Not a reference geometry type: " + geometryType);
  }
  const fileKey = await referenceFileKey(file, resources);
  await util.geometryProvider!.storeReferenceFile(
    fileKey,
    file,
    resources,
    context,
  );
  const [rx, ry, rz] = placement.rotation ?? [0, 0, 0];
  const geometry = transformId(
    referenceBaseId(fileKey, placement.scale ?? 1),
    rotationXYZ(rx, ry, rz),
  );
  return {
    geometry,
    geometryType,
    plane: util.XYPlane,
    color: util.defaultColor,
    tags: [],
    bom: [],
    metadata: { reference: info },
  };
}

/** The cache key of a reference file: a hash of it and any files it loads. */
async function referenceFileKey(
  file: Blob,
  resources: Record<string, Blob> | undefined,
): Promise<string> {
  const hex = async (data: BufferSource) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  let key = await hex(await file.arrayBuffer());
  const paths = Object.keys(resources ?? {}).sort();
  if (paths.length) {
    const parts = [key];
    for (const path of paths) {
      parts.push(path, await hex(await resources![path].arrayBuffer()));
    }
    key = await hex(new TextEncoder().encode(parts.join("\n")));
  }
  return "file-" + key;
}

/**
 * The stored file of a reference, by its file key, or undefined if it isn't
 * in the cache.
 */
async function getReferenceFile(
  fileKey: string,
  context: RequestContext,
): Promise<{ file: Blob; resources?: Record<string, Blob> } | undefined> {
  await started;
  const record = await util.geometryProvider!.getReferenceFile(
    fileKey,
    context,
  );
  return record
    ? { file: record.file, resources: record.resources }
    : undefined;
}

/**
 * How each worker method treats references (images, PDFs, models), which
 * aren't shapes:
 * - "reject": the method needs shapes, so a reference in any input is an
 *   error naming the operation.
 * - "skip": the method makes something only shapes have (a cut layout,
 *   G-code, an export), so references are left out of its inputs.
 * Methods not listed handle references themselves (move, rotate, scale,
 * bounds, tags) or never see them.
 */
const REFERENCE_POLICY: Record<string, ["reject", string] | ["skip"]> = {
  assembly: ["reject", "An Assembly with Make Disjoint turned on"],
  chamfer: ["reject", "Chamfer"],
  difference: ["reject", "Difference"],
  extrude: ["reject", "Extrude"],
  fillet: ["reject", "Fillet"],
  fusion: ["reject", "Fusion"],
  intersect: ["reject", "Intersection"],
  loftShapes: ["reject", "Loft"],
  shrinkWrapSketches: ["reject", "Shrink Wrap"],
  createAndDisplayDefaultLayout: ["skip"],
  displayLayout: ["skip"],
  displayOrientation: ["skip"],
  downExport: ["skip"],
  exportMeshes: ["skip"],
  exportPieces: ["skip"],
  findFlatFaces: ["skip"],
  layout: ["skip"],
  orient: ["skip"],
  restingFaces: ["skip"],
  visExport: ["skip"],
};

/** `fn`, named `name`, with REFERENCE_POLICY applied to its arguments. */
function withReferencePolicy<F extends (...args: any[]) => any>(
  name: string,
  fn: F,
): F {
  const policy = REFERENCE_POLICY[name];
  if (!policy) return fn;
  return ((...args: unknown[]) => {
    if (policy[0] === "reject") {
      util.rejectReferences(policy[1], args);
      return fn(...args);
    }
    return fn(
      ...args.map((arg) =>
        Array.isArray(arg)
          ? arg.map((item) => util.withoutReferences(item))
          : util.withoutReferences(arg),
      ),
    );
  }) as F;
}

// Expose a function to get a point as a tuple of [x, y, z] coordinates
async function getAsPoint3D(
  geometry: string,
  context: RequestContext,
): Promise<[number, number, number]> {
  await started;
  return (
    await util.geometryProvider!._getAsPoint(geometry, context)
  ).asTuple();
}

if (
  typeof self !== "undefined" &&
  typeof self.addEventListener === "function" &&
  process.env.NODE_ENV !== "test"
) {
  // Forward worker-thread logs to the main thread so they can be captured in a
  // System State Report. The main-thread console interceptor cannot see logs
  // that originate here (batch-operation leak warnings, OCCT failures), which
  // makes stalled-worker bugs hard to diagnose. CadWorkerManager listens for
  // `__abundanceWorkerLog` messages; comlink ignores them.
  const forwardWorkerLog = (level: string, args: unknown[]): void => {
    try {
      const message = args
        .map((a) => {
          if (a instanceof Error) {
            return a.stack || a.message;
          }
          if (typeof a === "object") {
            try {
              return JSON.stringify(a);
            } catch {
              return String(a);
            }
          }
          return String(a);
        })
        .join(" ");
      (self as unknown as Worker).postMessage({
        __abundanceWorkerLog: {
          level,
          message,
          timestamp: new Date().toISOString(),
        },
      });
    } catch {
      // Never let diagnostics forwarding break the worker.
    }
  };

  const originalError = console.error.bind(console);
  const originalWarn = console.warn.bind(console);
  console.error = (...args: unknown[]) => {
    forwardWorkerLog("error", args);
    originalError(...args);
  };
  console.warn = (...args: unknown[]) => {
    forwardWorkerLog("warn", args);
    originalWarn(...args);
  };
  // Converting the error also reports an OpenCascade crash to the main thread.
  self.addEventListener("error", (event) => {
    util.toCloneableError(event.error);
    forwardWorkerLog("error", [
      event.message || event.error || "uncaught worker error",
    ]);
  });
  self.addEventListener("unhandledrejection", (event) => {
    const reason = (event as PromiseRejectionEvent).reason;
    util.toCloneableError(reason);
    forwardWorkerLog("error", ["unhandledrejection:", reason]);
  });

  const handlers = {
    importReference,
    getReferenceFile,
    importingSTEP,
    importingSTL,
    importingSVG,
    clearCache,
    clearRotateCache,
    circle,
    code,
    regularPolygon,
    rectangle,
    extrude,
    fusion,
    visExport,
    downExport,
    exportMeshes,
    exportPieces,
    shrinkWrapSketches,
    move,
    rotate,
    scale,
    fillet,
    findFlatFaces,
    chamfer,
    difference,
    layout,
    displayLayout,
    partFootprints,
    orient,
    displayOrientation,
    restingFaces,
    createAndDisplayDefaultLayout,
    intersect,
    compareShapes,
    stopComparing,
    assembly,
    loftShapes,
    text,
    vertex,
    resetView,
    visualizeGcodeIncremental,
    getBoundingBox,
    measureParts,
    findCopies,
    isAssembly,
    extractParts,
    missingShapes,
    sweepCache,
    getAsPoint3D,
    setBadCuts,
    getReplicadLiveCounts,
    enableCreationStackTracking,
    disableCreationStackTracking,
    getTopFinalizedSites,
    enableDebugSerialMode,
    disableDebugSerialMode,
  };

  // Gate EVERY exposed worker method on `started` (OCCT WASM init). Until
  // util.init() resolves, `util.geometryProvider` is undefined and most methods
  // access it directly (actions/interaction/shapes/code all do). On the initial
  // worker init finishes before any real work, but on a worker RESTART (e.g. the
  // 90s inactivity timeout firing on a large project), CadWorkerManager
  // re-dispatches queued calls to the fresh worker immediately — those could run
  // before init completed and fail with "util.geometryProvider is undefined"
  // (observed as many Code atoms erroring only in large projects). Awaiting an
  // already-resolved `started` is a no-op, so methods that also await it
  // internally are unaffected. This is a single choke point instead of relying
  // on each method to remember the guard (executeCode did not).
  //
  // The same choke point converts thrown OpenCascade exceptions, which Comlink
  // can't send to the main thread, into readable Errors.
  const guardedHandlers = Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      (...args: unknown[]) => {
        const fn = withReferencePolicy(
          name,
          handler as (...a: unknown[]) => unknown,
        );
        const guarded = () =>
          started
            .then(() => fn(...args))
            .catch((error) => {
              throw util.toCloneableError(error);
            });
        if (!_debugSerialMode) return guarded();
        // Serial mode: chain onto the queue, snapshot before+after, log delta.
        const task = _serialQueue.then(async () => {
          const before = _takeSnapshot();
          try {
            return await guarded();
          } finally {
            _logTaskMetrics(name, before, _takeSnapshot());
          }
        });
        // Store the settled tail so the next task chains onto it, not the
        // current one — prevents a rejected task from blocking the queue.
        _serialQueue = task.then(
          () => {},
          () => {},
        );
        return task;
      },
    ]),
  );

  expose(guardedHandlers);
}

// Export functions for testing and ES module environments
export {
  REFERENCE_POLICY,
  withReferencePolicy,
  importReference,
  getReferenceFile,
  assembly,
  chamfer,
  circle,
  clearCache,
  clearRotateCache,
  code,
  compareShapes,
  createAndDisplayDefaultLayout,
  difference,
  displayLayout,
  partFootprints,
  downExport,
  exportMeshes,
  exportPieces,
  extractParts,
  extrude,
  fillet,
  findFlatFaces,
  getBoundingBox,
  measureParts,
  findCopies,
  importingSTEP,
  importingSTL,
  readSTLAsSolid,
  importingSVG,
  intersect,
  isAssembly,
  layout,
  loftShapes,
  missingShapes,
  move,
  rectangle,
  regularPolygon,
  rotate,
  scale,
  shrinkWrapSketches,
  started,
  sweepCache,
  text,
  vertex,
  visExport,
  visualizeGcodeIncremental,
  getAsPoint3D,
};
