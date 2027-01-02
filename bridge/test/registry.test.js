import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BridgeRegistry } from "../registry.js";

describe("BridgeRegistry", () => {
  let dir;
  const registries = [];
  const make = (id, opts) => {
    const r = new BridgeRegistry({ dir, id, scanMs: 60_000, ...opts });
    registries.push(r);
    return r;
  };
  const writeEntry = (name, entry) =>
    fs.writeFileSync(path.join(dir, name), JSON.stringify(entry));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "abundance-registry-"));
  });

  afterEach(() => {
    registries.splice(0).forEach((r) => r.stop());
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lists every bridge, oldest first, and says when that changes", () => {
    const a = make("aaaa1111");
    a.start({ ports: [5001, 4455], label: "A", version: "1" });
    const changes = [];
    a.on("change", (bridges) => changes.push(bridges.map((b) => b.label)));
    const b = make("bbbb2222");
    b.start({ ports: [5002], label: "B" });
    a.scan();
    expect(a.bridges()).toEqual([
      {
        id: "aaaa1111",
        ports: [5001, 4455],
        label: "A",
        version: "1",
        pid: process.pid,
        joinedAt: expect.any(Number),
      },
      {
        id: "bbbb2222",
        ports: [5002],
        label: "B",
        version: "unknown",
        pid: process.pid,
        joinedAt: expect.any(Number),
      },
    ]);
    expect(changes).toEqual([["A", "B"]]);
    a.scan();
    expect(changes).toHaveLength(1); // nothing new

    b.update({ label: "B2", ports: [5002, 4455] });
    a.scan();
    expect(a.bridges()[1]).toMatchObject({ label: "B2", ports: [5002, 4455] });
    b.stop();
    a.scan();
    expect(a.bridges().map((x) => x.id)).toEqual(["aaaa1111"]);
    expect(fs.existsSync(path.join(dir, "bbbb2222.json"))).toBe(false);
    expect(changes.at(-1)).toEqual(["A"]);
  });

  it("removes entries of bridges whose process has ended", async () => {
    const child = spawn(process.execPath, ["-e", ""]);
    await once(child, "exit");
    const now = Date.now();
    writeEntry("dead0000.json", {
      id: "dead0000",
      pid: child.pid,
      ports: [5003],
      label: "gone",
      startedAt: now,
      updatedAt: now,
    });
    const a = make("aaaa1111");
    a.start({ ports: [5001], label: "A" });
    expect(a.bridges().map((b) => b.id)).toEqual(["aaaa1111"]);
    expect(fs.existsSync(path.join(dir, "dead0000.json"))).toBe(false);
  });

  it("ignores stale and malformed entries", () => {
    const now = Date.now();
    const live = {
      pid: process.pid,
      ports: [5004],
      label: "x",
      startedAt: now,
      updatedAt: now,
    };
    writeEntry("stale000.json", {
      ...live,
      id: "stale000",
      updatedAt: now - 10 * 60_000,
    });
    writeEntry("badport0.json", { ...live, id: "badport0", ports: [70000] });
    writeEntry("othernam.json", { ...live, id: "notthis0" });
    writeEntry("broken00.json", { ...live, id: "broken00" });
    fs.appendFileSync(path.join(dir, "broken00.json"), "{");
    writeEntry("../escape.json", { ...live, id: "escape" });
    const a = make("aaaa1111");
    a.start({ ports: [5001], label: "A" });
    expect(a.bridges().map((b) => b.id)).toEqual(["aaaa1111"]);
    // A stale entry may be a bridge that was asleep: it stays for its owner
    expect(fs.existsSync(path.join(dir, "stale000.json"))).toBe(true);
    fs.rmSync(path.join(path.dirname(dir), "escape.json"), { force: true });
  });

  it("puts its own entry back if something removes it, and keeps it private", () => {
    const a = make("aaaa1111");
    a.start({ ports: [5001], label: "A" });
    expect(fs.statSync(a.file).mode & 0o777).toBe(0o600);
    fs.unlinkSync(a.file);
    a.scan();
    expect(JSON.parse(fs.readFileSync(a.file, "utf8"))).toMatchObject({
      id: "aaaa1111",
      ports: [5001],
    });
    a.stop();
    a.scan();
    expect(fs.existsSync(a.file)).toBe(false);
  });

  it("lists more bridges than a tab takes, by when they last joined", () => {
    const now = Date.now();
    for (let i = 0; i < 40; i++) {
      const id = `peer${String(i).padStart(4, "0")}`;
      writeEntry(`${id}.json`, {
        id,
        pid: process.pid,
        ports: [6000 + i],
        label: id,
        // No joinedAt: a bridge from before it was recorded
        startedAt: now - 1000 - i,
        updatedAt: now,
      });
    }
    const a = make("aaaa1111");
    a.start({ ports: [5001], label: "A" });
    expect(a.bridges()).toHaveLength(41);
    expect(a.bridges()[0].id).toBe("peer0039");
    expect(a.bridges().at(-1).id).toBe("aaaa1111");

    const changes = [];
    a.on("change", (bridges) => changes.push(bridges));
    const old = JSON.parse(
      fs.readFileSync(path.join(dir, "peer0039.json"), "utf8"),
    );
    writeEntry("peer0039.json", { ...old, joinedAt: now + 5000 });
    a.scan();
    expect(changes).toHaveLength(1);
    expect(a.bridges().at(-1).id).toBe("peer0039");
  });

  it("refuses an ID that isn't safe as a file name", () => {
    expect(() => new BridgeRegistry({ dir, id: "../x" })).toThrow(
      /Bad bridge ID/,
    );
  });
});
