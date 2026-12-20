import { afterEach, describe, expect, it } from "vitest";
import GlobalVariables from "../src/js/globalvariables.js";
import { layoutView } from "../src/js/arrangeAtoms.js";
import { canvasLayoutSize, sizeCanvas } from "../src/js/canvasResolution.js";
import Input from "../src/molecules/input.js";

const { canvas: previousCanvas, c: previousContext } = GlobalVariables;
afterEach(() => {
  GlobalVariables.canvas = previousCanvas;
  GlobalVariables.c = previousContext;
});

describe("canvas resolution", () => {
  it("stores one pixel per screen pixel and draws in CSS pixels", () => {
    const canvas = document.createElement("canvas");
    sizeCanvas(canvas, 400, 200, 2);
    expect([canvas.width, canvas.height]).toEqual([800, 400]);
    expect(canvasLayoutSize(canvas)).toEqual({ width: 400, height: 200 });

    // The bottom right CSS pixel covers the bottom right 2x2 stored pixels
    const context = canvas.getContext("2d");
    context.fillRect(399, 199, 1, 1);
    const alphaAt = (x, y) => context.getImageData(x, y, 1, 1).data[3];
    expect(alphaAt(798, 398)).toBe(255);
    expect(alphaAt(799, 399)).toBe(255);
    expect(alphaAt(797, 397)).toBe(0);
  });

  it("keeps atom positions and sizes the same at any pixel ratio", () => {
    const canvas = document.createElement("canvas");
    GlobalVariables.canvas = { current: canvas };
    GlobalVariables.c = canvas.getContext("2d");
    const measure = (ratio) => {
      sizeCanvas(canvas, 1200, 405.45, ratio);
      // A name long enough to be cut off at half the canvas
      const input = { name: "long name ".repeat(50) };
      Input.prototype.measure.call(input);
      return [
        GlobalVariables.widthToPixels(0.5),
        GlobalVariables.heightToPixels(0.5),
        GlobalVariables.pixelsToWidth(300),
        GlobalVariables.pixelsToHeight(100),
        GlobalVariables.atomSize,
        GlobalVariables.constrainToCanvasBordersPixels(5000, 5000),
        layoutView(),
        input.width,
      ];
    };
    const normal = measure(1);
    expect(normal[0]).toBe(600);
    expect(normal.at(-1)).toBe(600);
    expect(measure(2)).toEqual(normal);
    expect(measure(1.5)).toEqual(normal);
  });

  it("measures a canvas it didn't size by its own pixels", () => {
    const canvas = document.createElement("canvas");
    expect(canvasLayoutSize(canvas)).toEqual({ width: 300, height: 150 });
    expect(canvasLayoutSize(null)).toBeNull();
  });
});
