import { CanvasTexture, SRGBColorSpace } from "three";

/**
 * Matcap images for the materials drawn with a matcap (see materials.js).
 * A matcap shades a part from a picture of a lit sphere, without lights, so
 * a material is just another picture and parts of one material still merge
 * into one mesh. The part's colour tints the picture.
 *
 * "default" has no picture: three.js shades it with its own soft gradient,
 * as parts have always looked.
 */

let metal = null;

/** A brushed-metal sphere: a bright sky above, a dark horizon, a pale floor. */
function drawMetal() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const c = canvas.getContext("2d");

  const sky = c.createLinearGradient(0, 0, 0, size);
  sky.addColorStop(0, "#ffffff");
  sky.addColorStop(0.3, "#d8dde2");
  sky.addColorStop(0.47, "#6d737a");
  sky.addColorStop(0.53, "#2e3237");
  sky.addColorStop(0.75, "#8a9096");
  sky.addColorStop(1, "#c9ced3");
  c.fillStyle = sky;
  c.fillRect(0, 0, size, size);

  // A sharp highlight up and to the left
  const glint = c.createRadialGradient(
    size * 0.33,
    size * 0.28,
    0,
    size * 0.33,
    size * 0.28,
    size * 0.22,
  );
  glint.addColorStop(0, "rgba(255,255,255,0.95)");
  glint.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = glint;
  c.fillRect(0, 0, size, size);

  // Darker towards the rim, as a curved metal surface reflects less sky there
  const rim = c.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.3,
    size / 2,
    size / 2,
    size * 0.5,
  );
  rim.addColorStop(0, "rgba(0,0,0,0)");
  rim.addColorStop(1, "rgba(0,0,0,0.45)");
  c.fillStyle = rim;
  c.fillRect(0, 0, size, size);

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/**
 * The matcap picture for a material, or undefined for three.js's default.
 * Each picture is made once and shared.
 * @param {string} material
 */
export function matcapFor(material) {
  if (material !== "metal" || typeof document === "undefined") return undefined;
  metal ??= drawMetal();
  return metal;
}
