/**
 * Triangulating a shape with many faces without the memory that takes when
 * it is done in one go.
 *
 * OpenCascade's mesher builds a working model of everything it is given
 * before it makes a single triangle, at 60 KB or more for every edge of
 * every face. One solid of 2,600 faces (a tube with 1,300 holes through its
 * wall) took 0.9 GB that way. The mesher gives the memory back, but
 * WebAssembly memory never shrinks, so the worker kept it for good.
 *
 * Here a shape with many faces is given to the mesher a run of faces at a
 * time, and the runs' triangles are joined into what one call would have
 * returned. The memory needed then depends on the run with the most edges
 * (at least the single face with the most) instead of on the whole shape.
 *
 * The result has to be the same triangles. A face is triangulated from its
 * own surface and the points along its edges, and the points along an edge
 * can depend on which of the faces that meet there are meshed with it: a
 * face that isn't flat may add points of its own. So after each run, every
 * edge it shares with an earlier run is compared: both runs must have put the
 * same points along it, which they do when no face had anything to add. If
 * an edge differs, the shape is meshed again in one go.
 *
 * To make that rare, two faces that aren't flat and share a curved edge are
 * kept in the same run where that still divides the shape well (see
 * chooseRuns).
 */

import * as replicad from "replicad";
import type { ShapeMesh } from "replicad";
import { releaseHandle, resetExplorer } from "./occtWorkarounds";
import { heartbeat } from "./progress";

type MeshOptions = { tolerance: number; angularTolerance: number };

/** A shape with more faces than this is triangulated in runs. */
export const MAX_FACES_AT_ONCE = 64;
/** About how many edges, counted once for each face they are on, to a run. */
export const EDGES_PER_RUN = 400;

/**
 * OpenCascade objects this file works with, made once and kept rather than
 * for every shape.
 */
type Tools = {
  oc: any;
  faceExplorer: any;
  edgeExplorer: any;
  location: any;
  builder: any;
};
let tools: Tools | undefined;

function getTools(): Tools {
  const oc = replicad.getOC() as any;
  if (tools?.oc !== oc) {
    tools = {
      oc,
      faceExplorer: new oc.TopExp_Explorer(),
      edgeExplorer: new oc.TopExp_Explorer(),
      location: new oc.TopLoc_Location(),
      builder: new oc.TopoDS_Builder(),
    };
  }
  return tools as Tools;
}

/** What dividing a shape's faces into runs needs to know of a face. */
export type FaceOutline = {
  /** True for a plane, which adds no points to its edges. */
  flat: boolean;
  /**
   * A number for each of the face's edges, as the face lists them. An edge
   * has the same number on every face it is on, and no other edge has it.
   */
  edgeIds: number[];
};

type FaceInfo = FaceOutline & {
  /** Handles of their own, released by the caller. */
  face: any;
  edges: any[];
};

/** True if the shape has more than `limit` faces, repeats included. */
function hasMoreFacesThan(shape: any, limit: number): boolean {
  const { oc, faceExplorer } = getTools();
  const { TopAbs_FACE, TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;
  let count = 0;
  try {
    faceExplorer.Init(shape, TopAbs_FACE, TopAbs_SHAPE);
    for (; count <= limit && faceExplorer.More(); faceExplorer.Next()) count++;
  } finally {
    // An explorer keeps the shape it explored until it is given another
    resetExplorer(faceExplorer);
  }
  return count > limit;
}

/**
 * Numbers edges so that an edge has the same number on every face it is on,
 * and no other edge has it. Edges are told apart with IsSame. Their hash codes
 * only narrow the search: two different edges sometimes share one. The edge
 * handles given must stay alive while the numbering is in use.
 *
 * OpenCascade's indexed map of shapes would do this, but can't be made in
 * this build: its base class, NCollection_BaseMap, isn't bound.
 */
function edgeNumbering(): (edge: any) => number {
  const { oc } = getTools();
  const byHashCode = new Map<number, { edge: any; id: number }[]>();
  let count = 0;
  return (edge) => {
    const code = oc.ReplicadShapeHasher.HashCode(edge, replicad.HASH_CODE_MAX);
    let sameCode = byHashCode.get(code);
    if (!sameCode) byHashCode.set(code, (sameCode = []));
    const known = sameCode.find((other) => other.edge.IsSame(edge));
    if (known) return known.id;
    sameCode.push({ edge, id: ++count });
    return count;
  };
}

/**
 * The faces of a shape in the order replicad's mesh() reports them, repeats
 * included, with their edges.
 */
function describeFaces(shape: any): FaceInfo[] {
  const { oc, faceExplorer, edgeExplorer, location } = getTools();
  const { TopAbs_FACE, TopAbs_EDGE, TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;
  const faces: FaceInfo[] = [];
  const numberOf = edgeNumbering();
  try {
    faceExplorer.Init(shape, TopAbs_FACE, TopAbs_SHAPE);
    for (; faceExplorer.More(); faceExplorer.Next()) {
      const current = faceExplorer.Current();
      const info: FaceInfo = {
        face: oc.TopoDS.Face(current),
        flat: false,
        edges: [],
        edgeIds: [],
      };
      releaseHandle(current);
      faces.push(info);

      // The mesher's own test for a face that adds no points to its edges
      const surface = oc.BRep_Tool.Surface(info.face, location);
      info.flat = Boolean(
        surface && !surface.isNull() && surface.IsInstance("Geom_Plane"),
      );
      surface?.delete();

      edgeExplorer.Init(info.face, TopAbs_EDGE, TopAbs_SHAPE);
      for (; edgeExplorer.More(); edgeExplorer.Next()) {
        const found = edgeExplorer.Current();
        const edge = oc.TopoDS.Edge(found);
        releaseHandle(found);
        info.edges.push(edge);
        info.edgeIds.push(numberOf(edge));
      }
    }
  } finally {
    resetExplorer(faceExplorer);
    resetExplorer(edgeExplorer);
  }
  return faces;
}

/** True if the edge is a straight line. */
function isStraight(edge: any): boolean {
  const { oc } = getTools();
  let curve: any;
  try {
    curve = new oc.BRepAdaptor_Curve(edge);
    return curve.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line;
  } catch {
    return false;
  } finally {
    curve?.delete();
  }
}

function releaseFaces(faces: FaceInfo[]): void {
  for (const info of faces) {
    info.edges.forEach(releaseHandle);
    releaseHandle(info.face);
  }
}

/**
 * The edges that tie faces together: those on more than one face that isn't
 * flat, unless `straight` (asked with a face's position and the edge's place
 * in its list) says the edge is a straight line. Faces that aren't flat add
 * their points to curved edges far more often than to straight ones.
 */
export function tyingEdges(
  faces: FaceOutline[],
  straight: (face: number, edge: number) => boolean,
): Set<number> {
  // For each edge, a face that isn't flat it is on, and whether there are more
  const seen = new Map<number, { face: number; edge: number; more: boolean }>();
  faces.forEach((face, i) => {
    if (face.flat) return;
    face.edgeIds.forEach((id, k) => {
      const first = seen.get(id);
      if (!first) seen.set(id, { face: i, edge: k, more: false });
      else if (first.face !== i) first.more = true;
    });
  });
  const tying = new Set<number>();
  for (const [id, { face, edge, more }] of seen) {
    if (more && !straight(face, edge)) tying.add(id);
  }
  return tying;
}

/**
 * Divides the faces into consecutive runs of about `edgesPerRun` edges, as
 * [from, to) positions. A run never ends between two faces that aren't flat
 * and share one of the `tying` edges, so it can be longer.
 */
export function runsOfFaces(
  faces: FaceOutline[],
  edgesPerRun: number,
  tying: Set<number> = new Set(),
): [number, number][] {
  // The last face that isn't flat on each tying edge
  const lastOn = new Map<number, number>();
  faces.forEach((face, i) => {
    if (face.flat) return;
    for (const id of face.edgeIds) if (tying.has(id)) lastOn.set(id, i);
  });
  const runs: [number, number][] = [];
  let start = 0;
  let edges = 0;
  // The last face tied to one already passed
  let reach = 0;
  faces.forEach((face, i) => {
    edges += face.edgeIds.length;
    reach = Math.max(reach, i);
    if (!face.flat) {
      for (const id of face.edgeIds) {
        reach = Math.max(reach, lastOn.get(id) ?? i);
      }
    }
    // Tied to a face further on, or room for more
    if (reach !== i || edges < edgesPerRun) return;
    runs.push([start, i + 1]);
    start = i + 1;
    edges = 0;
  });
  if (start < faces.length) runs.push([start, faces.length]);
  return runs;
}

/** The number of edges in the run with the most. */
function largestRun(faces: FaceOutline[], runs: [number, number][]): number {
  let largest = 0;
  for (const [from, to] of runs) {
    let edges = 0;
    for (let i = from; i < to; i++) edges += faces[i].edgeIds.length;
    largest = Math.max(largest, edges);
  }
  return largest;
}

/**
 * The runs to mesh the faces in. Faces tied by `tying` edges are kept
 * together, unless that leaves a run more than twice the size of the largest
 * there would be without. A tube with holes through its wall is tied
 * throughout that way, yet meshes the same in pieces; then the faces are
 * divided freely and the check on shared edges decides.
 */
export function chooseRuns(
  faces: FaceOutline[],
  edgesPerRun: number,
  tying: Set<number>,
): [number, number][] {
  const free = runsOfFaces(faces, edgesPerRun);
  if (tying.size === 0) return free;
  const tied = runsOfFaces(faces, edgesPerRun, tying);
  return largestRun(faces, tied) > 2 * largestRun(faces, free) ? free : tied;
}

/** The triangles of `shape` as replicad's mesh() reads them out. */
function extractFaces(oc: any, shape: any, options: MeshOptions): ShapeMesh {
  const data = oc.ReplicadMeshExtractor.extract(
    shape,
    options.tolerance,
    options.angularTolerance,
    false,
  );
  try {
    const buffer = oc.wasmMemory.buffer;
    const read = (
      Type:
        | Float32ArrayConstructor
        | Uint32ArrayConstructor
        | Int32ArrayConstructor,
      pointer: number,
      length: number,
    ) => Array.from(new Type(buffer, pointer >>> 0, length));
    const groups = read(
      Int32Array,
      data.getFaceGroupsPtr(),
      data.getFaceGroupsSize(),
    );
    const faceGroups: ShapeMesh["faceGroups"] = [];
    for (let i = 0; i < groups.length; i += 3) {
      faceGroups.push({
        start: groups[i],
        count: groups[i + 1],
        faceId: groups[i + 2],
      });
    }
    return {
      vertices: read(
        Float32Array,
        data.getVerticesPtr(),
        data.getVerticesSize(),
      ),
      normals: read(Float32Array, data.getNormalsPtr(), data.getNormalsSize()),
      triangles: read(
        Uint32Array,
        data.getTrianglesPtr(),
        data.getTrianglesSize(),
      ),
      faceGroups,
    };
  } finally {
    data.delete();
  }
}

/**
 * Notes the points the run just meshed put along each of the `shared` edges
 * of `faces`, in `pointsAlong`. False if an earlier run, or another face of
 * this one, put different points along one of them, or if they can't be
 * read.
 */
function sharedEdgesAgree(
  faces: FaceInfo[],
  shared: Set<number>,
  pointsAlong: Map<number, string>,
): boolean {
  const { oc, location } = getTools();
  for (const info of faces) {
    if (!info.edgeIds.some((id) => shared.has(id))) continue;
    const triangulation = oc.BRep_Tool.Triangulation(info.face, location, 0);
    try {
      if (!triangulation || triangulation.isNull()) return false;
      for (let k = 0; k < info.edges.length; k++) {
        const id = info.edgeIds[k];
        if (!shared.has(id)) continue;
        let polygon: any;
        let points: string;
        try {
          polygon = oc.BRep_Tool.PolygonOnTriangulation(
            info.edges[k],
            triangulation,
            location,
          );
          if (!polygon || polygon.isNull()) return false;
          // How many points, and where along the edge. Two are its ends.
          const count = polygon.NbNodes();
          const parts: number[] = [count];
          if (count > 2 && polygon.HasParameters()) {
            for (let n = 1; n <= count; n++) parts.push(polygon.Parameter(n));
          }
          points = parts.join(",");
        } finally {
          polygon?.delete();
        }
        const other = pointsAlong.get(id);
        if (other === undefined) pointsAlong.set(id, points);
        else if (other !== points) return false;
      }
    } finally {
      triangulation?.delete();
    }
  }
  return true;
}

/**
 * Triangulates a shape for display: what `shape.mesh(options)` returns, with
 * a shape of many faces meshed a run of faces at a time (see the top of this
 * file).
 *
 * The shape's faces are left triangulated, as mesh() leaves them, so
 * `shape.meshEdges(options)` can follow.
 */
export function meshFaces(
  shape: { wrapped: any; mesh: (options: MeshOptions) => ShapeMesh },
  options: MeshOptions,
  maxFacesAtOnce: number = MAX_FACES_AT_ONCE,
  edgesPerRun: number = EDGES_PER_RUN,
): ShapeMesh {
  // Most shapes have few faces and are meshed as they always were
  if (!shape.wrapped || !hasMoreFacesThan(shape.wrapped, maxFacesAtOnce)) {
    return shape.mesh(options);
  }
  const { oc, builder } = getTools();
  const faces = describeFaces(shape.wrapped);
  try {
    const tying = tyingEdges(faces, (face, edge) =>
      isStraight(faces[face].edges[edge]),
    );
    const runs = chooseRuns(faces, edgesPerRun, tying);
    if (runs.length < 2) return shape.mesh(options);

    // The edges that are on faces of more than one run
    const firstRun = new Map<number, number>();
    const shared = new Set<number>();
    runs.forEach(([from, to], run) => {
      for (let i = from; i < to; i++) {
        for (const id of faces[i].edgeIds) {
          const first = firstRun.get(id);
          if (first === undefined) firstRun.set(id, run);
          else if (first !== run) shared.add(id);
        }
      }
    });

    const mesh: ShapeMesh = {
      triangles: [],
      vertices: [],
      normals: [],
      faceGroups: [],
    };
    const pointsAlong = new Map<number, string>();
    for (const [from, to] of runs) {
      heartbeat("meshing");
      const run = new oc.TopoDS_Compound();
      let piece: ShapeMesh;
      try {
        builder.MakeCompound(run);
        for (let i = from; i < to; i++) builder.Add(run, faces[i].face);
        piece = extractFaces(oc, run, options);
      } finally {
        releaseHandle(run);
      }
      if (!sharedEdgesAgree(faces.slice(from, to), shared, pointsAlong)) {
        heartbeat("meshing");
        return shape.mesh(options);
      }
      // Each run numbers its points and triangle corners from zero
      const firstVertex = mesh.vertices.length / 3;
      const firstIndex = mesh.triangles.length;
      for (const v of piece.vertices) mesh.vertices.push(v);
      for (const n of piece.normals) mesh.normals.push(n);
      for (const t of piece.triangles) mesh.triangles.push(t + firstVertex);
      for (const group of piece.faceGroups) {
        mesh.faceGroups.push({ ...group, start: group.start + firstIndex });
      }
    }
    return mesh;
  } finally {
    releaseFaces(faces);
  }
}
