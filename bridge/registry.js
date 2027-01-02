import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

/** How often each bridge rereads the folder. */
const SCAN_MS = 2_000;
/** How often each bridge rewrites its own entry, so others can tell it's alive. */
const REFRESH_MS = 60_000;
/** An entry not rewritten for this long belongs to a bridge that stopped without removing it. */
const STALE_MS = 5 * 60_000;
/**
 * More than this many bridges at once means something is wrong; ignore the
 * rest. Tabs connect to fewer: the MAX_CHATS that joined last.
 */
const MAX_BRIDGES = 512;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The Abundance bridges running on this computer: one small file per bridge
 * in a shared folder (~/.abundance-bridge/bridges).
 *
 * Every chat starts its own bridge, and each bridge listens on a port of its
 * own. Tabs come in through whichever bridge holds the shared port, and every
 * bridge tells its tabs about the others from this folder, so a tab connects
 * to every chat.
 *
 * Events:
 *   "change" (bridges)  the bridges, their ports, or their labels changed
 */
export class BridgeRegistry extends EventEmitter {
  /**
   * @param {object} options
   * @param {string} options.dir - the shared folder
   * @param {string} options.id - this bridge's ID
   * @param {number} [options.scanMs]
   * @param {number} [options.refreshMs]
   * @param {number} [options.staleMs]
   */
  constructor({
    dir,
    id,
    scanMs = SCAN_MS,
    refreshMs = REFRESH_MS,
    staleMs = STALE_MS,
  }) {
    super();
    if (!ID_PATTERN.test(id)) throw new Error(`Bad bridge ID ${id}`);
    this.dir = dir;
    this.id = id;
    this.scanMs = scanMs;
    this.refreshMs = refreshMs;
    this.staleMs = staleMs;
    this.file = path.join(dir, `${id}.json`);
    /** This bridge's entry, or null before start() and after stop(). */
    this.entry = null;
    this._bridges = [];
    this._signature = "";
  }

  /**
   * Add this bridge to the folder and start watching it.
   * @param {{ ports: number[], label: string, version?: string }} details
   */
  start({ ports, label, version = "unknown" }) {
    this.entry = {
      id: this.id,
      pid: process.pid,
      ports: [...ports],
      label,
      version,
      startedAt: Date.now(),
      joinedAt: Date.now(),
      updatedAt: Date.now(),
    };
    this._write();
    this.scan();
    this._scanTimer = setInterval(() => this.scan(), this.scanMs);
    this._scanTimer.unref?.();
    this._refreshTimer = setInterval(() => this._write(), this.refreshMs);
    this._refreshTimer.unref?.();
  }

  /** Change this bridge's ports or label. */
  update(patch) {
    if (!this.entry) return;
    this.entry = { ...this.entry, ...patch };
    if (patch.ports) this.entry.ports = [...patch.ports];
    this._write();
    this.scan();
  }

  /** Count as the chat that joined last, to get a place in tabs again. */
  rejoin() {
    this.update({ joinedAt: Date.now() });
  }

  /** Remove this bridge from the folder. Safe to call more than once. */
  stop() {
    clearInterval(this._scanTimer);
    clearInterval(this._refreshTimer);
    if (!this.entry) return;
    this.entry = null;
    try {
      fs.unlinkSync(this.file);
    } catch {
      // already gone
    }
  }

  /** The live bridges, this one included, the one that joined longest ago first. */
  bridges() {
    return this._bridges;
  }

  /** Reread the folder; emits "change" when something changed. */
  scan() {
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      // no folder yet: no other bridges
    }
    // Rewrite this bridge's entry if something removed it
    if (this.entry && !names.includes(path.basename(this.file))) this._write();

    const now = Date.now();
    const found = this.entry ? [this.entry] : [];
    for (const name of names) {
      if (found.length >= MAX_BRIDGES) break;
      if (!name.endsWith(".json")) continue;
      const file = path.join(this.dir, name);
      if (file === this.file) continue;
      let entry;
      try {
        entry = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        continue; // half-written or not ours
      }
      if (!isEntry(entry) || `${entry.id}.json` !== name) continue;
      if (!processAlive(entry.pid)) {
        // Its bridge stopped without removing it
        try {
          fs.unlinkSync(file);
        } catch {
          // another bridge removed it first
        }
        continue;
      }
      if (now - entry.updatedAt > this.staleMs) continue;
      found.push(entry);
    }
    found.sort((a, b) => joinedAt(a) - joinedAt(b) || (a.id < b.id ? -1 : 1));
    this._bridges = found.map((entry) => ({
      id: entry.id,
      ports: entry.ports,
      label: entry.label,
      version: entry.version,
      pid: entry.pid,
      joinedAt: joinedAt(entry),
    }));
    const signature = JSON.stringify(
      this._bridges.map(({ id, ports, label, joinedAt }) => [
        id,
        ports,
        label,
        joinedAt,
      ]),
    );
    if (signature !== this._signature) {
      this._signature = signature;
      this.emit("change", this._bridges);
    }
    return this._bridges;
  }

  _write() {
    if (!this.entry) return;
    this.entry.updatedAt = Date.now();
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(this.entry), { mode: 0o600 });
      fs.renameSync(temp, this.file);
    } catch (err) {
      this.emit("error", err);
    }
  }
}

function isEntry(entry) {
  return (
    !!entry &&
    typeof entry === "object" &&
    typeof entry.id === "string" &&
    ID_PATTERN.test(entry.id) &&
    Number.isInteger(entry.pid) &&
    entry.pid > 0 &&
    Array.isArray(entry.ports) &&
    entry.ports.length > 0 &&
    entry.ports.length <= 4 &&
    entry.ports.every((p) => Number.isInteger(p) && p > 0 && p < 65536) &&
    typeof entry.label === "string" &&
    entry.label.length <= 120 &&
    Number.isFinite(entry.startedAt) &&
    Number.isFinite(entry.updatedAt)
  );
}

/** When a bridge last joined; bridges before 0.4.2 only say when they started. */
function joinedAt(entry) {
  return Number.isFinite(entry.joinedAt) ? entry.joinedAt : entry.startedAt;
}

/** True if a process with this ID is running (another user's counts too). */
function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}
