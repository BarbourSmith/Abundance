/**
 * What changed between two versions of a model.
 *
 * Most parts of a model are the same from one version to the next, and
 * booleans on a whole model take minutes, so only the parts that changed are
 * cut against each other:
 * 1. A part nothing was done to has the same geometry id in both versions.
 * 2. A part made or cut differently, but with the same result, has another id
 *    and the same measurements (see shapeFingerprint.ts).
 * 3. What's left is cut by the parts of the other version it could touch.
 */
import * as replicad from "replicad";
import * as util from "./util";
import { AbundanceLeaf, AbundanceObject } from "./util";
import { RequestContext } from "./geometryProvider";
import { difference } from "./interaction";
import { releaseShape } from "./occtWorkarounds";
import { reportCadProgress } from "./progress";
import {
  ShapeFingerprint,
  fingerprint,
  sameFingerprint,
} from "./shapeFingerprint";

/** Leaves here have no tags, apart from KEEP_OUT on the keep outs. */
interface ShapeComparison {
  /** What only the older version has. */
  removed: AbundanceLeaf[];
  /** What only the newer version has. */
  added: AbundanceLeaf[];
  /** What both versions have. */
  unchanged: AbundanceLeaf[];
  /**
   * How many changed parts weren't cut, so they're whole in both removed and
   * added although some of them may be unchanged.
   */
  uncut: number;
}

/** Geometry that can be cut. Anything else is either in a version or not. */
const CUTTABLE: readonly string[] = ["replicad.Shape3D", "replicad.Drawing"];

/** Marks space to keep clear rather than a part. Covers all of a branch. */
const KEEP_OUT = "keepout";

/**
 * How long to spend cutting parts. When nearly every part of a big model
 * moved, cutting them all takes many minutes and shows little more than the
 * whole parts do.
 */
const CUTTING_TIME_MS = 20_000;

/** How many times stopComparing was called. */
let stops = 0;

/**
 * Stop the comparisons that are running: the user went on to something else,
 * which would have to wait for them.
 */
function stopComparing(): void {
  stops += 1;
}

function isEmpty(leaf: AbundanceLeaf): boolean {
  return leaf.geometry === util.geometryProvider!.EMPTY_SHAPE_SENTINEL;
}

function leavesOf(
  shape: AbundanceObject | null,
  inKeepOut = false,
): AbundanceLeaf[] {
  if (!shape) return [];
  const isKeepOut = inKeepOut || !!shape.tags?.includes(KEEP_OUT);
  if (!util.isLeaf(shape)) {
    return shape.geometry.flatMap((child) => leavesOf(child, isKeepOut));
  }
  return isEmpty(shape)
    ? []
    : [{ ...shape, tags: isKeepOut ? [KEEP_OUT] : [] }];
}

/** Solids are compared with solids, sketches with sketches, and so on. */
function leafKind(leaf: AbundanceLeaf): string {
  return [leaf.geometryType, ...leaf.tags].join(" ");
}

/** The same for two leaves made the same way in the same place. */
function leafKey(leaf: AbundanceLeaf): string {
  // A sketch's id doesn't say which plane it lies on
  const plane =
    leaf.geometryType === "replicad.Drawing"
      ? util.stableStringify(leaf.plane)
      : "";
  return [leafKind(leaf), leaf.geometry, plane].join("|");
}

/**
 * Takes the leaves that have a match in `others` out of `leaves`. Each of
 * `others` matches one leaf at most, and is taken out of `others` with it.
 * @returns The leaves that had a match
 */
function pairOff(
  leaves: AbundanceLeaf[],
  others: AbundanceLeaf[],
  bucketOf: (leaf: AbundanceLeaf) => string,
  matches: (a: AbundanceLeaf, b: AbundanceLeaf) => boolean = () => true,
): AbundanceLeaf[] {
  const buckets = new Map<string, AbundanceLeaf[]>();
  for (const other of others) {
    const bucket = bucketOf(other);
    if (!buckets.has(bucket)) buckets.set(bucket, []);
    buckets.get(bucket)!.push(other);
  }
  const paired: AbundanceLeaf[] = [];
  const taken = new Set<AbundanceLeaf>();
  const unpaired = leaves.filter((leaf) => {
    const candidates = buckets.get(bucketOf(leaf)) ?? [];
    const index = candidates.findIndex((other) => matches(leaf, other));
    if (index < 0) return true;
    taken.add(candidates.splice(index, 1)[0]);
    paired.push(leaf);
    return false;
  });
  leaves.splice(0, leaves.length, ...unpaired);
  others.splice(
    0,
    others.length,
    ...others.filter((other) => !taken.has(other)),
  );
  return paired;
}

/** Measures every solid among the leaves, by geometry id. */
async function measureSolids(
  leaves: AbundanceLeaf[],
  context: RequestContext,
  checkWanted: () => void,
): Promise<Map<string, ShapeFingerprint>> {
  const ids = new Set(
    leaves
      .filter((leaf) => leaf.geometryType === "replicad.Shape3D")
      .map((leaf) => leaf.geometry),
  );
  const measured = new Map<string, ShapeFingerprint>();
  let done = 0;
  for await (const group of util.geometryProvider!.loadEach(
    [...ids],
    context,
  )) {
    checkWanted();
    for (const [id, entry] of group) {
      done += 1;
      reportCadProgress(`measuring part ${done}/${ids.size}`);
      if (!entry) continue;
      try {
        measured.set(id, fingerprint(entry.shape as replicad.Shape3D));
      } catch (error) {
        console.warn("Couldn't measure a part to compare it:", error);
      } finally {
        releaseShape(entry.shape);
      }
    }
  }
  return measured;
}

/**
 * Compare the output of two versions of a model.
 * @param before - The older version's output, or null if it has none
 * @param after - The newer version's output, or null if it has none
 */
async function compareShapes(
  before: AbundanceObject | null,
  after: AbundanceObject | null,
  context: RequestContext,
  cuttingTime: number = CUTTING_TIME_MS,
): Promise<ShapeComparison> {
  const stopsBefore = stops;
  const checkWanted = () => {
    if (stops !== stopsBefore) throw new Error("The comparison was stopped");
  };
  await util.init();
  const provider = util.geometryProvider!;
  const oldParts = leavesOf(before);
  const newParts = leavesOf(after);

  // As one batch, the parts stay loaded between cuts, and the result is kept
  // for the next time these two versions are compared
  const versions = [oldParts, newParts].map((parts) => parts.map(leafKey));
  const batch = await provider.startBatchOperation(
    context,
    `compare-${util.hashStringWide(JSON.stringify(versions))}`,
  );
  if (util.isAbundanceObject(batch)) return asComparison(batch);
  try {
    const comparison = await compareParts(
      oldParts,
      newParts,
      batch,
      context,
      cuttingTime,
      checkWanted,
    );
    await provider.endBatchOperation(batch, asAssembly(comparison));
    return comparison;
  } catch (error) {
    provider.cleanupBatchWithoutCaching(batch);
    throw error;
  }
}

async function compareParts(
  oldParts: AbundanceLeaf[],
  newParts: AbundanceLeaf[],
  batch: RequestContext,
  context: RequestContext,
  cuttingTime: number,
  checkWanted: () => void,
): Promise<ShapeComparison> {
  const unchanged = pairOff(newParts, oldParts, leafKey);

  // Outside the batch, so that only the parts to cut are kept in memory
  const measured = await measureSolids(
    [...oldParts, ...newParts],
    context,
    checkWanted,
  );
  unchanged.push(
    ...pairOff(
      newParts,
      oldParts,
      (leaf) =>
        `${leafKind(leaf)} ${measured.get(leaf.geometry)?.counts ?? leaf.geometry}`,
      (a, b) => {
        const [x, y] = [measured.get(a.geometry), measured.get(b.geometry)];
        return !!x && !!y && sameFingerprint(x, y);
      },
    ),
  );

  const removed: AbundanceLeaf[] = [];
  const added: AbundanceLeaf[] = [];
  let uncut = 0;

  /** `leaf` without what it shares with `others`. */
  const without = async (leaf: AbundanceLeaf, others: AbundanceLeaf[]) =>
    (await difference(leaf, util.assemblyOf(others), batch)) as AbundanceLeaf;

  // Cuts only need the parts whose bounding boxes touch
  const bounded = (leaves: AbundanceLeaf[]) =>
    Promise.all(
      leaves.map((leaf) =>
        CUTTABLE.includes(leaf.geometryType)
          ? util.withAssemblyBoundingBoxes(leaf, batch)
          : leaf,
      ),
    ) as Promise<AbundanceLeaf[]>;
  const changed = {
    old: await bounded(oldParts),
    new: await bounded(newParts),
  };
  const jobs = [
    ...changed.old.map((leaf) => ({ leaf, isNew: false })),
    ...changed.new.map((leaf) => ({ leaf, isNew: true })),
  ].map(({ leaf, isNew }) => ({
    leaf,
    isNew,
    cutters: !CUTTABLE.includes(leaf.geometryType)
      ? []
      : (isNew ? changed.old : changed.new).filter(
          (other) =>
            leafKind(other) === leafKind(leaf) &&
            util.boundsOverlap(leaf.boundingBox, other.boundingBox),
        ),
  }));
  // The quickest first, to get through as many as possible in the time
  jobs.sort((a, b) => a.cutters.length - b.cutters.length);

  const deadline = performance.now() + cuttingTime;
  for (const [index, { leaf, isNew, cutters }] of jobs.entries()) {
    checkWanted();
    reportCadProgress(`comparing part ${index + 1}/${jobs.length}`);
    const onlyHere = isNew ? added : removed;
    if (cutters.length === 0) {
      onlyHere.push(leaf);
      continue;
    }
    if (performance.now() > deadline) {
      onlyHere.push(leaf);
      uncut += 1;
      continue;
    }
    try {
      const rest = await without(leaf, cutters);
      const shared =
        rest.geometry === leaf.geometry
          ? null // nothing was cut off it
          : isEmpty(rest)
            ? leaf
            : isNew
              ? await without(leaf, [rest])
              : null;
      if (!isEmpty(rest)) onlyHere.push(rest);
      // What's shared is in both versions; count it once, from the newer one
      if (isNew && shared && !isEmpty(shared)) unchanged.push(shared);
    } catch (error) {
      console.warn("Couldn't compare a part between versions:", error);
      onlyHere.push(leaf);
      uncut += 1;
    }
  }
  return { removed, added, unchanged, uncut };
}

/** A comparison as the one object a batch can store, and back. */
function asAssembly(comparison: ShapeComparison): AbundanceObject {
  const { removed, added, unchanged, uncut } = comparison;
  return {
    ...util.EMPTY_ASSEMBLY,
    geometry: [removed, added, unchanged].map((leaves) => ({
      ...util.EMPTY_ASSEMBLY,
      geometry: leaves,
    })) as AbundanceObject[],
    metadata: { uncut },
  } as AbundanceObject;
}

function asComparison(assembly: AbundanceObject): ShapeComparison {
  const [removed, added, unchanged] = (
    assembly.geometry as AbundanceObject[]
  ).map((branch) => branch.geometry as unknown as AbundanceLeaf[]);
  return { removed, added, unchanged, uncut: assembly.metadata?.uncut ?? 0 };
}

export { compareShapes, stopComparing, ShapeComparison };
