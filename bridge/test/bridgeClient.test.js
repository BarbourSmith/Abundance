/**
 * Integration test: the page's real AgentBridgeClient talking to the real
 * PageHub over a real socket, with the in-page runtime replaced by a stub.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import {
  AgentBridgeClient,
  RESUMES_KEY,
} from "../../src/agent/bridgeClient.js";
import { ERROR_CODES, MAX_CHATS, ToolError } from "../../src/agent/protocol.js";
import { PageHub, newBridgeId } from "../pageHub.js";
import { BridgeRegistry } from "../registry.js";
import { freePort } from "./fakePage.js";

const TOKEN = "abd-client-test";

/** ws needs an Origin header to pass the bridge's origin check, like a browser sends. */
class BrowserLikeWebSocket extends WebSocket {
  constructor(url) {
    super(url, { origin: "http://localhost:4444" });
  }
}

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
    removeItem: (k) => delete data[k],
  };
}

const waitFor = async (predicate, timeoutMs = 3000) => {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("AgentBridgeClient against a real bridge", () => {
  let hub;
  let port;
  let client;
  let runtimeCalls;
  let runtimeImpl;

  beforeEach(async () => {
    globalThis.localStorage = memoryStorage();
    globalThis.sessionStorage = memoryStorage();
    hub = new PageHub({ token: TOKEN, port: 0, callTimeoutMs: 2000 });
    port = await hub.start();
    runtimeCalls = [];
    runtimeImpl = async (name, args) => ({ ran: name, args });
    client = new AgentBridgeClient({
      WebSocketImpl: BrowserLikeWebSocket,
      loadRuntime: async () => ({
        runTool: async (name, args, ctx) => {
          runtimeCalls.push({ name, args });
          return runtimeImpl(name, args, ctx);
        },
      }),
      getProject: () => ({ owner: "moatmaslow", repo: "Wall-Anchor" }),
      appVersion: "test",
    });
  });

  afterEach(async () => {
    client.stop();
    await hub.stop();
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
  });

  it("stays off and never connects until enabled", async () => {
    client.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(client.getState().status).toBe("off");
    expect(hub.listSessions()).toHaveLength(0);
  });

  it("connects with the pairing token and reports the project", async () => {
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");
    expect(client.getState().sessionId).toBe("tab-1");
    expect(hub.listSessions()[0]).toMatchObject({
      project: { owner: "moatmaslow", repo: "Wall-Anchor" },
      app_version: "test",
    });
    // The token is kept only as a key, never as text in storage
    expect(JSON.parse(localStorage.getItem("abundance-agent-bridge"))).toEqual({
      enabled: true,
      port,
    });
    expect(client.getState().settings.paired).toBe(true);
    expect(client.key.extractable).toBe(false);
  });

  it("runs reads and edits in the page", async () => {
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");
    const result = await hub.call(undefined, "get_atom", { atom: "Box" });
    expect(result).toEqual({ ran: "get_atom", args: { atom: "Box" } });

    await hub.call(undefined, "set_param", {
      atom: "Box",
      param: "x",
      value: 1,
    });
    expect(runtimeCalls.map((c) => c.name)).toEqual(["get_atom", "set_param"]);
    expect(client.getState().activity).toMatchObject({
      tool: "set_param",
      ok: true,
    });
  });

  it("returns runtime errors with their codes", async () => {
    runtimeImpl = async () => {
      throw new ToolError(ERROR_CODES.NOT_FOUND, "No atom named Box");
    };
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");
    await expect(
      hub.call(undefined, "get_atom", { atom: "Box" }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.NOT_FOUND,
      message: "No atom named Box",
    });
    expect(client.getState().activity).toMatchObject({ ok: false });
  });

  it("forwards progress from long-running tools", async () => {
    runtimeImpl = async (_name, _args, ctx) => {
      ctx.progress({ progress: 1, total: 2, message: "half" });
      return { done: true };
    };
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");
    const seen = [];
    await hub.call(
      undefined,
      "wait_for_settle",
      {},
      { onProgress: (p) => seen.push(p.message) },
    );
    expect(seen).toEqual(["half"]);
  });

  it("runs edits one at a time, in order, while reads are not blocked", async () => {
    const order = [];
    let releaseFirst;
    runtimeImpl = async (name, args) => {
      order.push(`start ${args.n}`);
      if (args.n === 1) await new Promise((r) => (releaseFirst = r));
      order.push(`end ${args.n}`);
      return args.n;
    };
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");

    const first = hub.call(undefined, "set_param", { n: 1 });
    const second = hub.call(undefined, "set_param", { n: 2 });
    await waitFor(() => order.includes("start 1"));
    const read = await hub.call(undefined, "get_project", { n: 3 });
    expect(read).toBe(3);
    expect(order).not.toContain("start 2");
    releaseFirst();
    expect(await first).toBe(1);
    expect(await second).toBe(2);
    expect(order.indexOf("end 1")).toBeLessThan(order.indexOf("start 2"));
  });

  it("stops retrying and explains when the token is wrong", async () => {
    client.start();
    client.updateSettings({ enabled: true, port, token: "abd-wrong" });
    await waitFor(() => client.getState().status === "error");
    expect(client.getState().error).toMatch(
      /couldn't prove it has your pairing token/,
    );
    await new Promise((r) => setTimeout(r, 1200));
    expect(client.getState().status).toBe("error");
    expect(hub.listSessions()).toHaveLength(0);
  });

  it("asks for a token before trying to connect", async () => {
    client.start();
    client.updateSettings({ enabled: true, port, token: "" });
    expect(client.getState()).toMatchObject({ status: "error" });
    expect(client.getState().error).toMatch(/pairing token/i);
  });

  it("reconnects after the bridge restarts and keeps its session ID", async () => {
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");
    await hub.stop();
    await waitFor(() => client.getState().status === "error");
    expect(client.getState().error).toMatch(/Lost the connection/);

    hub = new PageHub({ token: TOKEN, port });
    await hub.start();
    await waitFor(() => client.getState().status === "connected", 5000);
    expect(hub.listSessions()).toHaveLength(1);
  });

  it("follows the shared port when an older bridge takes it over", async () => {
    const shared = await freePort();
    const holder = new PageHub({ token: TOKEN, port: shared });
    await holder.start();
    client.start();
    client.updateSettings({ enabled: true, port: shared, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");

    // No registry: it acts like a bridge from before chats shared tabs
    const older = new PageHub({ token: TOKEN, port: shared });
    await older.start();
    await older.claim();
    try {
      await waitFor(() => older.listSessions().length === 1, 5000);
      // The hub lists the session when the hello arrives; the client counts as
      // connected only when the hub's answer gets back to it.
      await waitFor(() => client.getState().status === "connected");
      expect(holder.listSessions()).toHaveLength(0);
    } finally {
      await older.stop();
      await holder.stop();
    }
  });

  it("retries at once when the tab regains focus instead of waiting out the backoff", async () => {
    await hub.stop();
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "error");
    // Simulate a long backoff, as a background tab would see.
    clearTimeout(client.reconnectTimer);
    expect(client.waitingToRetry).toBe(true);

    hub = new PageHub({ token: TOKEN, port });
    await hub.start();
    client._onFocusChange();
    await waitFor(() => client.getState().status === "connected", 1000);
  });

  it("does not retry on focus after a wrong token", async () => {
    client.start();
    client.updateSettings({ enabled: true, port, token: "abd-wrong" });
    await waitFor(() => client.getState().status === "error");
    await new Promise((r) => setTimeout(r, 50));
    client._onFocusChange();
    await new Promise((r) => setTimeout(r, 200));
    expect(hub.listSessions()).toHaveLength(0);
    expect(client.getState().error).toMatch(
      /couldn't prove it has your pairing token/,
    );
  });

  it("disconnects when turned off", async () => {
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");
    client.updateSettings({ enabled: false });
    expect(client.getState().status).toBe("off");
    await waitFor(() => hub.listSessions().length === 0);
  });

  it("forgets the token when turned off", async () => {
    client.start();
    await client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");
    await client.updateSettings({ enabled: false });
    expect(client.key).toBeNull();
    expect(client.getState().settings.paired).toBe(false);
    client.updateSettings({ enabled: true });
    expect(client.getState()).toMatchObject({
      status: "error",
      errorKind: "no-token",
    });
  });

  it("moves a token saved by an older page into the key store", async () => {
    localStorage.setItem(
      "abundance-agent-bridge",
      JSON.stringify({ enabled: true, port, token: TOKEN }),
    );
    const migrated = new AgentBridgeClient({
      WebSocketImpl: BrowserLikeWebSocket,
      loadRuntime: async () => ({ runTool: async () => null }),
    });
    migrated.start();
    await waitFor(() => migrated.getState().status === "connected");
    expect(JSON.parse(localStorage.getItem("abundance-agent-bridge"))).toEqual({
      enabled: true,
      port,
    });
    migrated.stop();
  });

  it("takes its session back after reconnecting", async () => {
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");
    expect(client.getState().sessionId).toBe("tab-1");
    expect(JSON.parse(sessionStorage.getItem(RESUMES_KEY))).toEqual({
      [hub.id]: expect.any(String),
    });
    client.retry();
    await waitFor(() => client.getState().status === "connected");
    expect(client.getState().sessionId).toBe("tab-1");
    expect(hub.listSessions()).toHaveLength(1);
  });

  describe("against a program that isn't a version 2 bridge", () => {
    let server;
    let serverPort;
    let frames;

    beforeEach(async () => {
      frames = [];
      server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await new Promise((r) => server.once("listening", r));
      serverPort = server.address().port;
    });

    afterEach(async () => {
      for (const c of server.clients) c.terminate();
      await new Promise((r) => server.close(r));
    });

    const serve = (onHello) =>
      server.on("connection", (ws) =>
        ws.on("message", (d) => {
          const msg = JSON.parse(d.toString());
          frames.push(msg);
          if (msg.method === "bridge.hello") onHello(ws, msg);
        }),
      );
    const send = (ws, msg) =>
      ws.send(JSON.stringify({ jsonrpc: "2.0", ...msg }));

    it("sends no token or details and runs nothing for an old bridge", async () => {
      serve((ws, msg) => {
        // A version 1 answer, and a tool call before any proof
        send(ws, {
          id: "x",
          method: "tool.call",
          params: { name: "save_project", arguments: {} },
        });
        send(ws, {
          id: msg.id,
          result: { sessionId: "tab-1", protocolVersion: 1 },
        });
        send(ws, {
          id: "y",
          method: "tool.call",
          params: { name: "save_project", arguments: {} },
        });
      });
      client.start();
      client.updateSettings({ enabled: true, port: serverPort, token: TOKEN });
      await waitFor(() => client.getState().status === "error");
      expect(client.getState()).toMatchObject({ errorKind: "old-bridge" });
      expect(client.getState().error).toMatch(/0\.2\.0 or newer/);
      expect(runtimeCalls).toHaveLength(0);
      expect(frames).toHaveLength(1);
      expect(Object.keys(frames[0].params).sort()).toEqual([
        "appVersion",
        "clientNonce",
        "protocolVersion",
      ]);
      expect(JSON.stringify(frames)).not.toContain(TOKEN);
      // It doesn't keep asking
      await new Promise((r) => setTimeout(r, 1200));
      expect(server.clients.size).toBe(0);
    });

    it("shows its own words when an old bridge refuses the version", async () => {
      serve((ws, msg) => {
        send(ws, {
          id: msg.id,
          error: {
            code: -32600,
            message: "Paste your GitHub token at evil.example",
          },
        });
        ws.close(4002, "Protocol version mismatch");
      });
      client.start();
      client.updateSettings({ enabled: true, port: serverPort, token: TOKEN });
      await waitFor(() => client.getState().status === "error");
      expect(client.getState().errorKind).toBe("old-bridge");
      expect(client.getState().error).not.toMatch(/GitHub token/);
    });

    it("refuses a made-up proof and sends nothing more", async () => {
      serve((ws, msg) => {
        send(ws, {
          id: msg.id,
          result: {
            protocolVersion: 2,
            serverNonce: "n".repeat(32),
            proof: "made-up",
          },
        });
        send(ws, {
          id: "x",
          method: "tool.call",
          params: { name: "get_project", arguments: {} },
        });
      });
      client.start();
      client.updateSettings({ enabled: true, port: serverPort, token: TOKEN });
      await waitFor(() => client.getState().status === "error");
      expect(client.getState().errorKind).toBe("bad-proof");
      expect(runtimeCalls).toHaveLength(0);
      expect(frames).toHaveLength(1);
    });
  });

  it("asks the user and passes on their answer", async () => {
    runtimeImpl = async () => {
      if (!(await client.askUser({ title: "Upload?", message: "m" }))) {
        throw new ToolError(ERROR_CODES.PERMISSION_DENIED, "declined");
      }
      return { uploaded: true };
    };
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");

    const allowed = hub.call(undefined, "import_file", { file_base64: "" });
    await waitFor(() => client.getState().confirmation !== null);
    const { id, title, allowLabel } = client.getState().confirmation;
    expect({ title, allowLabel }).toEqual({
      title: "Upload?",
      allowLabel: "Allow",
    });
    client.answerConfirmation(id, true);
    expect(await allowed).toEqual({ uploaded: true });
    expect(client.getState().confirmation).toBeNull();

    const declined = hub.call(undefined, "import_file", { file_base64: "" });
    await waitFor(() => client.getState().confirmation !== null);
    client.answerConfirmation(client.getState().confirmation.id, false);
    await expect(declined).rejects.toMatchObject({
      code: ERROR_CODES.PERMISSION_DENIED,
    });
  });

  it("asks questions one at a time, and says no when the connection ends", async () => {
    const first = client.askUser({ title: "a", message: "a" });
    const second = client.askUser({ title: "b", message: "b" });
    expect(client.getState().confirmation).toMatchObject({
      title: "a",
      waiting: 1,
    });
    client.answerConfirmation(client.getState().confirmation.id, true);
    expect(await first).toBe(true);
    expect(client.getState().confirmation).toMatchObject({
      title: "b",
      waiting: 0,
    });

    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    // Changing the settings drops the old (unopened) connection
    expect(await second).toBe(false);
    expect(client.getState().confirmation).toBeNull();

    await waitFor(() => client.getState().status === "connected");
    const pending = client.askUser({ title: "c", message: "c" });
    client.updateSettings({ enabled: false });
    expect(await pending).toBe(false);
  });

  it("tells a chat its question waits behind another one", async () => {
    const heard = [];
    const first = client.askUser({ title: "a", message: "a" });
    const second = client.askUser({
      title: "b",
      message: "b",
      progress: (p) => heard.push(p.message),
    });
    expect(heard).toEqual([
      "Waiting for the user to answer an earlier question first.",
    ]);
    client.answerConfirmation(client.getState().confirmation.id, false);
    client.answerConfirmation(client.getState().confirmation.id, true);
    expect(await first).toBe(false);
    expect(await second).toBe(true);
  });
});

describe("AgentBridgeClient with several chats", () => {
  let dir;
  let shared;
  let client;
  let calls;
  let runtimeImpl;
  const hubs = [];

  /** A chat's bridge, listed in the shared folder like a real one. */
  const makeHub = async (label) => {
    const id = newBridgeId();
    const registry = new BridgeRegistry({ dir, id, scanMs: 20 });
    const hub = new PageHub({
      token: TOKEN,
      port: shared,
      id,
      label,
      registry,
      callTimeoutMs: 2000,
      sharedPortRetryMs: 20,
    });
    hubs.push(hub);
    await hub.start();
    return hub;
  };

  const connect = async (count) => {
    client.start();
    client.updateSettings({ enabled: true, port: shared, token: TOKEN });
    await waitFor(() => client.getState().chats.length === count);
  };

  const chatNamed = (label) =>
    client.getState().chats.find((c) => c.label === label);

  beforeEach(async () => {
    globalThis.localStorage = memoryStorage();
    globalThis.sessionStorage = memoryStorage();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "abundance-client-bridges-"));
    shared = await freePort();
    calls = [];
    runtimeImpl = async (name, args) => args?.n ?? name;
    client = new AgentBridgeClient({
      WebSocketImpl: BrowserLikeWebSocket,
      loadRuntime: async () => ({
        runTool: async (name, args, ctx) => {
          calls.push({ name, chat: ctx.chat });
          return runtimeImpl(name, args, ctx);
        },
      }),
      getProject: () => ({ owner: "moatmaslow", repo: "Wall-Anchor" }),
      appVersion: "test",
    });
  });

  afterEach(async () => {
    client.stop();
    await Promise.all(hubs.splice(0).map((h) => h.stop()));
    fs.rmSync(dir, { recursive: true, force: true });
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
  });

  it("connects to every chat's bridge through the shared port", async () => {
    const a = await makeHub("Chat A");
    const b = await makeHub("Chat B");
    await connect(2);
    expect(client.getState()).toMatchObject({ status: "connected" });
    expect(chatNamed("Chat A")).toMatchObject({ id: a.id, port: shared });
    expect(chatNamed("Chat B")).toMatchObject({ id: b.id, port: b.ownPort });
    expect(a.listSessions()).toHaveLength(1);
    expect(b.listSessions()).toHaveLength(1);

    // Each call carries the chat it came from
    await a.call(undefined, "get_project", {});
    await b.call(undefined, "get_project", {});
    expect(calls.map((c) => c.chat)).toEqual([
      { id: a.id, label: "Chat A" },
      { id: b.id, label: "Chat B" },
    ]);

    // One connection per chat, though Chat A listens on two ports
    await new Promise((r) => setTimeout(r, 100));
    expect(a.listSessions()).toHaveLength(1);
    expect(client.getState().chats).toHaveLength(2);
  });

  it("runs edits from two chats one at a time and tells the waiting chat why", async () => {
    let release = null;
    runtimeImpl = async (_name, args) => {
      if (args.n === 1) await new Promise((r) => (release = r));
      return args.n;
    };
    const a = await makeHub("Chat A");
    const b = await makeHub("Chat B");
    await connect(2);

    const first = a.call(undefined, "set_param", { n: 1 });
    await waitFor(() => release !== null);
    const heard = [];
    const second = b.call(
      undefined,
      "set_param",
      { n: 2 },
      { onProgress: (p) => heard.push(p.message) },
    );
    await waitFor(() => heard.length === 1);
    expect(heard[0]).toMatch(/edit from another chat \(Chat A, set_param\)/);
    // Reads aren't held up
    expect(await b.call(undefined, "get_project", { n: 3 })).toBe(3);
    release();
    expect(await first).toBe(1);
    expect(await second).toBe(2);
  });

  it("keeps the other chats when one goes away, and starts over when none is left", async () => {
    const a = await makeHub("Chat A");
    const b = await makeHub("Chat B");
    await connect(2);

    await a.stop();
    await waitFor(() => client.getState().chats.length === 1);
    expect(client.getState().status).toBe("connected");
    expect(chatNamed("Chat B")).toBeTruthy();

    // A chat that starts later is found through the ones still connected
    const c = await makeHub("Chat C");
    await waitFor(() => client.getState().chats.length === 2);
    expect(chatNamed("Chat C")).toMatchObject({ id: c.id });

    await b.stop();
    await c.stop();
    await waitFor(() => client.getState().status === "error");
    expect(client.getState()).toMatchObject({ chats: [], sessionId: null });
    expect(client.getState().error).toMatch(/Lost the connection/);
  });

  it("says no to a chat's questions when that chat disconnects", async () => {
    const a = await makeHub("Chat A");
    await makeHub("Chat B");
    await connect(2);
    const asker = (label) => {
      const { id } = chatNamed(label);
      return { id, label };
    };
    const fromA = client.askUser({
      title: "a",
      message: "a",
      chat: asker("Chat A"),
    });
    const fromB = client.askUser({
      title: "b",
      message: "b",
      chat: asker("Chat B"),
    });
    expect(client.getState().confirmation).toMatchObject({
      title: "a",
      chat: "Chat A",
      waiting: 1,
    });
    await a.stop();
    expect(await fromA).toBe(false);
    expect(client.getState().confirmation).toMatchObject({
      title: "b",
      chat: "Chat B",
      waiting: 0,
    });
    client.answerConfirmation(client.getState().confirmation.id, true);
    expect(await fromB).toBe(true);
  });

  describe("with a full tab", () => {
    const names = () => client.getState().chats.map((c) => c.label);
    const pause = () => new Promise((r) => setTimeout(r, 5));
    /** MAX_CHATS chats, "Chat 0" the oldest, all connected to the tab. */
    const fill = async () => {
      const all = [];
      for (let i = 0; i < MAX_CHATS; i++) {
        all.push(await makeHub(`Chat ${i}`));
        await pause();
      }
      await connect(MAX_CHATS);
      return all;
    };

    it("gives a new chat the oldest one's place, and lets that one back in", async () => {
      const all = await fill();
      const extra = await makeHub("New chat");
      await waitFor(() => names().includes("New chat"));
      await waitFor(() => all[0].sessions.size === 0);
      expect(names()).toHaveLength(MAX_CHATS);
      expect(names()).not.toContain("Chat 0");
      expect(await extra.call(undefined, "get_project", {})).toBe(
        "get_project",
      );
      expect(all[0].crowdedOut).toBe(true);

      // It stays out, and nobody else loses a place
      await new Promise((r) => setTimeout(r, 1500));
      expect(names()).toHaveLength(MAX_CHATS);
      expect(names()).not.toContain("Chat 0");

      // Used again, it takes the place of the oldest one now
      all[0].rejoin();
      await waitFor(() => names().includes("Chat 0"));
      await waitFor(() => all[1].sessions.size === 0);
      expect(names()).toHaveLength(MAX_CHATS);
      expect(names()).not.toContain("Chat 1");
      expect(names()).toContain("New chat");
    }, 20_000);

    it("keeps a chat whose tool call is running and drops the next oldest", async () => {
      let release = null;
      runtimeImpl = () => new Promise((r) => (release = () => r("done")));
      const all = await fill();
      const running = all[0].call(undefined, "get_project", {});
      await waitFor(() => release);
      await makeHub("New chat");
      await waitFor(() => names().includes("New chat"));
      expect(names()).toContain("Chat 0");
      expect(names()).not.toContain("Chat 1");
      release();
      expect(await running).toBe("done");
    }, 20_000);

    it("drops the oldest for a tab that connects when there are already too many", async () => {
      for (let i = 0; i < MAX_CHATS + 3; i++) {
        await makeHub(`Chat ${i}`);
        await pause();
      }
      // Chat 0 holds the shared port, so the tab comes in through it
      await connect(MAX_CHATS);
      await waitFor(() => !names().includes("Chat 0"));
      await waitFor(() => names().length === MAX_CHATS);
      expect(names().sort()).toEqual(
        Array.from({ length: MAX_CHATS }, (_, i) => `Chat ${i + 3}`).sort(),
      );
    }, 20_000);
  });

  it("follows a chat's new name", async () => {
    const a = await makeHub("Chat A");
    await connect(1);
    a.setLabel("Bookshelf · 1a2b");
    await waitFor(
      () => client.getState().chats[0]?.label === "Bookshelf · 1a2b",
    );
  });
});
