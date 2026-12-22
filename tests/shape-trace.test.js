/**
 * Finding an atom's solids in the finished model.
 *
 * Run: npx vitest run --config=vitest.headless.config.ts tests/shape-trace.test.js
 */
import { expect, it } from "vitest";
import { leavesOf, traceToOutput } from "../src/js/shapeTrace.js";

const leaf = (geometry) => ({ geometry });
const group = (...geometry) => ({ geometry });

/** An atom with a value and what is wired into it, in order. */
let nextId = 0;
function atom(value, ...sources) {
  const made = { uniqueID: ++nextId, value, output: { connectors: [] } };
  made.inputs = sources.map((source) => {
    const input = { parentMolecule: made };
    const connector = {
      attachmentPoint1: { parentMolecule: source },
      attachmentPoint2: input,
    };
    input.connectors = [connector];
    source.output.connectors.push(connector);
    return input;
  });
  return made;
}
/** The geometry of what `traceToOutput` finds with `last` as the output. */
function trace(from, last) {
  const output = atom(last.value, last);
  const molecule = { value: last.value, getOutputAtom: () => output };
  return [...traceToOutput(from, molecule)].map(({ geometry }) => geometry);
}

it("follows a part that is moved and then cut by an assembly", () => {
  const top = atom(leaf("top"));
  const legs = atom(group(leaf("leg-1"), leaf("leg-2")));
  const moved = atom(leaf("top moved"), top);
  const assembled = atom(
    group(group(leaf("leg-1 cut"), leaf("leg-2")), leaf("top cut")),
    legs,
    moved,
  );
  expect(trace(top, assembled)).toEqual(["top cut"]);
  expect(trace(legs, assembled)).toEqual(["leg-1 cut", "leg-2"]);
});

it("finds untouched solids whatever was done around them", () => {
  const screw = atom(leaf("screw"));
  const other = atom(leaf("other"));
  const picked = atom(
    group(leaf("a"), leaf("screw"), leaf("b"), leaf("screw")),
    other,
    screw,
  );
  expect(trace(screw, picked)).toEqual(["screw", "screw"]);
});

it("follows a part fused into another", () => {
  const a = atom(leaf("a"));
  const b = atom(leaf("b"));
  expect(trace(a, atom(leaf("a+b"), a, b))).toEqual(["a+b"]);
});

it("finds nothing when it can't tell, or nothing is connected", () => {
  const a = atom(group(leaf("a1"), leaf("a2")));
  expect(trace(a, atom(group(leaf("x"), leaf("y"), leaf("z")), a))).toEqual([]);
  expect(trace(atom(leaf("loose")), atom(leaf("x")))).toEqual([]);
  expect(leavesOf(null)).toEqual([]);
});
