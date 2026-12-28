import fs from "node:fs";
import * as replicad from "replicad";
import { describe, expect, it } from "vitest";
import { CODE_ATOM_GUIDE_PATH } from "../mcpServer.js";

/**
 * Where the guide's lists say each kind of value comes from: `pen` is what
 * replicad.draw() returns, `drawing` what a pen's close() returns, `sketch`
 * what sketchOnPlane() returns, and `shape` a solid.
 */
const RECEIVERS = {
  replicad,
  pen: replicad.DrawingPen.prototype,
  drawing: replicad.Drawing.prototype,
  sketch: replicad.Sketch.prototype,
  shape: replicad.Solid.prototype,
};

describe("the code atom guide", () => {
  // Agents copy the guide's calls into Code atoms, where a misspelled one
  // fails only when the code runs ("... is not a function"). Its complete
  // examples run in tests/code-atom-guide.test.js.
  it("names only methods of the app's replicad", () => {
    const guide = fs.readFileSync(CODE_ATOM_GUIDE_PATH, "utf8");
    const calls = [
      ...guide.matchAll(/\b(replicad|pen|drawing|sketch|shape)\.(\w+)\(/g),
    ];
    expect(calls.length).toBeGreaterThan(30);
    const missing = calls
      .filter(
        ([, receiver, name]) => typeof RECEIVERS[receiver][name] !== "function",
      )
      .map(([call]) => call);
    expect(missing).toEqual([]);
  });
});
