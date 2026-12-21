/**
 * This class defines a BOMEntry object which is used to define one entry in a bill of materials.
 */
export class BOMEntry {
  /**
   * The constructor returns a new blank BOMEntry object.
   */
  constructor() {
    /**
     * The name of the item.
     * @type {string}
     */
    this.BOMitemName = "New Item";
    /**
     * The number of this item needed.
     * @type {number}
     */
    this.numberNeeded = 1;
    /**
     * The cost of one of this item in USD.
     * @type {number}
     */
    this.costUSD = 0.0;
    /**
     * A link to where to purchase the item.
     * @type {string}
     */
    this.source = "www.example.com";
    // A part to cut or print also has `madeBy` ("Cut" or "Print") and
    // `material`. Without them it is something to buy. `extra` marks one that
    // is listed although it isn't in the finished design.
  }
}

/** The ways to get a part, in the order the parts list shows them. */
export const MADE_BY = ["Buy", "Cut", "Print"];

/** Whether two entries are for the same part of the parts list. */
export const isSamePart = (a, b) =>
  a?.BOMitemName === b?.BOMitemName &&
  madeByOf(a) === madeByOf(b) &&
  (madeByOf(a) === "Buy" || (a.material || "") === (b.material || ""));

/** How to get an entry's part: one of MADE_BY, and "Buy" unless it says. */
export const madeByOf = (entry) =>
  MADE_BY.find(
    (option) =>
      option.toLowerCase() === String(entry?.madeBy).trim().toLowerCase(),
  ) ?? "Buy";

/** The heading of a section of the parts list, such as "Cut from plywood". */
export const sectionTitle = ({ madeBy, material }) => {
  if (madeBy === "Buy") return "Buy";
  if (!material) return madeBy;
  return madeBy === "Cut" ? `Cut from ${material}` : `Print in ${material}`;
};

const close = (a, b, tolerance) =>
  Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b));

/**
 * Whether two copies of a part came out the same. A small hole barely changes
 * the volume of a large panel, so that has to match closely. The size of a
 * curved part is measured on its mesh, which varies a little.
 */
const sameShape = (a, b) =>
  a.size.length === b.size.length &&
  a.size.every((side, i) => close(side, b.size[i], 1e-3)) &&
  close(a.volume, b.volume, 1e-5);

/**
 * Add up a design's entries into the rows of its parts list. Things to buy
 * come first, by shop, then parts to cut and to print, by material.
 * @param {BOMEntry[]} entries - One for each tagged part in the design
 * @param {Array<{size: number[], volume: number}|null>} [measures] - The
 *   measurements of each entry's part. With them, copies that came out
 *   different get rows of their own.
 * @returns {BOMEntry[]}
 */
export function compileParts(entries, measures = []) {
  const rows = [];
  (entries || []).forEach((entry, i) => {
    if (!entry?.BOMitemName) return;
    const madeBy = madeByOf(entry);
    const material = madeBy === "Buy" ? undefined : entry.material || "";
    const measure = madeBy === "Buy" ? undefined : measures[i];
    let row = rows.find(
      (other) =>
        other.item.BOMitemName === entry.BOMitemName &&
        madeByOf(other.item) === madeBy &&
        other.item.material === material &&
        !other.item.extra === !entry.extra &&
        (measure && other.measure
          ? sameShape(measure, other.measure)
          : !measure === !other.measure),
    );
    if (!row) {
      const item = new BOMEntry();
      item.BOMitemName = entry.BOMitemName;
      item.numberNeeded = 0;
      item.source = entry.source;
      if (madeBy !== "Buy") {
        Object.assign(item, { madeBy, material });
        if (measure) item.size = measure.size;
      }
      if (entry.extra) item.extra = true;
      row = { item, measure };
      rows.push(row);
    }
    const { item } = row;
    item.numberNeeded += entry.numberNeeded;
    // Round to nearest penny to avoid floating-point precision errors
    item.costUSD = Math.round((item.costUSD + entry.costUSD) * 100) / 100;
  });

  return inListOrder(rows.map(({ item }) => item));
}

/** What to buy, by shop, then parts to cut and to print, by material. */
function inListOrder(items) {
  const compare = (a, b) => (a > b ? 1 : b > a ? -1 : 0);
  return MADE_BY.flatMap((madeBy) => {
    const key = madeBy === "Buy" ? "source" : "material";
    return items
      .filter((item) => madeByOf(item) === madeBy)
      .sort((a, b) => compare(a[key], b[key]));
  });
}

/**
 * The Part atoms in a molecule whose part isn't in its finished design: one
 * that was never connected to the output, or was fused into something else.
 * Those inside GitHub molecules are left out, as they can't be changed here.
 * @param {object} molecule
 * @param {object} [design] - Its finished design, when newer than its value
 * @returns {{extras: object[], missing: object[]}} The ones to list anyway,
 *   and the others
 */
export function unusedParts(molecule, design = molecule.value) {
  const used = new Set();
  const collect = (node) => {
    if (Array.isArray(node?.bom))
      node.bom.forEach((item) => used.add(item?.id));
    if (Array.isArray(node?.geometry)) node.geometry.forEach(collect);
  };
  collect(design);
  const extras = [];
  const missing = [];
  const visit = ({ nodesOnTheScreen = [] }) => {
    for (const atom of nodesOnTheScreen) {
      if (atom.atomType === "Molecule") visit(atom);
      else if (atom.tagsSomething?.() && !used.has(atom.uniqueID)) {
        (atom.isListedAnyway() ? extras : missing).push(atom);
      }
    }
  };
  visit(molecule);
  return { extras, missing };
}

/**
 * A parts list with the extras of its molecule added.
 * @param {BOMEntry[]} items - The parts in the finished design
 * @param {object[]} extras - Part atoms, from unusedParts
 */
export function withExtras(items, extras, { sizes = true } = {}) {
  if (!extras.length || !Array.isArray(items)) return items;
  const measures = extras.map((part) =>
    sizes && part.measured?.value === part.value
      ? part.measured?.measure
      : undefined,
  );
  const added = compileParts(
    extras.map((part) => part.extraEntry()),
    measures,
  );
  return inListOrder([...items, ...added]);
}

/** A note that names some parts, or null if there are none. */
function noteNaming(start, partNames) {
  const names = [...new Set(partNames)];
  if (!names.length) return null;
  const shown = names.slice(0, 10);
  const more = names.length - shown.length;
  return `${start}: ${shown.join(", ")}${more ? ` and ${more} more` : ""}`;
}

/** A note naming the tagged parts that were left off, or null if none were. */
export const missingNote = (missing) =>
  noteNaming(
    "Tagged but not in the finished design",
    missing.map((part) => part.partName()),
  );

/** A note naming the parts to make that have no material, or null. */
export const noMaterialNote = (items) =>
  noteNaming(
    "No material set",
    items
      .filter((item) => madeByOf(item) !== "Buy" && !item.material)
      .map((item) => item.BOMitemName || "Part with no name"),
  );

/** Split a parts list into its sections: what to buy, then each material. */
export function partSections(items) {
  const sections = [];
  items.forEach((item) => {
    const madeBy = madeByOf(item);
    const material = madeBy === "Buy" ? undefined : item.material;
    let section = sections.find(
      (other) => other.madeBy === madeBy && other.material === material,
    );
    if (!section) {
      section = { madeBy, material, items: [] };
      sections.push(section);
    }
    section.items.push(item);
  });
  return sections.map((section) => ({
    ...section,
    title: sectionTitle(section),
  }));
}

const plural = (count, one, many = one + "s") =>
  `${count} ${count === 1 ? one : many}`;

const inWords = (names) =>
  names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : names[0];

/**
 * A parts list in a few lines: what to buy, cut, print and so on.
 * @param {object[]} items
 * @returns {Array<{madeBy: string, title: string, detail: string}>}
 */
export function partsSummary(items) {
  const kinds = new Map();
  partSections(items).forEach((section) => {
    if (!kinds.has(section.madeBy)) kinds.set(section.madeBy, []);
    kinds.get(section.madeBy).push(section);
  });
  return [...kinds].map(([madeBy, sections]) => {
    const parts = sections.flatMap((section) => section.items);
    if (madeBy === "Buy") {
      const total = parts.reduce((sum, { costUSD }) => sum + costUSD, 0);
      const unpriced = parts.filter(({ costUSD }) => !costUSD).length;
      return {
        madeBy,
        title: `${plural(parts.length, "thing")} to buy`,
        detail: !total
          ? ""
          : unpriced
            ? `${formatCost(total)}, without ${plural(unpriced, "item that has", "items that have")} no price yet`
            : formatCost(total),
      };
    }
    const materials = sections.map(({ material }) => material).filter(Boolean);
    const verb = madeBy.toLowerCase();
    return {
      madeBy,
      title: materials.length
        ? `${plural(materials.length, "material")} to ${verb}`
        : `${plural(parts.length, "part")} to ${verb}`,
      detail: materials.length ? inWords(materials) : "",
    };
  });
}

/**
 * A part's size as text, longest side first: "452 × 400 × 18 mm".
 * @param {number[]|undefined} size
 * @param {string} [unitsKey] - The project's units, "MM" or "Inches"
 */
export function formatSize(size, unitsKey) {
  if (!size) return "";
  const inches = unitsKey === "Inches";
  const sides = size.map((side) => Number(side.toFixed(inches ? 2 : 1)));
  return sides.join(" × ") + (inches ? " in" : unitsKey === "MM" ? " mm" : "");
}

export const formatCost = (value) =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD" });

const AMAZON_AFFILIATE_TAG = "maslowcnc01-20";

/**
 * Shown with a bill of materials whenever one of its links carries our tag.
 */
export const AFFILIATE_DISCLOSURE =
  "Amazon links in this list are affiliate links to fund development";

// Amazon storefronts: amazon.com, www.amazon.co.uk, smile.amazon.de, ...
// Not amazonaws.com or other hosts that only contain "amazon".
const AMAZON_STORE_HOST = /(^|\.)amazon(\.[a-z]{2,3}){1,2}$/;

/**
 * Returns the link with our affiliate tag added if it points at an Amazon
 * store (unless it already carries a tag), or null if it doesn't.
 * @param {string} link - The link to check.
 */
export const affiliateUrl = function (link) {
  if (typeof link !== "string") {
    return null;
  }
  const trimmed = link.trim();
  let url;
  try {
    url = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : "https://" + trimmed,
    );
  } catch {
    return null;
  }
  if (!AMAZON_STORE_HOST.test(url.hostname)) {
    return null;
  }
  if (!url.searchParams.has("tag")) {
    url.searchParams.set("tag", AMAZON_AFFILIATE_TAG);
  }
  return url.href;
};

/**
 * The web address a bill of materials source points to, with our affiliate tag
 * if it's an Amazon link, or null if it isn't one, such as a shop's name.
 * @param {string} source - The item's source, with or without "https://".
 */
export const sourceUrl = function (source) {
  const tagged = affiliateUrl(source);
  if (tagged || typeof source !== "string") {
    return tagged;
  }
  const trimmed = source.trim();
  const link = /^https?:\/\//i.test(trimmed) ? trimmed : "https://" + trimmed;
  try {
    return new URL(link).hostname.includes(".") ? link : null;
  } catch {
    return null;
  }
};

/**
 * Takes a link and converts it to be an affiliate link if it should be.
 * Amazon store links are returned as a tagged markdown link; anything else
 * is returned unchanged.
 * @param {string} link - The link to check.
 */
export const convertLinks = function (link) {
  const tagged = affiliateUrl(link);
  return tagged ? "[Amazon](" + tagged + ")" : link;
};
