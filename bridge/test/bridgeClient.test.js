/**
 * Integration test: the page's real AgentBridgeClient talking to the real
 * PageHub over a real socket, with the in-page runtime replaced by a stub.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { AgentBridgeClient } from "../../src/agent/bridgeClient.js";
import { ERROR_CODES, ToolError } from "../../src/agent/protocol.js";
import { PageHub } from "../pageHub.js";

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

  it("follows the bridge when another chat takes it over", async () => {
    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    await waitFor(() => client.getState().status === "connected");

    const other = new PageHub({ token: TOKEN, port });
    await other.claim();
    const old = hub;
    hub = other;
    await old.stop();
    await waitFor(() => other.listSessions().length === 1, 5000);
    // The hub lists the session when the hello arrives; the client counts as
    // connected only when the hub's answer gets back to it.
    await waitFor(() => client.getState().status === "connected");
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
    expect(sessionStorage.getItem("abundance-agent-bridge-resume")).toEqual(
      expect.any(String),
    );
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

  it("says no to a second question and when the connection ends", async () => {
    const first = client.askUser({ title: "a", message: "a" });
    expect(await client.askUser({ title: "b", message: "b" })).toBe(false);
    expect(client.getState().confirmation.title).toBe("a");
    client.answerConfirmation(client.getState().confirmation.id + 1, true);
    expect(client.getState().confirmation).not.toBeNull();

    client.start();
    client.updateSettings({ enabled: true, port, token: TOKEN });
    // Changing the settings drops the old (unopened) connection
    expect(await first).toBe(false);
    expect(client.getState().confirmation).toBeNull();

    await waitFor(() => client.getState().status === "connected");
    const pending = client.askUser({ title: "c", message: "c" });
    client.updateSettings({ enabled: false });
    expect(await pending).toBe(false);
  });
});
