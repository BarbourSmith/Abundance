/**
 * The bill of materials PDF, read back with pdf.js: what's on the page, where
 * its links go, and what the Download button saves.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("file-saver", () => ({ saveAs: vi.fn() }));

import { saveAs } from "file-saver";
import { AFFILIATE_DISCLOSURE, sourceUrl } from "../src/js/BOM.js";
import { makeBomPdf } from "../src/js/bomPdf.js";
// Load order matters: attachmentpoint first, or molecule.js hits a circular import.
import "../src/prototypes/attachmentpoint.js";
import Molecule from "../src/molecules/molecule.js";
import GlobalVariables from "../src/js/globalvariables.js";

// Loaded as referenceFiles.js does
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const worker = await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url");
pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

const LETTER = { width: 612, height: 792 };
const MARGIN = 48;

const item = (BOMitemName, numberNeeded, costUSD = 0, source = "") => ({
  BOMitemName,
  numberNeeded,
  costUSD,
  source,
});

const bom = (items, options) => ({
  name: "Lamp",
  owner: "tester",
  url: "https://abundance.example.com/run/tester/Lamp",
  paper: LETTER,
  items,
  ...options,
});

/** Read a PDF's pages: their text, its position, and the links' addresses. */
async function read(blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { items } = await page.getTextContent();
    const { fnArray } = await page.getOperatorList();
    pages.push({
      words: items.filter(({ str }) => str.trim()),
      text: items.map(({ str }) => str).join(" "),
      links: (await page.getAnnotations()).map(({ url }) => url),
      drawn: fnArray.length,
    });
  }
  const { info } = await doc.getMetadata();
  return { pages, title: info.Title };
}

const readBom = async (items, options) =>
  read(await makeBomPdf(bom(items, options)));

describe("bill of materials PDF", () => {
  it("lists every item with its quantity, cost and shop, and the total", async () => {
    const { pages, title } = await readBom([
      item("Motor: 12 V, 60 rpm", 2, 1234.5, "www.amazon.com/dp/B1"),
      item("M3 screw", 2.5, 0.75, "https://www.mcmaster.com/91290A115"),
    ]);

    expect(title).toBe("Lamp - Parts List");
    expect(pages).toHaveLength(1);
    const words = pages[0].words.map(({ str }) => str);
    for (const expected of [
      "Lamp",
      "Motor",
      "12 V, 60 rpm",
      "2",
      "$1,234.50",
      "amazon.com",
      "M3 screw",
      "2.5",
      "$0.75",
      "mcmaster.com",
      "Total",
      "$1,235.25",
      `${AFFILIATE_DISCLOSURE}.`,
    ]) {
      expect(words).toContain(expected);
    }
    expect(pages[0].links).toEqual([
      "https://abundance.example.com/run/tester/Lamp",
      "https://www.amazon.com/dp/B1?tag=maslowcnc01-20",
      "https://www.mcmaster.com/91290A115",
    ]);
  });

  it("lists parts to make by material, with their sizes, after what to buy", async () => {
    const made = (name, madeBy, material, size) => ({
      ...item(name, 2),
      madeBy,
      material,
      size,
    });
    const items = [
      item("Screw", 16, 1.92),
      ...Array.from({ length: 40 }, (_, i) =>
        made(`Side${i}`, "Cut", "18 mm plywood", [452.04, 400, 18]),
      ),
      made("Foot", "Print", "PLA"),
      { ...made("Jig", "Print", "PLA"), extra: true },
    ];
    const { pages } = await readBom(items, { unitsKey: "MM" });
    expect(pages.length).toBeGreaterThan(1);
    const text = pages.map((page) => page.text).join(" ");
    expect(text).toContain("Buy");
    expect(text.match(/Cut from 18 mm plywood/g)).toHaveLength(1);
    expect(text.match(/452 × 400 × 18 mm/g)).toHaveLength(40);
    expect(text).toContain("Print in PLA");
    expect(text.match(/Not shown in the model/g)).toHaveLength(1);
    expect(text).not.toContain("no price yet");
    for (const { words } of pages) {
      for (const { str, transform } of words) {
        if (!/^Page|parts list$/.test(str)) {
          expect(transform[5], str).toBeGreaterThan(MARGIN);
        }
      }
    }
  });

  it("leaves out the buying table when everything is made", async () => {
    const { pages } = await readBom([
      { ...item("Side", 2), madeBy: "Cut", material: "" },
    ]);
    expect(pages[0].text).toContain("Side");
    expect(pages[0].text).not.toMatch(/Buy|Total|Size|Where to buy/);
  });

  it("leaves out the cost and shop columns when no item has one", async () => {
    const { pages } = await readBom([item("M3 screw", 4)]);
    expect(pages[0].text).toContain("Quantity");
    expect(pages[0].text).not.toMatch(/Cost|Total|\$|Where to buy|Amazon/);
  });

  it("says how many items the total is missing a price for", async () => {
    const { pages } = await readBom([
      item("Motor", 1, 20),
      item("Screw", 4),
      item("Washer", "1600", NaN),
    ]);
    expect(pages[0].text).toContain("1,600");
    expect(pages[0].text).toContain("$20.00");
    expect(pages[0].text).not.toContain("$0.00");
    expect(pages[0].text).toContain(
      "2 of the 3 items have no price yet, so the real total will be higher.",
    );
  });

  it("repeats the headings on each page of a long list and stays in the margins", async () => {
    const items = Array.from({ length: 60 }, (_, i) =>
      item(
        `Item${i}: ${"steel bracket, galvanized, with four holes ".repeat(1 + (i % 4))}`,
        i + 1,
        1,
        "https://a-shop-with-a-remarkably-long-name.example.com/",
      ),
    );
    const { pages } = await readBom(items, {
      name: "A project with a name long enough to need more than one line of text",
      settings: [["Width", 1020.0000001]],
      unitsKey: "MM",
    });

    expect(pages.length).toBeGreaterThan(2);
    pages.forEach(({ text, words }, i) => {
      expect(text).toContain("Where to buy");
      expect(text).toContain(`Page ${i + 1} of ${pages.length}`);
      for (const { str, width, transform } of words) {
        const [x, y] = transform.slice(4);
        expect(x, str).toBeGreaterThanOrEqual(MARGIN - 1);
        expect(x + width, str).toBeLessThanOrEqual(LETTER.width - MARGIN + 1);
        expect(y, str).toBeGreaterThan(30);
        expect(y, str).toBeLessThan(LETTER.height - MARGIN);
      }
    });
    const words = pages.flatMap(({ words }) => words.map(({ str }) => str));
    for (let i = 0; i < 60; i++) expect(words).toContain(`Item${i}`);
    expect(words).toContain("Width: 1020");
    expect(words).toContain("$60.00");
  });

  it("keeps names Helvetica has no letters for as text", async () => {
    const { pages } = await readBom([
      item("Resistor 10 kΩ", 4),
      item("Винт M3 × 10 мм", 8),
      item("不锈钢内六角螺丝", 2),
      item("Füße, ½″ – “grade 8”", 1),
    ]);
    const text = pages[0].text.replace(/\s+/g, " ");
    expect(text).toContain("Resistor 10 kΩ");
    expect(text).toContain("Винт M3 × 10 мм");
    expect(text).toContain("不锈钢内六角螺丝");
    expect(text).toContain('Füße, ½" – “grade 8”');
  });

  it("shows the model's picture, unless nothing is in it", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    const empty = canvas.toDataURL();
    canvas.getContext("2d").fillRect(2, 2, 4, 4);
    const size = async (picture) =>
      (await readBom([item("Screw", 1)], { picture })).pages[0].drawn;

    const without = await size(null);
    expect(await size(canvas.toDataURL())).toBeGreaterThan(without);
    expect(await size(empty)).toBe(without);
  });
});

describe("sourceUrl", () => {
  it("finds the web address of a source, if it is one", () => {
    expect(sourceUrl(" mcmaster.com/9125 ")).toBe("https://mcmaster.com/9125");
    expect(sourceUrl("http://example.org/a")).toBe("http://example.org/a");
    expect(sourceUrl("amazon.com/dp/B1")).toBe(
      "https://amazon.com/dp/B1?tag=maslowcnc01-20",
    );
    for (const other of ["", "  ", "Corner shop", "shop", "javascript:x()"]) {
      expect(sourceUrl(other), other).toBeNull();
    }
    expect(sourceUrl(undefined)).toBeNull();
  });
});

describe("downloading from the side panel", () => {
  const previous = {
    node: GlobalVariables.currentAWSnode,
    top: GlobalVariables._topLevelMolecule,
  };

  afterEach(() => {
    GlobalVariables.currentAWSnode = previous.node;
    GlobalVariables._topLevelMolecule = previous.top;
    saveAs.mockClear();
  });

  /** A molecule with the parts of it the panel uses. */
  const molecule = (values) => {
    GlobalVariables.currentAWSnode = { owner: "tester", repoName: "Big_Lamp" };
    // Set the backing field: the setter disables the old molecule.
    GlobalVariables._topLevelMolecule = {
      unitsKey: "Inches",
      compiledBom: [item("Whole project's item", 1)],
    };
    return Object.assign(Object.create(Molecule.prototype), {
      compiledBom: [item("Screw", 4)],
      inputs: [],
      ...values,
    });
  };

  const download = async (target) => {
    target.createBom(() => {})["Download as PDF"].onClick();
    await vi.waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
    const [blob, name] = saveAs.mock.calls[0];
    return { name, ...(await read(blob)) };
  };

  it("saves a project's list with the inputs it was made with", async () => {
    const input = (name, value) => ({ name, getValue: () => value });
    const { name, pages } = await download(
      molecule({
        topLevel: true,
        inputs: [
          input("Seat_Height", 14.5),
          input("Left_Arm", false),
          input("Label", ""),
          input("Body", { geometry: [] }),
        ],
      }),
    );
    expect(name).toBe("Big Lamp - Parts List.pdf");
    expect(pages[0].text).toContain("Settings (sizes in inches)");
    expect(pages[0].words.map(({ str }) => str)).toContain(
      "Seat Height: 14.5, Left Arm: no",
    );
    expect(pages[0].links[0]).toBe(
      `${window.location.origin}/run/tester/Big_Lamp`,
    );
  });

  it("saves the list of the molecule that's open, not the whole project's", async () => {
    const { name, pages } = await download(
      molecule({ topLevel: false, name: "Lamp_Shade" }),
    );
    expect(name).toBe("Big Lamp - Lamp Shade - Parts List.pdf");
    expect(pages[0].text).toContain("Part of Big Lamp");
    expect(pages[0].text).toContain("Screw");
    expect(pages[0].text).not.toContain("Whole project's item");
  });

  it("tells the user when the PDF can't be made", async () => {
    const message = new Promise((resolve) =>
      window.addEventListener(
        "user-notification",
        ({ detail }) => resolve(detail.message),
        { once: true },
      ),
    );
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    molecule({ topLevel: true, inputs: null }).downloadBom();
    expect(await message).toBe("The parts list PDF could not be made.");
    expect(saveAs).not.toHaveBeenCalled();
  });
});
