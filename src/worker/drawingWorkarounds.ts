import * as replicad from "replicad";

type Shape2D = replicad.Shape2D;

/**
 * replicad's intersect2D keeps only one hole of a sketch with holes.
 *
 * A sketch with holes is a CompoundBlueprint: its outline, then one blueprint
 * per hole. replicad's intersect2D (1.2.1, and unchanged on its main branch
 * on 2026-12-06) intersects one by intersecting its outline and cutting out
 * `blueprints[1]`, so every hole after the first is lost. Boards intersected
 * with a wall outline that had a door and a window cut out kept the window
 * and ran straight through the door.
 *
 * This is replicad's intersect2D with every hole cut out. Remove it once
 * replicad's own version keeps every hole, which
 * tests/intersect-keeps-all-holes.test.ts reports.
 */
export function intersect2D(first: Shape2D, second: Shape2D): Shape2D {
  if (first === null || second === null) {
    return null;
  }
  if (
    first instanceof replicad.Blueprint &&
    second instanceof replicad.Blueprint
  ) {
    return replicad.intersectBlueprints(first, second);
  }
  if (first instanceof replicad.Blueprints) {
    return mergeNonIntersecting(
      first.blueprints.map((bp) => intersect2D(bp, second)),
    );
  }
  if (first instanceof replicad.CompoundBlueprint) {
    return cutHoles(intersect2D(first.blueprints[0], second), first);
  }
  if (second instanceof replicad.Blueprints) {
    return mergeNonIntersecting(
      second.blueprints.map((bp) => intersect2D(first, bp)),
    );
  }
  if (second instanceof replicad.CompoundBlueprint) {
    return cutHoles(intersect2D(second.blueprints[0], first), second);
  }
  throw new Error("intersect 2D algorithm error");
}

/** `shape` with every hole of `withHoles` cut out of it. */
function cutHoles(
  shape: Shape2D,
  withHoles: replicad.CompoundBlueprint,
): Shape2D {
  return replicad.cut2D(
    shape,
    new replicad.Blueprints(withHoles.blueprints.slice(1)),
  );
}

/** replicad's own helper for this, which it doesn't export. */
function mergeNonIntersecting(shapes: Shape2D[]): Shape2D {
  const exploded = shapes.flatMap((shape) => {
    if (shape === null) return [];
    if (shape instanceof replicad.Blueprints) return shape.blueprints;
    return [shape];
  });
  if (exploded.length === 1) {
    return exploded[0];
  }
  return new replicad.Blueprints(exploded);
}

let installed = false;

/**
 * Patches replicad's Drawing.intersect to use the intersect2D above. Covers
 * the Intersection atom and Code atoms, which call it directly. Safe to call
 * more than once.
 */
export function installDrawingWorkarounds(): void {
  if (installed) return;
  installed = true;
  replicad.Drawing.prototype.intersect = function (
    this: replicad.Drawing,
    other: replicad.Drawing,
  ) {
    return new replicad.Drawing(
      intersect2D(innerShape(this), innerShape(other)),
    );
  };
}

function innerShape(drawing: replicad.Drawing): Shape2D {
  return (drawing as unknown as { innerShape: Shape2D }).innerShape;
}
