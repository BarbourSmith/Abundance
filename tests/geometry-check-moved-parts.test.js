// The editor asks the mesh worker whether each part an atom made is valid.
// A part that was only moved or rotated is the stored shape it was moved
// from, placed somewhere else, and is as valid as that shape. Checking it
// again loaded the stored shape again, once for every place a part had been
// moved to: on a large assembly that was most of the checks, and loading a
// large shape over and over is what took the mesh worker's memory past 1 GB
// during a first load.
//
// Run: npx vitest run --config=vitest.headless.config.ts tests/geometry-check-moved-parts.test.js

import { beforeEach, describe, expect, it, vi } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";
import {
  checkAtomGeometry,
  forgetGeometryChecks,
} from "../src/js/geometryCheck.js";
import {
  rotationXYZ,
  transformId,
  translation,
} from "../src/worker/lazyTransform.ts";

const leaf = (id) => ({ geometry: id, geometryType: "replicad.Shape3D" });

/** An atom with this value, made from these input values. */
function atom(project, value, inputValues = []) {
  return {
    value,
    inputs: inputValues.map((input) => ({
      getState: () => ({ value: input }),
    })),
    warning: null,
    getContext: () => ({ project }),
    setGeometryWarning(message) {
      this.warning = message;
    },
  };
}

// Checks run one after another; forgetting another project waits for them.
const checksDone = () => forgetGeometryChecks("no-such-project");

describe("the geometry check", () => {
  let project;
  let invalid;
  let findInvalidParts;

  beforeEach(() => {
    project = `moved-parts-${Date.now()}-${Math.random()}`;
    invalid = [];
    findInvalidParts = vi.fn(async (ids) => ({
      checked: ids,
      invalid: ids.filter((id) => invalid.includes(id)),
    }));
    GlobalVariables.pool = { proxy: async () => ({ findInvalidParts }) };
  });

  it("doesn't check a part again where it has been moved to", async () => {
    const part = leaf("part");
    const made = atom(project, part);
    checkAtomGeometry(made, made.value);
    await checksDone();
    expect(findInvalidParts).toHaveBeenCalledTimes(1);
    expect(findInvalidParts.mock.calls[0][0]).toEqual(["part"]);

    // Moved, then turned: the same stored shape both times
    const movedId = transformId("part", translation(10, 0, 5));
    const moved = atom(project, leaf(movedId), [part]);
    checkAtomGeometry(moved, moved.value);
    const turned = atom(
      project,
      leaf(transformId(movedId, rotationXYZ(0, 0, 90))),
      [moved.value],
    );
    checkAtomGeometry(turned, turned.value);
    await checksDone();
    expect(findInvalidParts).toHaveBeenCalledTimes(1);
    expect(moved.warning).toBeNull();
    expect(turned.warning).toBeNull();
  });

  it("checks a new shape once, however many copies of it an atom makes", async () => {
    invalid = ["post"];
    const copies = [0, 50, 100].map((x) =>
      leaf(transformId("post", translation(x, 0, 0))),
    );
    const pattern = atom(project, { geometry: copies });
    checkAtomGeometry(pattern, pattern.value);
    await checksDone();
    expect(findInvalidParts).toHaveBeenCalledTimes(1);
    expect(findInvalidParts.mock.calls[0][0]).toEqual(["post"]);
    // Every copy is as broken as the shape it is a copy of
    expect(pattern.warning).toMatch(/all 3 parts this atom made/);
  });

  it("flags the atom that made a broken part, not the one that moved it", async () => {
    invalid = ["part"];
    const made = atom(project, leaf("part"));
    checkAtomGeometry(made, made.value);
    const moved = atom(
      project,
      leaf(transformId("part", translation(0, 0, 20))),
      [made.value],
    );
    checkAtomGeometry(moved, moved.value);
    await checksDone();
    expect(made.warning).toMatch(/Broken geometry/);
    expect(moved.warning).toBeNull();
    expect(findInvalidParts).toHaveBeenCalledTimes(1);
  });

  it("still checks a part an atom changed", async () => {
    const part = leaf("part");
    const made = atom(project, part);
    checkAtomGeometry(made, made.value);
    // A cut makes a new stored shape, here also moved
    const cut = atom(
      project,
      leaf(transformId("part-with-a-hole", translation(1, 2, 3))),
      [part],
    );
    checkAtomGeometry(cut, cut.value);
    await checksDone();
    expect(findInvalidParts.mock.calls.map((call) => call[0])).toEqual([
      ["part"],
      ["part-with-a-hole"],
    ]);
  });
});
