// How many steps the picture's longest side has. It is shown about 250 pixels
// wide, so finer detail would only make it slower to draw.
const STEPS = 500;

/**
 * A small picture of a sheet's toolpaths seen from above, as an SVG path.
 * Passes that repeat the same line deeper down are drawn once.
 * @param {import("three").Object3D} toolpaths - From GCodeLoader, with the
 *   sheet's centre at the origin when its size is given
 * @param {number[]|null} sheetSize - Width and height, or null to fit the
 *   picture to what is cut
 * @returns {{path: string, viewBox: number[], sheet: boolean}|null} null when
 *   nothing is cut
 */
export function toolpathPicture(toolpaths, sheetSize) {
  const lines = [];
  toolpaths.traverse(({ name, geometry }) => {
    const positions = name.startsWith("path") && geometry?.attributes.position;
    if (positions) lines.push(positions);
  });

  let [left, right, bottom, top] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const points of lines) {
    for (let i = 0; i < points.count; i++) {
      left = Math.min(left, points.getX(i));
      right = Math.max(right, points.getX(i));
      bottom = Math.min(bottom, points.getY(i));
      top = Math.max(top, points.getY(i));
    }
  }
  if (!(right >= left)) return null;
  if (sheetSize) {
    const [width, height] = sheetSize;
    [left, right] = [-width / 2, width / 2];
    [bottom, top] = [-height / 2, height / 2];
  }

  const step = Math.max(right - left, top - bottom) / STEPS || 1;
  const drawn = new Set();
  let path = "";
  let end = "";
  for (const points of lines) {
    // SVG's y goes down
    const at = (i) =>
      `${Math.round((points.getX(i) - left) / step)} ${Math.round((top - points.getY(i)) / step)}`;
    let from = null;
    for (let i = 0; i < points.count; i += 2) {
      // Short lines add up until they reach the next step
      const start = at(i);
      if (from === null || i === 0 || at(i - 1) !== start) from = start;
      const to = at(i + 1);
      if (from === to) continue;
      const line = from < to ? `${from},${to}` : `${to},${from}`;
      if (!drawn.has(line)) {
        drawn.add(line);
        path += `${end === from ? "" : `M${from}`}L${to}`;
        end = to;
      }
      from = to;
    }
  }
  return {
    path,
    viewBox: [0, 0, (right - left) / step, (top - bottom) / step],
    sheet: Boolean(sheetSize),
  };
}
