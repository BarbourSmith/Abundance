/**
 * Telling whether two solids have the same shape in the same place, however
 * each was made.
 *
 * A part's id changes with anything it was made from or cut by, so the same
 * part can have different ids in two versions of a model. A boolean between
 * the two could tell, but takes far longer than measuring both.
 */
import * as replicad from "replicad";
import { releaseHandle } from "./occtWorkarounds";

interface ShapeFingerprint {
  /** Numbers of faces and corners, which have to match exactly. */
  counts: string;
  /** Measurements, each with how far apart two equal shapes can be. */
  measures: { value: number; tolerance: number }[];
}

// Every corner adds cos(a x + b y + c z + d) to each of these sums. That makes
// them independent of the order OpenCascade lists corners in, while moving
// any one corner changes them. Volume, area and center of mass alone would
// miss a change such as turning a ring of bolt holes.
const CORNER_WAVES = [
  [1.13, 0.71, 1.93, 0.3],
  [0.57, 1.71, 0.83, 1.1],
  [1.97, 1.21, 0.47, 2.3],
];

/** Positions in two equal shapes can differ by about this much. */
const POSITION_TOLERANCE = 1e-5;
const RELATIVE_TOLERANCE = 1e-6;

function fingerprint(shape: replicad.Shape3D): ShapeFingerprint {
  const oc = replicad.getOC() as any;
  const { TopAbs_FACE, TopAbs_VERTEX, TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;

  let faces = 0;
  const faceExplorer = new oc.TopExp_Explorer(
    shape.wrapped,
    TopAbs_FACE,
    TopAbs_SHAPE,
  );
  for (; faceExplorer.More(); faceExplorer.Next()) faces += 1;
  faceExplorer.delete();

  // Each corner is listed once for every edge and face that meets there
  let corners = 0;
  const waves = CORNER_WAVES.map(() => 0);
  const explorer = new oc.TopExp_Explorer(
    shape.wrapped,
    TopAbs_VERTEX,
    TopAbs_SHAPE,
  );
  try {
    for (; explorer.More(); explorer.Next()) {
      const current = explorer.Current();
      const vertex = oc.TopoDS.Vertex(current);
      const point = oc.BRep_Tool.Pnt(vertex);
      const [x, y, z] = [point.X(), point.Y(), point.Z()];
      [point, vertex, current].forEach(releaseHandle);
      CORNER_WAVES.forEach(([a, b, c, d], i) => {
        waves[i] += Math.cos(a * x + b * y + c * z + d);
      });
      corners += 1;
    }
  } finally {
    explorer.delete();
  }

  const properties = replicad.measureShapeVolumeProperties(shape);
  const { volume, centerOfMass } = properties;
  properties.delete();
  const area = replicad.measureArea(shape);

  return {
    counts: `${faces} ${corners}`,
    measures: [
      { value: volume, tolerance: Math.abs(volume) * RELATIVE_TOLERANCE },
      { value: area, tolerance: area * RELATIVE_TOLERANCE },
      ...centerOfMass.map((value) => ({
        value,
        tolerance:
          10 * POSITION_TOLERANCE + Math.abs(value) * RELATIVE_TOLERANCE,
      })),
      ...waves.map((value) => ({
        value,
        tolerance: (corners + 10) * POSITION_TOLERANCE,
      })),
    ],
  };
}

function sameFingerprint(a: ShapeFingerprint, b: ShapeFingerprint): boolean {
  return (
    a.counts === b.counts &&
    a.measures.every(
      ({ value, tolerance }, i) =>
        Math.abs(value - b.measures[i].value) <= tolerance,
    )
  );
}

export { fingerprint, sameFingerprint, ShapeFingerprint };
