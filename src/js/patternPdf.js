import { formatSize } from "./BOM.js";
import { A4, LETTER, paperSize } from "./bomPdf.js";
import GlobalVariables from "./globalvariables.js";
import { Pdf } from "./pdf.js";

/** The choices of the Export atom's Page Size. */
export const PAGE_SIZES = ["One large page", "Letter", "A4"];

const INK = "#26232b";
const MUTED = "#6b6472";
const PURPLE = "#8d4bb0";

const MM = 72 / 25.4;
/** Blank paper around everything, as printers can't reach the edges. */
const MARGIN = 0.5 * 72;
/** How much of each page is printed again on the next, to tape them. */
const OVERLAP = 10 * MM;
/** Room around a piece, so that the line around it isn't cut in half. */
const ROOM = 1 * MM;
/** The space under a piece for its name and the box to check the size with. */
const FOOTER = 34 * MM;
/** The largest page a PDF can have, about 5 m. */
const LARGEST = 14400;

const NAME = { size: 13, bold: true, color: INK, leading: 17 };
const DETAIL = { size: 9.5, color: MUTED, leading: 13 };
const PAGE_NAME = { size: 13, bold: true, color: INK, leading: 16 };
const SMALL = { size: 8, color: MUTED, leading: 16 };

const isColor = (color) => /^#[0-9a-f]{6}$/i.test(color);

const turned = ({ width, height }) => ({ width: height, height: width });

/** 0 is A and 26 is AA. */
const rowName = (row) =>
  (row >= 26 ? rowName(Math.floor(row / 26) - 1) : "") +
  String.fromCharCode(65 + (row % 26));

/** Whether a line from a to b passes through a rectangle. */
function crosses([ax, ay], [bx, by], { left, bottom, right, top }) {
  let [from, to] = [0, 1];
  for (const [start, change, low, high] of [
    [ax, bx - ax, left, right],
    [ay, by - ay, bottom, top],
  ]) {
    if (change === 0) {
      if (start < low || start > high) return false;
      continue;
    }
    const [a, b] = [(low - start) / change, (high - start) / change];
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  return from <= to;
}

/** The lines around a loop. A curve is split up, which is close enough here. */
function edgesOf({ start, steps, closed }) {
  const points = [start];
  steps.forEach((step) => {
    const [x0, y0] = points[points.length - 1];
    if (step.length === 2) {
      points.push(step);
      return;
    }
    const [x1, y1, x2, y2, x3, y3] = step;
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      const [a, b, c, d] = [
        (1 - t) ** 3,
        3 * t * (1 - t) ** 2,
        3 * t * t * (1 - t),
        t ** 3,
      ];
      points.push([
        a * x0 + b * x1 + c * x2 + d * x3,
        a * y0 + b * y1 + c * y2 + d * y3,
      ]);
    }
  });
  if (closed) points.push(start);
  return points.slice(1).map((point, i) => [points[i], point]);
}

/** Whether a page shows any of a piece: its lines, or the paper inside it. */
function showsPiece(edges, page) {
  if (edges.some(([a, b]) => crosses(a, b, page))) return true;
  const [x, y] = [(page.left + page.right) / 2, (page.bottom + page.top) / 2];
  return (
    edges.filter(
      ([[ax, ay], [bx, by]]) =>
        ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay),
    ).length %
      2 ===
    1
  );
}

/** A piece with its positions in points instead of project units. */
function inPoints(piece, scale) {
  const scaled = (step) => step.map((value) => value * scale);
  const layers = piece.layers.map(({ color, shapes }) => ({
    color,
    shapes: shapes.map((loops) =>
      loops.map(({ start, steps, closed }) => ({
        start: scaled(start),
        steps: steps.map(scaled),
        closed,
      })),
    ),
  }));
  const [left, bottom, right, top] = scaled(piece.box);
  return {
    layers,
    left: left - ROOM,
    top: top + ROOM,
    width: right - left + ROOM * 2,
    height: top - bottom + ROOM * 2,
  };
}

function drawPiece(pdf, { layers, left, top, width, height }) {
  const paths = layers.flatMap(({ color, shapes }) =>
    shapes.flatMap((loops) => {
      const line = { lineWidth: 0.7 };
      if (color === null) return [{ loops, stroke: INK, ...line }];
      const mark = isColor(color) ? color : INK;
      // A line that doesn't close has nothing to fill
      return loops.every(({ closed }) => closed)
        ? [{ loops, fill: mark }]
        : [{ loops, stroke: mark, ...line }];
    }),
  );
  return pdf.addDrawing([left, top - height, left + width, top], paths);
}

/** How a piece is split into pages, leaving out those that would be empty. */
function split(piece, paper) {
  const width = paper.width - MARGIN * 2;
  const height = paper.height - MARGIN * 2;
  const across = width - OVERLAP;
  const down = height - OVERLAP;
  const count = (size, step) =>
    Math.max(1, Math.ceil((size - OVERLAP) / step - 1e-6));
  const columns = count(piece.width, across);
  const rows = count(piece.height, down);
  // The piece goes in the middle of the pages
  const left = piece.left - (columns * across + OVERLAP - piece.width) / 2;
  const top = piece.top + (rows * down + OVERLAP - piece.height) / 2;
  const edges = piece.layers.flatMap(({ shapes }) =>
    shapes.flat().flatMap(edgesOf),
  );
  const outline = piece.layers
    .filter(({ color }) => color === null)
    .flatMap(({ shapes }) => shapes.flat().flatMap(edgesOf));
  const pages = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const at = { left: left + column * across, top: top - row * down };
      const area = { ...at, right: at.left + width, bottom: at.top - height };
      if (
        showsPiece(outline, area) ||
        edges.some(([a, b]) => crosses(a, b, area))
      ) {
        pages.push({
          row,
          column,
          name: `${rowName(row)}${column + 1}`,
          ...at,
        });
      }
    }
  }
  return {
    paper,
    width,
    height,
    across,
    down,
    left,
    top,
    columns,
    rows,
    pages,
  };
}

/**
 * Lay out the pieces of a pattern as a PDF that prints at their real size.
 * @param {import("../worker/printOutlines").PrintPiece[]} pieces - In project
 *   units, from the worker's exportPieces
 * @param {object} options
 * @param {string} options.name - For the pieces that have no name of their own
 * @param {string} options.units - The project's units, "MM" or "Inches"
 * @param {string} [options.pageSize] - One of PAGE_SIZES
 * @returns {Blob}
 */
export function makePatternPdf(
  pieces,
  { name, units, pageSize = PAGE_SIZES[0] },
) {
  const inches = units === "Inches";
  const tiled = { Letter: LETTER, A4 }[pageSize];
  const home = tiled ?? paperSize();
  const pdf = new Pdf({ title: name, ...home });
  // Filled in at the end, when the number of pages is known
  const numbered = [];

  /** What the piece is, and a box of a known size to check the print with. */
  const addFooter = (label, details, x, y, width) => {
    const box = inches
      ? { width: 144, height: 72, size: "2 × 1 in" }
      : { width: 50 * MM, height: 25 * MM, size: "50 × 25 mm" };
    const right = x + width;
    pdf.box(right - box.width, y, box.width, box.height, 0, INK, 0.7);
    const note = ["Print at 100%.", `This box is ${box.size}.`];
    const middle = y + box.height / 2 - DETAIL.leading;
    note.forEach((line, i) =>
      pdf.text(
        line,
        right - (box.width + pdf.textWidth(line, DETAIL)) / 2,
        middle + i * DETAIL.leading,
        DETAIL,
      ),
    );
    const room = width - box.width - 16;
    // Larger on a large page, where it is read from further away
    const zoom = Math.min(2, Math.max(1, width / 1200));
    const [big, small] = [NAME, DETAIL].map((style) => ({
      ...style,
      size: style.size * zoom,
      leading: style.leading * zoom,
    }));
    y = pdf.text(pdf.wrap(label, room, big, 2), x, y, big);
    pdf.text(pdf.wrap(details, room, small, 2), x, y + 2, small);
  };

  pieces.forEach((source, i) => {
    const piece = inPoints(source, inches ? 72 : MM);
    const label = source.name || name;
    const [x0, y0, x1, y1] = source.box;
    const place = pieces.length > 1 ? `Piece ${i + 1} of ${pieces.length}` : "";
    const details = [
      place,
      source.count > 1 ? `Cut ${source.count}` : "",
      source.material,
      formatSize([x1 - x0, y1 - y0], units),
    ]
      .filter(Boolean)
      .join(", ");
    const drawing = drawPiece(pdf, piece);

    const fits = [home, turned(home)].find(
      (paper) =>
        piece.width <= paper.width - MARGIN * 2 &&
        piece.height <= paper.height - MARGIN * 2 - FOOTER,
    );
    if (fits || !tiled) {
      const page = fits ?? {
        width: Math.max(home.width, piece.width + MARGIN * 2),
        height: piece.height + FOOTER + MARGIN * 2,
      };
      if (Math.max(page.width, page.height) > LARGEST) {
        throw new Error(
          `${label} is too long for one page of a PDF, which can be 5 m. Set Page Size to Letter or A4.`,
        );
      }
      pdf.addPage(page);
      const x = (page.width - piece.width) / 2;
      const y = fits ? (page.height - FOOTER - piece.height) / 2 : MARGIN;
      pdf.placeDrawing(drawing, x - piece.left, y + piece.top, {
        x,
        y,
        width: piece.width,
        height: piece.height,
      });
      addFooter(
        label,
        details,
        MARGIN,
        page.height - MARGIN - 25.4 * MM,
        page.width - MARGIN * 2,
      );
      return;
    }

    const plan = [home, turned(home)]
      .map((paper) => split(piece, paper))
      .reduce((a, b) => (b.pages.length < a.pages.length ? b : a));
    addPlan(plan, piece, drawing, label, details);
    addTiles(plan, drawing, [label, place].filter(Boolean).join(", "));
  });

  /** A small picture of the whole piece, showing where each page goes. */
  function addPlan(plan, piece, drawing, label, details) {
    const { paper, width, height, across, down, columns, rows } = plan;
    pdf.addPage(paper);
    numbered.push({ page: pdf.page, text: "" });
    const room = width;
    let y = pdf.text(pdf.wrap(label, room, NAME, 2), MARGIN, MARGIN, NAME);
    const steps = `${plan.pages.length} pages to tape together. Cut each page along its solid lines, then lay it on the dashed lines of the pages before it, so that the two halves of each diamond meet.`;
    y = pdf.text(pdf.wrap(steps, room, DETAIL), MARGIN, y + 2, DETAIL) + 10;
    const footer = paper.height - MARGIN - 25.4 * MM;
    const [wide, high] = [columns * across + OVERLAP, rows * down + OVERLAP];
    const scale = Math.min(room / wide, (footer - 12 - y) / high);
    const x = MARGIN + (room - wide * scale) / 2;
    const clip = { x, y, width: wide * scale, height: high * scale };
    pdf.placeDrawing(
      drawing,
      x - plan.left * scale,
      y + plan.top * scale,
      clip,
      scale,
    );
    const size = Math.min(12, across * scale * 0.3, down * scale * 0.3);
    const style = { size, bold: true, color: PURPLE, leading: size * 1.3 };
    plan.pages.forEach(({ row, column, name: pageName }) => {
      const [left, top] = [x + column * across * scale, y + row * down * scale];
      pdf.box(left, top, width * scale, height * scale, 0, PURPLE, 0.5);
      pdf.text(pageName, left + size * 0.4, top + size * 0.3, style);
    });
    addFooter(details, "", MARGIN, footer, room);
  }

  function addTiles(plan, drawing, label) {
    const { paper, width, height, across, down } = plan;
    const has = (row, column) =>
      plan.pages.some((page) => page.row === row && page.column === column);
    const [right, bottom] = [MARGIN + width, MARGIN + height];
    const diamond = (x, y) => {
      const r = 4 * MM;
      const corners = [
        [x - r, y],
        [x, y - r],
        [x + r, y],
        [x, y + r],
      ];
      corners.forEach(([ax, ay], i) => {
        const [bx, by] = corners[(i + 1) % 4];
        pdf.line(ax, ay, bx, by, INK, 0.7);
      });
    };
    plan.pages.forEach(({ row, column, name: pageName, left, top }) => {
      pdf.addPage(paper);
      pdf.placeDrawing(drawing, MARGIN - left, MARGIN + top, {
        x: MARGIN,
        y: MARGIN,
        width,
        height,
      });
      const [midX, midY] = [MARGIN + across / 2, MARGIN + down / 2];
      const dash = [6, 4];
      // Where this page is cut to go on the ones before it
      if (has(row, column - 1)) {
        pdf.line(MARGIN, MARGIN, MARGIN, bottom, MUTED, 0.5);
        diamond(MARGIN, midY);
      }
      if (has(row - 1, column)) {
        pdf.line(MARGIN, MARGIN, right, MARGIN, MUTED, 0.5);
        diamond(midX, MARGIN);
      }
      // Where the ones after it go on this
      if (has(row, column + 1)) {
        const x = MARGIN + across;
        pdf.line(x, MARGIN, x, bottom, MUTED, 0.5, dash);
        diamond(x, midY);
      }
      if (has(row + 1, column)) {
        const y = MARGIN + down;
        pdf.line(MARGIN, y, right, y, MUTED, 0.5, dash);
        diamond(midX, y);
      }
      pdf.text(pageName, MARGIN, bottom + 4, PAGE_NAME);
      numbered.push({
        page: pdf.page,
        text: `${label}, `,
        x: MARGIN + pdf.textWidth(pageName, PAGE_NAME) + 10,
      });
    });
  }

  numbered.forEach(({ page, text, x = MARGIN }) => {
    pdf.page = page;
    const count = `page ${pdf.pages.indexOf(page) + 1} of ${pdf.pages.length}`;
    const [line] = pdf.wrap(
      text ? text + count : `Page${count.slice(4)}`,
      page.width - MARGIN - x,
      SMALL,
      1,
    );
    pdf.text(line, x, page.height - MARGIN + 4, SMALL);
  });
  return pdf.toBlob();
}

/** Export geometry as a PDF to print at its real size. */
export async function exportGeometryAsPDF(geometry, units, context, options) {
  const pieces = await GlobalVariables.cad.exportPieces(geometry, context);
  return makePatternPdf(pieces, { ...options, units });
}
