import {
  AFFILIATE_DISCLOSURE,
  affiliateUrl,
  formatCost,
  formatSize,
  madeByOf,
  partSections,
  sourceUrl,
} from "./BOM.js";
import { Pdf } from "./pdf.js";

// The light page colors from src/styles/global.css
const INK = "#26232b";
const MUTED = "#6b6472";
const PURPLE = "#8d4bb0";
const BORDER = "#e4dfea";
const PAPER = "#f3eff6";

const LABEL = { size: 8, bold: true, color: PURPLE, leading: 12, spacing: 0.6 };
const TITLE = { size: 24, bold: true, color: INK, leading: 29 };
const BYLINE = { size: 9.5, color: MUTED, leading: 14 };
const SECTION = { size: 13, bold: true, color: INK, leading: 18 };
const HEADING = { size: 8, bold: true, color: MUTED, leading: 12 };
const ITEM = { size: 9.5, bold: true, color: INK, leading: 13 };
const FIGURE = { size: 9.5, color: INK, leading: 13 };
const DETAIL = { size: 8.5, color: MUTED, leading: 12 };
const LINK = { size: 8.5, color: PURPLE, leading: 13 };
const TOTAL = { size: 11, bold: true, color: INK, leading: 16 };
const FOOTER = { size: 7.5, color: MUTED, leading: 10 };

const MARGIN = 48;
const ROW_PADDING = 8;
const PICTURE = { width: 184, height: 138 };
const COLUMN_GAP = 18;
const COLUMNS = { tick: 20, shop: 120, quantity: 54, cost: 66, size: 150 };

/** Regions whose standard paper is US Letter; it's A4 everywhere else. */
const LETTER_REGIONS = "BZ CA CL CO CR GT MX NI PA PH PR SV US VE".split(" ");

/** Paper sizes in points. */
export const LETTER = { width: 612, height: 792 };
export const A4 = { width: 595, height: 842 };

export const paperSize = () =>
  LETTER_REGIONS.includes(navigator.language.split("-").pop()) ? LETTER : A4;

const SHOP = "Where to buy";

const widest = (pdf, lines, style) =>
  Math.max(0, ...lines.map((line) => pdf.textWidth(line, style)));

/** An input's value as text: 1020.0000001 is 1020 and true is "yes". */
const formatSetting = (value) => {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return Number(value.toFixed(3));
  return value.length > 40 ? `${value.slice(0, 40)}…` : value;
};

const formatQuantity = (value) =>
  Number.isFinite(Number(value))
    ? Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 })
    : "–";

/**
 * The picture of the model as a JPEG on the page's tint, or null if there is
 * nothing in it.
 */
async function modelPicture(dataUrl) {
  if (!dataUrl) return null;
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  if (!data.some((value, i) => i % 4 === 3 && value > 0)) return null;
  context.globalCompositeOperation = "destination-over";
  context.fillStyle = PAPER;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const jpeg = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.9),
  );
  return {
    bytes: new Uint8Array(await jpeg.arrayBuffer()),
    width: canvas.width,
    height: canvas.height,
  };
}

/** "Seat foam: firm, cut to ..." is a name with its details. */
const splitName = ({ BOMitemName, extra }) => {
  const [, title, details] = /^(.*?)(?::\s+(.*))?$/s.exec(
    String(BOMitemName).trim(),
  );
  const note = extra && "Not shown in the model";
  return [title, [details, note].filter(Boolean).join(". ")];
};

/**
 * Lay out a parts list as a PDF to print or send. What to buy comes first: how
 * many, where from and what it costs, without the cost and shop columns when
 * no item has one. Then a table for each material to cut or print parts from.
 * @param {object} bom
 * @param {string} bom.name - The project, or the part of it this list is for
 * @param {string} [bom.partOf] - The project, when the list is for a part
 * @param {string} bom.owner
 * @param {string} bom.url - The project's web address
 * @param {import("./BOM.js").BOMEntry[]} bom.items
 * @param {Array<[string, string|number|boolean]>} [bom.settings] - Names and
 *   values of the inputs the list was made with
 * @param {string} [bom.unitsKey] - The project's units, "MM" or "Inches"
 * @param {string|null} [bom.picture] - The model, as an image data URL
 * @param {{width: number, height: number}} [bom.paper] - In points
 * @returns {Promise<Blob>}
 */
export async function makeBomPdf({
  name,
  partOf,
  owner,
  url,
  items,
  settings = [],
  unitsKey,
  picture,
  paper = paperSize(),
}) {
  const units = { MM: "mm", Inches: "inches" }[unitsKey];
  const pdf = new Pdf({ title: `${name} - Parts List`, ...paper });
  const left = MARGIN;
  const right = paper.width - MARGIN;
  const bottom = paper.height - MARGIN - 20;

  const bought = items.filter((item) => madeByOf(item) === "Buy");
  const made = partSections(items.filter((item) => madeByOf(item) !== "Buy"));
  const rows = bought.map((item) => {
    const link = sourceUrl(item.source);
    const shop = link
      ? new URL(link).hostname.replace(/^www\./, "")
      : item.source;
    return {
      ...item,
      cost: Number(item.costUSD) || 0,
      link,
      shopLines: pdf.wrap(shop, COLUMNS.shop, LINK, 3),
    };
  });
  const hasSizes = items.some((item) => item.size);
  const unpriced = rows.filter((row) => !row.cost).length;
  const hasCosts = unpriced < rows.length;
  const widestShop = widest(
    pdf,
    rows.flatMap((row) => row.shopLines),
    LINK,
  );

  // The number columns are placed by their right edge, the others by their left
  const quantityRight = right - (hasCosts ? COLUMNS.cost : 0);
  const shopLeft =
    quantityRight -
    COLUMNS.quantity -
    (widestShop && Math.max(widestShop, pdf.textWidth(SHOP, HEADING)));
  const itemLeft = left + COLUMNS.tick;
  const itemWidth = shopLeft - COLUMN_GAP - itemLeft;

  pdf.addPage();
  const photo = await modelPicture(picture);
  if (photo) {
    const { width, height } = PICTURE;
    pdf.picture(photo, right - width, MARGIN, width, height, 8);
  }
  const headerWidth = right - left - (photo ? PICTURE.width + 24 : 0);
  let y = pdf.text("PARTS LIST", left, MARGIN, LABEL) + 4;
  y = pdf.text(pdf.wrap(name, headerWidth, TITLE, 3), left, y, TITLE) + 4;
  if (partOf) {
    const line = pdf.wrap(`Part of ${partOf}`, headerWidth, BYLINE, 2);
    y = pdf.text(line, left, y, BYLINE);
  }
  const date = new Date().toLocaleDateString(undefined, { dateStyle: "long" });
  y = pdf.text(`${owner}, ${date}`, left, y, BYLINE);
  const address = url.replace(/^https?:\/\//, "");
  const [shown] = pdf.wrap(address, headerWidth, LINK, 1);
  pdf.link(left, y, pdf.textWidth(shown, LINK), LINK.leading, url);
  y = pdf.text(shown, left, y, LINK);
  if (settings.length) {
    const heading = units ? `Settings (sizes in ${units})` : "Settings";
    const list = settings.map(
      ([key, value]) => `${key}: ${formatSetting(value)}`,
    );
    y = pdf.text(heading, left, y + 10, HEADING);
    y = pdf.text(
      pdf.wrap(list.join(", "), headerWidth, DETAIL),
      left,
      y,
      DETAIL,
    );
  }
  y = Math.max(y, photo ? MARGIN + PICTURE.height : 0) + 28;

  const buyHeadings = () => {
    pdf.text("Item", itemLeft, y, HEADING);
    if (widestShop) pdf.text(SHOP, shopLeft, y, HEADING);
    pdf.text("Quantity", quantityRight, y, HEADING, "right");
    if (hasCosts) pdf.text("Cost", right, y, HEADING, "right");
    y += HEADING.leading + 5;
    pdf.line(left, y, right, y, INK, 0.75);
  };
  let columnHeadings = buyHeadings;
  const nextPage = () => {
    pdf.addPage();
    y = MARGIN;
    columnHeadings();
  };

  // What follows the last row: the total and any notes
  const notes = [];
  if (hasCosts && unpriced) {
    notes.push(
      `${unpriced} of the ${rows.length} items ${unpriced === 1 ? "has" : "have"} no price yet, so the real total will be higher.`,
    );
  }
  if (rows.some((row) => affiliateUrl(row.source))) {
    notes.push(`${AFFILIATE_DISCLOSURE}.`);
  }
  const noteLines = notes.flatMap((note) =>
    pdf.wrap(note, right - left, DETAIL),
  );
  const endHeight =
    (hasCosts ? TOTAL.leading + 12 : 0) +
    (noteLines.length ? noteLines.length * DETAIL.leading + 8 : 0);

  if (made.length && rows.length) {
    y = pdf.text("Buy", left, y, SECTION) + 6;
  }
  if (rows.length) columnHeadings();
  rows.forEach((row, i) => {
    const [title, details] = splitName(row);
    const titleLines = pdf.wrap(title, itemWidth, ITEM, 6);
    const detailLines = details ? pdf.wrap(details, itemWidth, DETAIL) : [];
    const height =
      ROW_PADDING * 2 +
      Math.max(
        titleLines.length * ITEM.leading + detailLines.length * DETAIL.leading,
        row.shopLines.length * LINK.leading,
      );
    const last = i === rows.length - 1;
    if (y + height + (last ? endHeight : 0) > bottom) nextPage();

    const top = y + ROW_PADDING;
    pdf.box(left + 0.5, top + 2, 9, 9, 2, MUTED, 0.75);
    pdf.text(
      detailLines,
      itemLeft,
      pdf.text(titleLines, itemLeft, top, ITEM),
      DETAIL,
    );
    pdf.text(row.shopLines, shopLeft, top, {
      ...LINK,
      color: row.link ? PURPLE : MUTED,
    });
    if (row.link) {
      pdf.link(
        shopLeft,
        top,
        widest(pdf, row.shopLines, LINK),
        row.shopLines.length * LINK.leading,
        row.link,
      );
    }
    const quantity = formatQuantity(row.numberNeeded);
    pdf.text(quantity, quantityRight, top, FIGURE, "right");
    if (hasCosts) {
      const cost = row.cost ? formatCost(row.cost) : "–";
      const style = row.cost ? FIGURE : { ...FIGURE, color: MUTED };
      pdf.text(cost, right, top, style, "right");
    }
    y += height;
    if (!last) pdf.line(left, y, right, y, BORDER, 0.75);
  });

  if (rows.length) pdf.line(left, y, right, y, INK, 0.75);
  if (hasCosts) {
    const total = rows.reduce((sum, row) => sum + row.cost, 0);
    pdf.text("Total", itemLeft, y + 8, TOTAL);
    y = pdf.text(formatCost(total), right, y + 8, TOTAL, "right") + 4;
  }
  y = pdf.text(noteLines, left, y + 8, DETAIL);

  const sizeRight = right - COLUMNS.quantity;
  const madeHeadings = () => {
    pdf.text("Part", itemLeft, y, HEADING);
    if (hasSizes) pdf.text("Size", sizeRight, y, HEADING, "right");
    pdf.text("Quantity", right, y, HEADING, "right");
    y += HEADING.leading + 5;
    pdf.line(left, y, right, y, INK, 0.75);
  };
  const madeWidth =
    sizeRight - (hasSizes ? COLUMNS.size : 0) - COLUMN_GAP - itemLeft;
  made.forEach((section, n) => {
    if (n || rows.length) y += 24;
    const sectionRows = section.items.map((item) => {
      const [title, details] = splitName(item);
      const titleLines = pdf.wrap(title, madeWidth, ITEM, 6);
      const detailLines = details ? pdf.wrap(details, madeWidth, DETAIL) : [];
      const height =
        ROW_PADDING * 2 +
        titleLines.length * ITEM.leading +
        detailLines.length * DETAIL.leading;
      return { item, titleLines, detailLines, height };
    });
    const titleLines = pdf.wrap(section.title, right - left, SECTION, 2);
    const headHeight =
      titleLines.length * SECTION.leading + 6 + HEADING.leading + 5;
    // Keep a heading with the first part under it
    if (y + headHeight + sectionRows[0].height > bottom) {
      pdf.addPage();
      y = MARGIN;
    }
    y = pdf.text(titleLines, left, y, SECTION) + 6;
    columnHeadings = madeHeadings;
    columnHeadings();
    sectionRows.forEach(({ item, titleLines, detailLines, height }, i) => {
      if (y + height > bottom) nextPage();
      const top = y + ROW_PADDING;
      pdf.box(left + 0.5, top + 2, 9, 9, 2, MUTED, 0.75);
      pdf.text(
        detailLines,
        itemLeft,
        pdf.text(titleLines, itemLeft, top, ITEM),
        DETAIL,
      );
      const size = formatSize(item.size, unitsKey);
      if (size) pdf.text(size, sizeRight, top, FIGURE, "right");
      const quantity = formatQuantity(item.numberNeeded);
      pdf.text(quantity, right, top, FIGURE, "right");
      y += height;
      const last = i === sectionRows.length - 1;
      pdf.line(left, y, right, y, last ? INK : BORDER, 0.75);
    });
  });

  pdf.pages.forEach((page, i) => {
    pdf.page = page;
    const top = paper.height - MARGIN;
    pdf.text(`${name}, parts list`, left, top, FOOTER);
    const count = `Page ${i + 1} of ${pdf.pages.length}`;
    pdf.text(count, right, top, FOOTER, "right");
  });
  return pdf.toBlob();
}
