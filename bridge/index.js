#!/usr/bin/env node
/**
 * Abundance local agent bridge.
 *
 * Runs as an MCP server over stdio (launched by Claude Code or another MCP
 * client) and listens on a loopback WebSocket for Abundance browser tabs.
 * Tool calls from the model are relayed to the connected tab.
 *
 * Each chat starts its own bridge. Every bridge listens on a port of its own
 * and lists itself in ~/.abundance-bridge/bridges; whichever holds the shared
 * --port lets tabs in and tells them about the others, so several chats can
 * work in the same tabs.
 *
 * Usage: node bridge/index.js [--port 4455] [--out-dir <folder>]
 *                             [--label <name for this chat>]
 *                             [--origin https://extra.example] [--print-token]
 *                             [--new-token]
 *
 * Also published to npm as @maslowcnc/abundance-bridge (packages/abundance-bridge).
 *
 * stdout is reserved for the MCP protocol; all logging goes to stderr.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DEFAULT_BRIDGE_PORT } from "../src/agent/protocol.js";
import { createMcpServer } from "./mcpServer.js";
import { PageHub, newBridgeId } from "./pageHub.js";
import { BridgeRegistry } from "./registry.js";
import { bridgeHome, loadOrCreateToken } from "./token.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(
  fs.readFileSync(path.join(here, "..", "package.json"), "utf8"),
).version;

/**
 * Where exported files go when --out-dir isn't given. MCP clients such as
 * Claude Desktop don't start the bridge in a meaningful folder, so this can't
 * depend on the working directory.
 */
export function defaultOutDir() {
  const documents = path.join(os.homedir(), "Documents");
  const base = fs.existsSync(documents) ? documents : os.homedir();
  return path.join(base, "Abundance Exports");
}

export function parseArgs(argv) {
  const opts = {
    port: Number(process.env.ABUNDANCE_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT,
    outDir: defaultOutDir(),
    origins: [],
    label: null,
    printToken: false,
    newToken: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === "--port") opts.port = Number(next());
    else if (arg === "--out-dir") opts.outDir = path.resolve(next());
    else if (arg === "--origin") opts.origins.push(next());
    else if (arg === "--label") opts.label = next().trim().slice(0, 60);
    else if (arg === "--print-token") opts.printToken = true;
    else if (arg === "--new-token") opts.newToken = true;
    else throw new Error(`Unknown argument ${arg}`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error("--port must be an integer between 0 and 65535");
  }
  return opts;
}

/** Display names for MCP clients that identify themselves by a slug. */
const CLIENT_NAMES = {
  "claude-code": "Claude Code",
  "claude-ai": "Claude",
};

/**
 * How the user's tabs name this chat: --label, or else the folder the chat
 * works in, or else the app it runs in, then the start of the bridge's ID
 * so two chats in one folder can be told apart.
 * @param {{ label?: string|null, cwd?: string, home?: string, client?: { name?: string }, id: string }} details
 */
export function chatLabel({
  label,
  cwd = process.cwd(),
  home = os.homedir(),
  client,
  id,
}) {
  const folder =
    cwd && path.resolve(cwd) !== path.resolve(home) && path.basename(cwd);
  const clientName = client?.name
    ? CLIENT_NAMES[client.name] || client.name
    : "";
  const name = (label || folder || clientName || "Chat").slice(0, 60);
  return `${name} · ${id.slice(0, 4)}`;
}

function log(...args) {
  console.error("[abundance-bridge]", ...args);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tokenInfo = loadOrCreateToken({ regenerate: opts.newToken });

  if (opts.printToken) {
    process.stdout.write(tokenInfo.token + "\n");
    return;
  }

  const id = newBridgeId();
  const registry = new BridgeRegistry({
    dir: path.join(bridgeHome(), "bridges"),
    id,
  });
  const hub = new PageHub({
    token: tokenInfo.token,
    port: opts.port,
    extraOrigins: opts.origins,
    bridgeVersion: VERSION,
    id,
    label: chatLabel({ label: opts.label, id }),
    registry,
  });
  hub.on("session", (s) =>
    log(
      `tab connected: ${s.id} ${formatProject(s.info.project)} from ${s.origin}`,
    ),
  );
  hub.on("session-closed", (s, code) =>
    log(`tab disconnected: ${s.id} (${code})`),
  );
  hub.on("rejected", ({ reason, origin }) =>
    log(`refused connection from ${origin || "unknown origin"}: ${reason}`),
  );
  hub.on("handed-off", () =>
    log(
      `an older bridge took over port ${opts.port}; tabs already connected stay connected through port ${hub.ownPort}`,
    ),
  );
  hub.on("error", (err) => log(`error: ${err.message}`));
  // Nothing else removes this chat from the list of bridges if it exits abruptly
  process.on("exit", () => registry.stop());

  try {
    await hub.start();
    const holder = hub.sharedPortHolder();
    log(
      `listening on ws://127.0.0.1:${hub.ownPort} as "${hub.label}"; tabs look for bridges on port ${opts.port}, ${
        {
          self: "which this bridge holds",
          peer: `held by another chat's bridge (${holder.label})`,
          other: "held by another program (an older bridge?)",
          free: "free for now",
          none: "none set",
        }[holder.kind]
      }`,
    );
  } catch (err) {
    log(`could not listen for tabs: ${err.message}`);
  }
  log(
    `pairing token: ${tokenInfo.token}${tokenInfo.file ? ` (stored in ${tokenInfo.file})` : ""}`,
  );
  log(`files are written to ${opts.outDir}`);

  const { server } = createMcpServer(hub, {
    outDir: opts.outDir,
    tokenInfo,
    version: VERSION,
    onClientInfo: (client) => {
      const label = chatLabel({ label: opts.label, client, id });
      if (label !== hub.label) hub.setLabel(label);
    },
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    await hub.stop().catch(() => {});
    await server.close().catch(() => {});
    process.exit(0);
  };
  process.stdin.on("close", shutdown);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function realPath(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

function formatProject(project) {
  if (!project) return "(no project)";
  return `${project.owner}/${project.repo}`;
}

// npm runs the published bin through a symlink, so compare real paths.
const isMain =
  process.argv[1] &&
  realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    log(err.stack || err.message);
    process.exit(1);
  });
}
