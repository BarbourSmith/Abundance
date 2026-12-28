import pako from "pako";

// Letter widths in thousandths of the font size, for the WinAnsi character
// codes 32 to 255. The font is one every PDF reader has, so it isn't in the
// file, but laying text out needs its widths.
// prettier-ignore
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 350,
  556, 350, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350,
  350, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 350, 500, 667,
  278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333,
  400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611,
  667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278,
  722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
  556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
];
// prettier-ignore
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 350,
  556, 350, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350,
  350, 278, 278, 500, 500, 350, 556, 1000, 333, 1000, 556, 333, 944, 350, 500, 667,
  278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556, 584, 333, 737, 333,
  400, 584, 333, 333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611,
  722, 722, 722, 722, 722, 722, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278,
  722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
  556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278,
  611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556,
];

/** The characters at WinAnsi codes 128 to 159; a space marks an unused code. */
const CODES_FROM_128 = "€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ";

/** Resolution of text drawn as a picture: 6 pixels per point is 432 dpi. */
const PIXELS_PER_POINT = 6;

/** Put text on one line, with marks such as ″ swapped for ones Helvetica has. */
const printable = (text) =>
  String(text ?? "")
    .normalize("NFC")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .replace(/[\u2010\u2011\u2212]/g, "-")
    .replace(/\u2032/g, "'")
    .replace(/\u2033/g, '"')
    .replace(/\u2044/g, "/")
    .trim();

/** The text's WinAnsi codes, or null if Helvetica lacks one of its letters. */
function winAnsiCodes(text) {
  const codes = Array.from(text, (letter) => {
    const code = letter.codePointAt(0);
    return code < 256 ? code : 128 + CODES_FROM_128.indexOf(letter);
  });
  // 127 is 128 + -1: a letter that isn't in the list
  return codes.includes(127) ? null : codes;
}

const bytesOf = (text) => new TextEncoder().encode(text);

const number = (value) => String(Number(value.toFixed(3)));

const hex = (codes, digits = 2) =>
  Array.from(codes, (code) => code.toString(16).padStart(digits, "0")).join("");

/** Text in any language as the UTF-16 codes a PDF uses for it. */
const utf16 = (text) =>
  hex(
    Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)),
    4,
  );

/** "#8d4bb0" as the red, green and blue a PDF expects, from 0 to 1. */
const rgb = (color) =>
  [1, 3, 5]
    .map((at) => number(parseInt(color.slice(at, at + 2), 16) / 255))
    .join(" ");

/**
 * Tells a PDF reader which letters a font's codes stand for, from 33 up. It's
 * what makes hidden text in Helvetica read as text in any language.
 */
const letterMeanings = (letters) =>
  [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CMapName /Letters def /CMapType 2 def",
    "1 begincodespacerange <00> <ff> endcodespacerange",
    `1 beginbfrange <21> <${hex([32 + letters.length])}>`,
    `[${letters.map((letter) => `<${utf16(letter)}>`).join(" ")}]`,
    "endbfrange endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");

/**
 * The letters in the order they appear on the page: PDF readers expect Arabic
 * and Hebrew that way, and turn them around when copying.
 */
const asSeen = (text) =>
  text.replace(
    /[\p{sc=Arab}\p{sc=Hebr}]+(?:\s+[\p{sc=Arab}\p{sc=Hebr}]+)*/gu,
    (run) => Array.from(run).reverse().join(""),
  );

const browserFont = ({ size, bold }) =>
  `${bold ? "bold " : ""}${size}px Helvetica, Arial, sans-serif`;

let measuring = null;

/**
 * Writes simple PDF files: text, lines, boxes, curves, pictures and web links.
 *
 * Positions and sizes are in points (1/72 inch) from the top left of the page.
 * Pages are the size given for the file, unless addPage is given another.
 * A text style is { size, bold, color, leading, spacing }: leading is the
 * distance from one line to the next, spacing is extra room between letters.
 *
 * Text is set in Helvetica, which every PDF reader has. It covers Western
 * European languages; a line with any other letter ("10 kΩ", "螺丝") is drawn
 * with the browser's fonts and placed as a picture, with the text itself
 * hidden over it so it can still be searched, copied and read aloud.
 */
export class Pdf {
  constructor({ title, width, height }) {
    this.title = printable(title);
    this.width = width;
    this.height = height;
    this.pages = [];
    this.pictures = [];
    this.hiddenTexts = [];
    this.drawings = [];
  }

  addPage({ width = this.width, height = this.height } = {}) {
    this.page = { content: [], links: [], width, height };
    this.pages.push(this.page);
  }

  /**
   * Keep a drawing made of lines and curves to place on any number of pages.
   * Its positions are in points with y going up, unlike a page's.
   * @param {number[]} box - What it covers: left, bottom, right, top
   * @param {Array<{loops: object[], fill?: string, stroke?: string, lineWidth?: number}>} paths -
   *   Each loop is { start, steps, closed }, where a step is [x, y] for a line
   *   or [x1, y1, x2, y2, x, y] for a Bézier curve. A fill leaves the loops
   *   inside another empty.
   * @returns {string} The name to give placeDrawing
   */
  addDrawing(box, paths) {
    const content = paths.map(({ loops, fill, stroke, lineWidth }) => {
      const outline = loops.flatMap(({ start, steps, closed }) => [
        `${start.map(number).join(" ")} m`,
        ...steps.map(
          (step) =>
            `${step.map(number).join(" ")} ${step.length === 2 ? "l" : "c"}`,
        ),
        ...(closed ? ["h"] : []),
      ]);
      return [
        fill ? `${rgb(fill)} rg` : `${rgb(stroke)} RG ${number(lineWidth)} w`,
        ...outline,
        fill ? "f*" : "S",
      ].join("\n");
    });
    return `Drawing${this.drawings.push({ box, content: content.join("\n") })}`;
  }

  /**
   * Place a drawing with its own 0,0 at x, y, showing only what is inside
   * `clip`.
   * @param {{x: number, y: number, width: number, height: number}} clip
   */
  placeDrawing(name, x, y, clip, scale = 1) {
    const bottom = this.page.height - clip.y - clip.height;
    this.page.content.push(
      `q ${[clip.x, bottom, clip.width, clip.height].map(number).join(" ")} re W n`,
      `${scale} 0 0 ${scale} ${number(x)} ${number(this.page.height - y)} cm /${name} Do Q`,
    );
  }

  textWidth(text, style) {
    const letters = printable(text);
    const codes = winAnsiCodes(letters);
    if (!codes) {
      measuring ??= document.createElement("canvas").getContext("2d");
      measuring.font = browserFont(style);
      return measuring.measureText(letters).width;
    }
    const widths = style.bold ? HELVETICA_BOLD : HELVETICA;
    const total = codes.reduce((sum, code) => sum + widths[code - 32], 0);
    return (total * style.size) / 1000 + codes.length * (style.spacing ?? 0);
  }

  /**
   * Break text into lines no wider than `width`. Text that needs more than
   * `maxLines` is cut short with an ellipsis.
   */
  wrap(text, width, style, maxLines = 12) {
    const fits = (line) => this.textWidth(line, style) <= width;
    const lines = [];
    let line = "";
    for (let word of printable(text).split(" ")) {
      const longer = line ? `${line} ${word}` : word;
      if (fits(longer)) {
        line = longer;
        continue;
      }
      if (line) lines.push(line);
      // A word too long for a line, or a language written without spaces,
      // breaks wherever the line ends
      while (lines.length <= maxLines && !fits(word)) {
        const letters = Array.from(word);
        let count = 1;
        while (fits(letters.slice(0, count + 1).join(""))) count++;
        lines.push(letters.slice(0, count).join(""));
        word = letters.slice(count).join("");
      }
      line = word;
      if (lines.length > maxLines) break;
    }
    if (line) lines.push(line);
    if (lines.length > maxLines) {
      const last = Array.from(lines[maxLines - 1]);
      while (last.length && !fits(`${last.join("")}…`)) last.pop();
      lines.splice(maxLines - 1, Infinity, `${last.join("").trimEnd()}…`);
    }
    return lines;
  }

  /**
   * Write lines of text from `top` down.
   * @returns {number} Where the next line would start
   */
  text(lines, x, top, style, align = "left") {
    for (const line of [lines].flat()) {
      const letters = printable(line);
      const codes = winAnsiCodes(letters);
      const start =
        align === "right" ? x - this.textWidth(letters, style) : x;
      // Centers the height of a capital letter in the line
      const baseline =
        this.page.height - (top + style.leading / 2 + style.size * 0.36);
      if (codes?.length) {
        this.page.content.push(
          `BT ${rgb(style.color)} rg /${style.bold ? "Bold" : "Regular"} ${style.size} Tf`,
          `${number(style.spacing ?? 0)} Tc ${number(start)} ${number(baseline)} Td <${hex(codes)}> Tj ET`,
        );
      } else if (!codes) {
        this.textPicture(letters, start, baseline, style);
      }
      top += style.leading;
    }
    return top;
  }

  /** Place text drawn with the browser's fonts. See the class description. */
  textPicture(text, x, baseline, style) {
    const { size } = style;
    const textWidth = this.textWidth(text, style);
    // Room around the text for accents and letters that reach past their width
    const width = textWidth + size;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(width * PIXELS_PER_POINT);
    canvas.height = Math.ceil(size * 2 * PIXELS_PER_POINT);
    const context = canvas.getContext("2d");
    context.scale(PIXELS_PER_POINT, PIXELS_PER_POINT);
    context.font = browserFont(style);
    context.fillStyle = style.color;
    context.fillText(text, size / 2, size * 1.4);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const alpha = new Uint8Array(data.length / 4);
    const colors = new Uint8Array(alpha.length * 3);
    for (let i = 0; i < alpha.length; i++) {
      colors.set(data.subarray(i * 4, i * 4 + 3), i * 3);
      alpha[i] = data[i * 4 + 3];
    }
    const name = this.addPicture({
      width: canvas.width,
      height: canvas.height,
      filter: "FlateDecode",
      bytes: pako.deflate(colors),
      alpha: pako.deflate(alpha),
    });
    // Codes 33 to 255 stand for the text's own letters, see letterMeanings
    const letters = [...new Set(text)].slice(0, 223);
    const codes = Array.from(
      asSeen(text),
      (letter) => 33 + letters.indexOf(letter),
    );
    const hidden = this.hiddenTexts.push({
      letters,
      letterWidth: number((textWidth / size / codes.length) * 1000),
    });
    this.page.content.push(
      `q ${number(canvas.width / PIXELS_PER_POINT)} 0 0 ${number(canvas.height / PIXELS_PER_POINT)}`,
      `${number(x - size / 2)} ${number(baseline - size * 0.6)} cm /${name} Do Q`,
      `q BT 3 Tr /Hidden${hidden} ${size} Tf 0 Tc ${number(x)} ${number(baseline)} Td <${hex(codes)}> Tj ET Q`,
    );
  }

  line(x1, y1, x2, y2, color, width, dash = []) {
    this.page.content.push(
      `${dash.length ? `[${dash.join(" ")}] 0 d ` : ""}${rgb(color)} RG ${width} w ${number(x1)} ${number(this.page.height - y1)} m ${number(x2)} ${number(this.page.height - y2)} l S${dash.length ? " [] 0 d" : ""}`,
    );
  }

  /** An outlined box with rounded corners. */
  box(x, y, width, height, radius, color, lineWidth) {
    this.page.content.push(
      `${rgb(color)} RG ${lineWidth} w ${this.roundedPath(x, y, width, height, radius)} S`,
    );
  }

  roundedPath(x, y, width, height, radius) {
    const left = x;
    const right = x + width;
    const top = this.page.height - y;
    const bottom = top - height;
    const near = radius * 0.4477; // how far a round corner's handles stop short
    const path = [
      [left + radius, bottom, "m"],
      [right - radius, bottom, "l"],
      [right - near, bottom, right, bottom + near, right, bottom + radius, "c"],
      [right, top - radius, "l"],
      [right, top - near, right - near, top, right - radius, top, "c"],
      [left + radius, top, "l"],
      [left + near, top, left, top - near, left, top - radius, "c"],
      [left, bottom + radius, "l"],
      [left, bottom + near, left + near, bottom, left + radius, bottom, "c"],
    ];
    return `${path
      .flat()
      .map((part) => (typeof part === "number" ? number(part) : part))
      .join(" ")} h`;
  }

  addPicture(picture) {
    return `Picture${this.pictures.push(picture)}`;
  }

  /**
   * Place a JPEG with rounded corners.
   * @param {{bytes: Uint8Array, width: number, height: number}} jpeg - The
   *   file and its size in pixels
   */
  picture(jpeg, x, y, width, height, radius) {
    const name = this.addPicture({ ...jpeg, filter: "DCTDecode" });
    this.page.content.push(
      `q ${this.roundedPath(x, y, width, height, radius)} W n`,
      `${number(width)} 0 0 ${number(height)} ${number(x)} ${number(this.page.height - y - height)} cm /${name} Do Q`,
    );
  }

  /** Make an area open a web address. */
  link(x, y, width, height, url) {
    const address = new URL(url).href.replace(/[\\()]/g, "\\$&");
    const top = this.page.height - y;
    const corners = [x, top - height, x + width, top];
    this.page.links.push(
      `<< /Type /Annot /Subtype /Link /Rect [${corners.map(number).join(" ")}] /Border [0 0 0] /A << /S /URI /URI (${address}) >> >>`,
    );
  }

  /** The finished file. */
  toBlob() {
    // Objects are numbered from 1 in this order; the first two are the
    // document and its page list, filled in once the rest have numbers
    const objects = [null, null];
    const add = (...parts) => objects.push(parts);
    const addStream = (entries, bytes) =>
      add(
        `<< ${entries} /Length ${bytes.length} >>\nstream\n`,
        bytes,
        "\nendstream",
      );
    const refs = (numbers) => numbers.map((n) => `${n} 0 R`).join(" ");

    const font = (name, entries = "") =>
      add(
        `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding ${entries} >>`,
      );
    const fonts = [
      `/Regular ${refs([font("Helvetica")])}`,
      `/Bold ${refs([font("Helvetica-Bold")])}`,
      ...this.hiddenTexts.map(({ letters, letterWidth }, i) => {
        const meanings = addStream("", bytesOf(letterMeanings(letters)));
        const widths = letters.map(() => letterWidth).join(" ");
        const hidden = font(
          "Helvetica",
          `/FirstChar 33 /LastChar ${32 + letters.length} /Widths [${widths}] /ToUnicode ${refs([meanings])}`,
        );
        return `/Hidden${i + 1} ${refs([hidden])}`;
      }),
    ];
    const pictures = this.pictures.map((picture, i) => {
      const entries = `/Type /XObject /Subtype /Image /Width ${picture.width} /Height ${picture.height} /BitsPerComponent 8 /Filter /${picture.filter}`;
      const mask = picture.alpha
        ? `/SMask ${refs([addStream(`${entries} /ColorSpace /DeviceGray`, picture.alpha)])}`
        : "";
      const object = addStream(
        `${entries} /ColorSpace /DeviceRGB ${mask}`,
        picture.bytes,
      );
      return `/Picture${i + 1} ${refs([object])}`;
    });
    const drawings = this.drawings.map(({ box, content }, i) => {
      const object = addStream(
        `/Type /XObject /Subtype /Form /BBox [${box.map(number).join(" ")}] /Filter /FlateDecode`,
        pako.deflate(bytesOf(content)),
      );
      return `/Drawing${i + 1} ${refs([object])}`;
    });
    const pages = this.pages.map(({ content, links, width, height }) => {
      const drawing = addStream(
        "/Filter /FlateDecode",
        pako.deflate(bytesOf(content.join("\n"))),
      );
      const annotations = links.map((link) => add(link));
      const size =
        width === this.width && height === this.height
          ? ""
          : `/MediaBox [0 0 ${number(width)} ${number(height)}] `;
      return add(
        `<< /Type /Page /Parent 2 0 R ${size}/Contents ${refs([drawing])} /Annots [${refs(annotations)}] >>`,
      );
    });
    const created = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const info = add(
      `<< /Title <feff${utf16(this.title)}> /Creator (Abundance) /CreationDate (D:${created}Z) >>`,
    );
    objects[0] = [
      "<< /Type /Catalog /Pages 2 0 R /Lang (en) /ViewerPreferences << /DisplayDocTitle true >> >>",
    ];
    objects[1] = [
      `<< /Type /Pages /Kids [${refs(pages)}] /Count ${pages.length} /MediaBox [0 0 ${this.width} ${this.height}]`,
      ` /Resources << /Font << ${fonts.join(" ")} >> /XObject << ${[...pictures, ...drawings].join(" ")} >> >> >>`,
    ];

    const chunks = [];
    let length = 0;
    const write = (part) => {
      const bytes = typeof part === "string" ? bytesOf(part) : part;
      chunks.push(bytes);
      length += bytes.length;
    };
    // The second line marks the file as binary
    write("%PDF-1.7\n%âãÏÓ\n");
    const offsets = objects.map((parts, i) => {
      const offset = length;
      write(`${i + 1} 0 obj\n`);
      parts.forEach(write);
      write("\nendobj\n");
      return offset;
    });
    const table = length;
    write(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
    offsets.forEach((offset) =>
      write(`${String(offset).padStart(10, "0")} 00000 n \n`),
    );
    write(
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${refs([info])} >>\nstartxref\n${table}\n%%EOF\n`,
    );
    return new Blob(chunks, { type: "application/pdf" });
  }
}
