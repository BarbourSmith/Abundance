import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as replicad from "replicad";
import Fonts from "../src/js/fonts.js";
import { loadFont } from "../src/worker/fonts.ts";

/** The smallest file that counts as complete: one table, all of it present. */
function fontFile() {
  const data = new ArrayBuffer(32);
  const view = new DataView(data);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, 1);
  view.setUint32(12 + 8, 28); // table offset
  view.setUint32(12 + 12, 4); // table length
  return data;
}

/** Stands in for a Response, whose body real browsers read outside fake time. */
const reply = (data, status = 200) => ({
  ok: status === 200,
  status,
  arrayBuffer: async () => data,
});

vi.mock("replicad", () => ({ loadFont: vi.fn(async () => {}) }));

// A font stays loaded once it succeeds, so each test uses its own.
describe("loadFont", () => {
  let fetchMock;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock = vi.fn(async () => reply(fontFile()));
    vi.stubGlobal("fetch", fetchMock);
    replicad.loadFont.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Runs the load to its end, returning its error if it fails. */
  async function settle(promise) {
    const outcome = promise.then(
      () => null,
      (error) => error,
    );
    await vi.runAllTimersAsync();
    return outcome;
  }

  it("downloads a font once, even when several texts ask together", async () => {
    await settle(Promise.all([loadFont("ANTON"), loadFont("ANTON")]));
    await settle(loadFont("ANTON"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      Fonts.ANTON,
      expect.objectContaining({ cache: "default" }),
    );
  });

  it.each([
    ["cut short", "ROBOTO", async () => reply(fontFile().slice(0, 30))],
    ["empty", "PACIFICO", async () => reply(new ArrayBuffer(0))],
    ["refused", "OPEN_SANS", async () => reply(null, 503)],
    [
      "dropped",
      "INCONSOLATA",
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])(
    "retries past the cache when a download is %s",
    async (_, font, response) => {
      fetchMock.mockImplementationOnce(response);
      expect(await settle(loadFont(font))).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenLastCalledWith(
        Fonts[font],
        expect.objectContaining({ cache: "reload" }),
      );
      expect(replicad.loadFont).toHaveBeenCalledTimes(1);
    },
  );

  it("gives up with a readable error, and tries again when next asked", async () => {
    fetchMock.mockImplementation(async () => reply(null, 503));
    const error = await settle(loadFont("AGUAFINA"));
    expect(error.message).toContain("Couldn't load the font AGUAFINA");
    expect(fetchMock).toHaveBeenCalledTimes(4);

    fetchMock.mockImplementation(async () => reply(fontFile()));
    expect(await settle(loadFont("AGUAFINA"))).toBeNull();
  });
});
