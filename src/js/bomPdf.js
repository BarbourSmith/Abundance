import { AFFILIATE_DISCLOSURE, affiliateUrl, sourceUrl } from "./BOM.js";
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
const COLUMNS = { tick: 20, shop: 120, quantity: 54, cost: 66 };

/** Regions whose standard paper is US Letter; it's A4 everywhere else. */
const LETTER_REGIONS =
  "BZ CA CL CO CR GT MX NI PA PH PR SV US VE".split(" ");

const paperSize = () =>
  LETTER_REGIONS.includes(navigator.language.split("-").pop())
    ? { width: 612, height: 792 }
    : { width: 595, height: 842 };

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

const formatCost = (value) =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD" });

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

/**
 * Lay out a bill of materials as a PDF to print or send: what to get, how
 * many, where from and what it costs. The cost and shop columns are left out
 * when no item has one.
 * @param {object} bom
 * @param {string} bom.name - The project, or the part of it this list is for
 * @param {string} [bom.partOf] - The project, when the list is for a part
 * @param {string} bom.owner
 * @param {string} bom.url - The project's web address
 * @param {import("./BOM.js").BOMEntry[]} bom.items
 * @param {Array<[string, string|number|boolean]>} [bom.settings] - Names and
 *   values of the inputs the list was made with
 * @param {string} [bom.units] - What the sizes in the settings are in, if known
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
  units,
  picture,
  paper = paperSize(),
}) {
  const pdf = new Pdf({ title: `${name} - Bill of Materials`, ...paper });
  const left = MARGIN;
  const right = paper.width - MARGIN;
  const bottom = paper.height - MARGIN - 20;

  const rows = items.map((item) => {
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
  let y = pdf.text("BILL OF MATERIALS", left, MARGIN, LABEL) + 4;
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

  const columnHeadings = () => {
    pdf.text("Item", itemLeft, y, HEADING);
    if (widestShop) pdf.text(SHOP, shopLeft, y, HEADING);
    pdf.text("Quantity", quantityRight, y, HEADING, "right");
    if (hasCosts) pdf.text("Cost", right, y, HEADING, "right");
    y += HEADING.leading + 5;
    pdf.line(left, y, right, y, INK, 0.75);
  };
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

  columnHeadings();
  rows.forEach((row, i) => {
    // "Seat foam: firm, cut to ..." is a name with its details
    const [, title, details] = /^(.*?)(?::\s+(.*))?$/s.exec(
      String(row.BOMitemName).trim(),
    );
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

  pdf.line(left, y, right, y, INK, 0.75);
  if (hasCosts) {
    const total = rows.reduce((sum, row) => sum + row.cost, 0);
    pdf.text("Total", itemLeft, y + 8, TOTAL);
    y = pdf.text(formatCost(total), right, y + 8, TOTAL, "right") + 4;
  }
  pdf.text(noteLines, left, y + 8, DETAIL);

  pdf.pages.forEach((page, i) => {
    pdf.page = page;
    const top = paper.height - MARGIN;
    pdf.text(`${name}, bill of materials`, left, top, FOOTER);
    const count = `Page ${i + 1} of ${pdf.pages.length}`;
    pdf.text(count, right, top, FOOTER, "right");
  });
  return pdf.toBlob();
}
