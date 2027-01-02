import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import {
  CLOSE_CODES,
  ERROR_CODES,
  isAllowedOrigin,
  proofMessage,
} from "../../src/agent/protocol.js";
import { PageHub, newBridgeId, requestHandoff } from "../pageHub.js";
import { BridgeRegistry } from "../registry.js";
import { signProof } from "../token.js";
import { connectFakePage, freePort } from "./fakePage.js";

const TOKEN = "abd-test-token";

const waitFor = async (predicate, timeoutMs = 3000) => {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("isAllowedOrigin", () => {
  it("accepts production and any loopback dev origin", () => {
    expect(isAllowedOrigin("https://abundance.maslowcnc.com")).toBe(true);
    expect(isAllowedOrigin("http://localhost:4444")).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:4173")).toBe(true);
    expect(isAllowedOrigin("http://localhost")).toBe(true);
  });

  it("rejects everything else", () => {
    expect(isAllowedOrigin(undefined)).toBe(false);
    expect(isAllowedOrigin("https://evil.example")).toBe(false);
    expect(isAllowedOrigin("http://abundance.maslowcnc.com")).toBe(false);
    expect(isAllowedOrigin("https://localhost:4444")).toBe(false);
    expect(isAllowedOrigin("http://localhost.evil.example")).toBe(false);
    expect(
      isAllowedOrigin("https://abundance.maslowcnc.com.evil.example"),
    ).toBe(false);
  });

  it("accepts explicitly listed extra origins", () => {
    expect(
      isAllowedOrigin("https://preview.example", ["https://preview.example"]),
    ).toBe(true);
  });
});

describe("PageHub", () => {
  let hub;
  let port;
  const pages = [];
  const page = (opts) => {
    const p = connectFakePage(port, { token: TOKEN, ...opts });
    pages.push(p);
    return p;
  };

  beforeEach(async () => {
    hub = new PageHub({
      token: TOKEN,
      port: 0,
      helloTimeoutMs: 300,
      callTimeoutMs: 500,
    });
    port = await hub.start();
  });

  afterEach(async () => {
    pages.splice(0).forEach((p) => p.ws.terminate());
    await hub.stop();
  });

  it("binds to loopback only", () => {
    expect(hub.servers.get(port).address().address).toBe("127.0.0.1");
  });

  it("tells the page which chat it is", async () => {
    const p = page({ protocolVersion: 2 });
    const auth = await p.hello;
    expect(p.challenge).toMatchObject({ bridgeId: hub.id, label: hub.label });
    expect(auth.result).toMatchObject({ bridgeId: hub.id, label: hub.label });
    expect(hub.id).toMatch(/^[0-9a-f]{8}$/);
    expect(hub.label).toBe(`Chat ${hub.id.slice(0, 4)}`);
  });

  it("completes the handshake and lists the session", async () => {
    const p = page();
    const hello = await p.hello;
    expect(hello.result.sessionId).toBe("tab-1");
    expect(hello.result.protocolVersion).toBe(1);
    const sessions = hub.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      session_id: "tab-1",
      active: true,
      project: { owner: "moatmaslow", repo: "Wall-Anchor" },
    });
  });

  it("refuses a wrong token and closes the socket", async () => {
    const p = page({ token: "abd-wrong" });
    const hello = await p.hello;
    expect(hello.error.code).toBe(ERROR_CODES.PERMISSION_DENIED);
    const closed = await p.closed;
    expect(closed.code).toBe(CLOSE_CODES.BAD_TOKEN);
    expect(hub.listSessions()).toHaveLength(0);
  });

  it("refuses an origin that is not allowed before upgrading", async () => {
    const p = page({ origin: "https://evil.example" });
    await expect(p.opened).rejects.toThrow("HTTP 403");
  });

  it("refuses a protocol mismatch with an explanation", async () => {
    const p = page({ protocolVersion: 99 });
    const hello = await p.hello;
    expect(hello.error.message).toMatch(/Protocol mismatch/);
    expect((await p.closed).code).toBe(CLOSE_CODES.VERSION_MISMATCH);
  });

  describe("version 2 handshake", () => {
    it("opens a session without the token ever being sent", async () => {
      const frames = [];
      const p = page({ protocolVersion: 2 });
      const send = p.send.bind(p);
      p.send = (msg) => {
        frames.push(JSON.stringify(msg));
        send(msg);
      };
      const auth = await p.hello;
      expect(p.bridgeProved).toBe(true);
      expect(p.challenge).toMatchObject({ protocolVersion: 2 });
      expect(p.challenge.sessionId).toBeUndefined();
      expect(auth.result).toMatchObject({
        sessionId: "tab-1",
        protocolVersion: 2,
      });
      expect(frames.join("")).not.toContain(TOKEN);
      expect(hub.listSessions()).toHaveLength(1);
      expect(await hub.call(undefined, "get_project", {})).toEqual({
        ok: true,
      });
    });

    it("opens no session until the page proves itself", async () => {
      const p = page({ protocolVersion: 2, sendAuth: false });
      await p.hello;
      expect(p.bridgeProved).toBe(true);
      expect(hub.listSessions()).toHaveLength(0);
      await expect(
        hub.call(undefined, "get_project", {}),
      ).rejects.toMatchObject({ code: ERROR_CODES.NO_PROJECT });
      expect((await p.closed).code).toBe(CLOSE_CODES.HELLO_TIMEOUT);
      expect(p.calls).toHaveLength(0);
    });

    it("sends the tab's details only after the bridge proved itself", async () => {
      const frames = [];
      const p = page({ protocolVersion: 2, clientId: "tab-a" });
      p.ws.on("message", () => {});
      const send = p.send.bind(p);
      p.send = (msg) => {
        frames.push(msg);
        send(msg);
      };
      await p.hello;
      expect(Object.keys(frames[0].params).sort()).toEqual([
        "appVersion",
        "clientNonce",
        "protocolVersion",
      ]);
      expect(frames[1].params).toMatchObject({ clientId: "tab-a" });
      expect(hub.listSessions()[0].project).toEqual({
        owner: "moatmaslow",
        repo: "Wall-Anchor",
      });
    });

    it("lets a tab take its session back only with its resume secret", async () => {
      const real = page({ protocolVersion: 2, clientId: "tab-a" });
      const first = (await real.hello).result;
      expect(first.sessionId).toBe("tab-1");
      expect(first.resume).toEqual(expect.any(String));

      // Same client ID, no secret: a new session, and the real tab stays
      const copy = page({ protocolVersion: 2, clientId: "tab-a" });
      expect((await copy.hello).result.sessionId).toBe("tab-2");
      const wrong = page({
        protocolVersion: 2,
        clientId: "tab-a",
        resume: "x".repeat(32),
      });
      expect((await wrong.hello).result.sessionId).toBe("tab-3");
      expect(hub.sessions.get("tab-1").ws.readyState).toBe(1);

      // The real tab reconnecting with its secret replaces only itself
      const back = page({
        protocolVersion: 2,
        clientId: "tab-a",
        resume: first.resume,
      });
      const again = (await back.hello).result;
      expect(again.sessionId).toBe("tab-1");
      expect(again.resume).not.toBe(first.resume);
      expect((await real.closed).code).toBe(CLOSE_CODES.REPLACED);
    });

    it("refuses a page that signs with the wrong token", async () => {
      const p = page({ protocolVersion: 2, proofToken: "abd-wrong" });
      const auth = await p.hello;
      expect(auth.error.code).toBe(ERROR_CODES.PERMISSION_DENIED);
      expect((await p.closed).code).toBe(CLOSE_CODES.BAD_TOKEN);
      expect(hub.listSessions()).toHaveLength(0);
    });

    it("gives a page with another token a proof that doesn't check out", async () => {
      const p = page({
        protocolVersion: 2,
        token: "abd-other",
        sendAuth: false,
      });
      await p.hello;
      expect(p.bridgeProved).toBe(false);
    });

    it("refuses a hello without a usable nonce", async () => {
      const p = page({ protocolVersion: 2, clientNonce: "short" });
      const hello = await p.hello;
      expect(hello.error.code).toBe(ERROR_CODES.INVALID_REQUEST);
      expect((await p.closed).code).toBe(CLOSE_CODES.HELLO_TIMEOUT);
    });

    it("signs HMAC-SHA256 of the shared message, as WebCrypto would", () => {
      const expected = crypto
        .createHmac("sha256", "abd-key")
        .update("abundance-bridge-v2|page|aaaa|bbbb")
        .digest("base64url");
      expect(proofMessage("page", "aaaa", "bbbb")).toBe(
        "abundance-bridge-v2|page|aaaa|bbbb",
      );
      expect(signProof("abd-key", "page", "aaaa", "bbbb")).toBe(expected);
    });
  });

  it("closes connections that never say hello", async () => {
    const p = page({ sendHello: false });
    await p.opened;
    expect((await p.closed).code).toBe(CLOSE_CODES.HELLO_TIMEOUT);
  });

  it("relays a tool call and returns the page's result", async () => {
    page({ handler: async (name, args) => ({ echoed: { name, args } }) });
    await pages[0].hello;
    const result = await hub.call(undefined, "get_atom", { atom: "id-1" });
    expect(result).toEqual({
      echoed: { name: "get_atom", args: { atom: "id-1" } },
    });
  });

  it("turns page errors into ToolErrors with the page's code", async () => {
    page({
      handler: async () => {
        const err = new Error("Edits are turned off");
        err.code = ERROR_CODES.PERMISSION_DENIED;
        throw err;
      },
    });
    await pages[0].hello;
    await expect(hub.call(undefined, "set_param", {})).rejects.toMatchObject({
      code: ERROR_CODES.PERMISSION_DENIED,
      message: "Edits are turned off",
    });
  });

  it("times out when the page never answers", async () => {
    page({ handler: async () => undefined });
    await pages[0].hello;
    await expect(
      hub.call(undefined, "get_project", {}, { timeoutMs: 100 }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.TIMEOUT,
    });
  });

  it("forwards progress and treats it as a sign of life", async () => {
    const progress = [];
    page({
      handler: async (_name, _args, ctx) => {
        for (let i = 1; i <= 3; i++) {
          await new Promise((r) => setTimeout(r, 80));
          ctx.progress({ progress: i, total: 3, message: `step ${i}` });
        }
        return { done: true };
      },
    });
    await pages[0].hello;
    // 240ms of work with a 150ms timeout only succeeds because progress resets the clock.
    const result = await hub.call(
      undefined,
      "wait_for_settle",
      {},
      {
        timeoutMs: 150,
        onProgress: (p) => progress.push(p.message),
      },
    );
    expect(result).toEqual({ done: true });
    expect(progress).toEqual(["step 1", "step 2", "step 3"]);
  });

  it("fails in-flight calls when the page disconnects", async () => {
    page({ handler: async () => undefined });
    await pages[0].hello;
    const pending = hub.call(undefined, "get_project", {});
    await new Promise((r) => setTimeout(r, 20));
    pages[0].close();
    await expect(pending).rejects.toMatchObject({
      code: ERROR_CODES.NO_PROJECT,
    });
  });

  it("errors clearly when no page is connected", async () => {
    await expect(hub.call(undefined, "get_project", {})).rejects.toThrow(
      /No Abundance page is connected/,
    );
  });

  it("keeps the session ID when the same tab reconnects", async () => {
    const first = page({ clientId: "client-a" });
    expect((await first.hello).result.sessionId).toBe("tab-1");
    const second = page({ clientId: "client-a" });
    expect((await second.hello).result.sessionId).toBe("tab-1");
    expect((await first.closed).code).toBe(CLOSE_CODES.REPLACED);
    expect(hub.listSessions()).toHaveLength(1);
  });

  it("routes to the focused tab, then only moves when the agent chooses", async () => {
    const a = page({
      clientId: "a",
      project: { owner: "o", repo: "A" },
      handler: async () => "A",
    });
    await a.hello;
    const b = page({
      clientId: "b",
      project: { owner: "o", repo: "B" },
      focused: false,
      handler: async () => "B",
    });
    await b.hello;
    expect(await hub.call(undefined, "x", {})).toBe("A");

    b.send({
      jsonrpc: "2.0",
      method: "session.update",
      params: { focused: true },
    });
    // Wait for the update to land rather than a fixed delay (flaky under load).
    for (let i = 0; i < 200 && hub.activeSession()?.id !== "tab-2"; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    // A tab saying it has focus doesn't take calls over by itself
    await expect(hub.call(undefined, "x", {})).rejects.toMatchObject({
      code: ERROR_CODES.CONFLICT,
      message: expect.stringMatching(/tab-2 \(o\/B\).*tab-1 \(o\/A\)/),
    });
    expect(await hub.call("tab-2", "x", {})).toBe("B");
    hub.selectSession("tab-2");
    expect(await hub.call(undefined, "x", {})).toBe("B");

    hub.selectSession("tab-1");
    expect(await hub.call(undefined, "x", {})).toBe("A");
    expect(await hub.call("tab-2", "x", {})).toBe("B");
  });

  it("records project changes from session.update", async () => {
    const p = page();
    await p.hello;
    p.send({
      jsonrpc: "2.0",
      method: "session.update",
      params: { project: { owner: "a", repo: "b" } },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(hub.listSessions()[0].project).toEqual({ owner: "a", repo: "b" });
  });

  it("ignores malformed frames without dropping the session", async () => {
    const p = page({ handler: async () => "still here" });
    await p.hello;
    p.ws.send("not json");
    p.ws.send(JSON.stringify({ hello: "world" }));
    expect(await hub.call(undefined, "x", {})).toBe("still here");
  });
});

describe("PageHub session IDs", () => {
  it("gives a reloaded tab the same session ID after it disconnected", async () => {
    const hub = new PageHub({ token: TOKEN, port: 0 });
    const port = await hub.start();
    const first = connectFakePage(port, {
      token: TOKEN,
      clientId: "reload-me",
    });
    expect((await first.hello).result.sessionId).toBe("tab-1");
    first.close();
    await first.closed;
    await new Promise((r) => setTimeout(r, 20));
    const second = connectFakePage(port, {
      token: TOKEN,
      clientId: "reload-me",
    });
    expect((await second.hello).result.sessionId).toBe("tab-1");
    const other = connectFakePage(port, {
      token: TOKEN,
      clientId: "someone-else",
    });
    expect((await other.hello).result.sessionId).toBe("tab-2");
    second.ws.terminate();
    other.ws.terminate();
    await hub.stop();
  });
});

describe("PageHub shared port", () => {
  const hubs = [];
  const pages = [];
  let shared;
  const makeHub = (opts) => {
    const h = new PageHub({
      token: TOKEN,
      port: shared,
      helloTimeoutMs: 300,
      ...opts,
    });
    hubs.push(h);
    return h;
  };
  const page = (port, opts) => {
    const p = connectFakePage(port, { token: TOKEN, ...opts });
    pages.push(p);
    return p;
  };
  /** What an older bridge's take_over_bridge sends: the token itself (before 0.2.0). */
  const oldHandoff = async (port, token = TOKEN) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/handoff`);
    await new Promise((r) => ws.on("open", r));
    ws.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "bridge.handoff",
        params: { token },
      }),
    );
    const answer = await new Promise((r) =>
      ws.on("message", (d) => r(JSON.parse(d.toString()))),
    );
    ws.terminate();
    return answer;
  };

  beforeEach(async () => {
    shared = await freePort();
  });

  afterEach(async () => {
    pages.splice(0).forEach((p) => p.ws.terminate());
    await Promise.all(hubs.splice(0).map((h) => h.stop()));
  });

  it("listens on a port of its own and on the shared port when it's free", async () => {
    const first = makeHub();
    const own = await first.start();
    expect(own).not.toBe(shared);
    expect(first.ports).toEqual([own, shared]);
    expect(first.holdsSharedPort).toBe(true);
    expect(first.sharedPortHolder()).toEqual({ kind: "self" });

    // A second chat's bridge still starts, on its own port only
    const second = makeHub();
    const secondOwn = await second.start();
    expect(second.ports).toEqual([secondOwn]);
    expect(second.listening).toBe(true);
    expect(second.sharedPortError.code).toBe("EADDRINUSE");
    expect(second.sharedPortHolder()).toEqual({ kind: "other" });

    // Tabs reach each bridge on its own port, and the first through the shared one
    const viaShared = page(shared, { clientId: "a" });
    const viaOwn = page(secondOwn, { clientId: "b" });
    await viaShared.hello;
    await viaOwn.hello;
    expect(first.listSessions()).toHaveLength(1);
    expect(second.listSessions()).toHaveLength(1);
  });

  it("opens the shared port when the bridge holding it stops", async () => {
    const first = makeHub();
    await first.start();
    const second = makeHub({ sharedPortRetryMs: 20 });
    await second.start();
    expect(second.holdsSharedPort).toBe(false);
    await first.stop();
    await waitFor(() => second.holdsSharedPort);
    const p = page(shared);
    await p.hello;
    expect(second.listSessions()).toHaveLength(1);
  });

  it("hands the shared port to an older bridge and keeps its own", async () => {
    const first = makeHub({ yieldCooldownMs: 60_000, sharedPortRetryMs: 20 });
    const own = await first.start();
    const viaShared = page(shared, { clientId: "a" });
    const viaOwn = page(own, { clientId: "b" });
    await viaShared.hello;
    const ownSession = (await viaOwn.hello).result.sessionId;

    const handedOff = new Promise((r) => first.once("handed-off", r));
    const answer = await oldHandoff(shared);
    expect(answer.result).toEqual({ ok: true });
    await handedOff;
    expect(first.handedOff).toBe(true);
    expect(first.holdsSharedPort).toBe(false);
    expect(first.ports).toEqual([own]);
    expect((await viaShared.closed).code).toBe(4007);
    expect(first.listSessions().map((s) => s.session_id)).toEqual([ownSession]);

    // It waits before opening the port again, so the older bridge can have it
    await new Promise((r) => setTimeout(r, 100));
    expect(first.holdsSharedPort).toBe(false);
  });

  it("takes the shared port from a program that doesn't share it", async () => {
    const older = makeHub();
    await older.start();
    const olderPage = page(shared);
    await olderPage.hello;

    const second = makeHub();
    await second.start();
    expect(second.sharedPortHolder()).toEqual({ kind: "other" });
    await second.claim();
    expect(second.holdsSharedPort).toBe(true);
    expect(second.sharedPortError).toBeNull();
    expect(older.handedOff).toBe(true);
    expect((await olderPage.closed).code).toBe(4007);

    const newPage = page(shared);
    await newPage.hello;
    expect(second.listSessions()).toHaveLength(1);

    // And back again, as the older bridge's own take_over_bridge would.
    await older.claim();
    expect(older.handedOff).toBe(false);
    expect(second.handedOff).toBe(true);
  });

  it("keeps the shared port when the token doesn't match", async () => {
    const first = makeHub();
    await first.start();
    const second = makeHub({ token: "some-other-token" });
    await second.start();
    await expect(second.claim()).rejects.toMatchObject({
      code: ERROR_CODES.PERMISSION_DENIED,
    });
    expect(first.holdsSharedPort).toBe(true);
    expect(first.handedOff).toBe(false);
  });

  it("never hands over its own port", async () => {
    const first = makeHub();
    const own = await first.start();
    const answer = await oldHandoff(own);
    expect(answer.error.code).toBe(ERROR_CODES.CONFLICT);
    expect(first.ports).toEqual([own, shared]);
  });

  it("refuses handoff requests from web pages without the token", async () => {
    const first = makeHub();
    await first.start();
    const p = page(shared, { origin: "https://evil.example" });
    await expect(p.opened).rejects.toThrow("HTTP 403");
    expect(first.holdsSharedPort).toBe(true);
  });

  it("still hands over to a bridge before 0.2.0, which sends the token", async () => {
    const first = makeHub();
    await first.start();
    const handedOff = new Promise((r) => first.once("handed-off", r));
    expect((await oldHandoff(shared)).result).toEqual({ ok: true });
    await handedOff;
    expect(first.handedOff).toBe(true);
  });

  it("refuses a handoff with the wrong token", async () => {
    const first = makeHub();
    await first.start();
    const answer = await oldHandoff(shared, "abd-wrong");
    expect(answer.error.code).toBe(ERROR_CODES.PERMISSION_DENIED);
    expect(first.holdsSharedPort).toBe(true);
  });

  describe("asking a program that isn't this bridge", () => {
    let server;
    let port;
    let received;

    beforeEach(async () => {
      received = [];
      server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await new Promise((r) => server.once("listening", r));
      port = server.address().port;
    });

    afterEach(async () => {
      for (const c of server.clients) c.terminate();
      await new Promise((r) => server.close(r));
    });

    const answerWith = (reply) =>
      server.on("connection", (ws) =>
        ws.on("message", (d) => {
          const msg = JSON.parse(d.toString());
          received.push(msg);
          ws.send(
            JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...reply(msg) }),
          );
        }),
      );

    it("never sends it the token", async () => {
      answerWith(() => ({
        result: { serverNonce: "n".repeat(32), proof: "made-up" },
      }));
      await expect(
        requestHandoff({ host: "127.0.0.1", port, token: TOKEN }),
      ).rejects.toMatchObject({
        code: ERROR_CODES.PERMISSION_DENIED,
        message: expect.stringMatching(/didn't prove it has/),
      });
      expect(received).toHaveLength(1);
      expect(JSON.stringify(received)).not.toContain(TOKEN);
      expect(received[0].params).toEqual({
        clientNonce: expect.any(String),
      });
    });

    it("explains when an older bridge refuses a request without the token", async () => {
      answerWith(() => ({
        error: {
          code: ERROR_CODES.PERMISSION_DENIED,
          message: "Pairing token does not match this bridge.",
        },
      }));
      await expect(
        requestHandoff({ host: "127.0.0.1", port, token: TOKEN }),
      ).rejects.toMatchObject({
        code: ERROR_CODES.PERMISSION_DENIED,
        message: expect.stringMatching(/older than 0\.2\.0/),
      });
    });
  });
});

describe("PageHub with other chats' bridges", () => {
  let dir;
  let shared;
  const hubs = [];
  const pages = [];
  const makeHub = (label) => {
    const id = newBridgeId();
    const registry = new BridgeRegistry({ dir, id, scanMs: 20 });
    const hub = new PageHub({
      token: TOKEN,
      port: shared,
      id,
      label,
      registry,
      sharedPortRetryMs: 20,
      helloTimeoutMs: 300,
    });
    hubs.push(hub);
    return hub;
  };
  const page = (port, opts) => {
    const p = connectFakePage(port, { token: TOKEN, ...opts });
    pages.push(p);
    return p;
  };
  /** The bridges the hub last listed to a page, by label. */
  const peersOf = (p) =>
    p.notifications
      .filter((n) => n.method === "bridge.peers")
      .at(-1)
      ?.params.bridges.slice()
      .sort((x, y) => x.label.localeCompare(y.label));

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "abundance-bridges-"));
    shared = await freePort();
  });

  afterEach(async () => {
    pages.splice(0).forEach((p) => p.ws.terminate());
    await Promise.all(hubs.splice(0).map((h) => h.stop()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("tells each tab about every chat's bridge", async () => {
    const a = makeHub("Chat A");
    const aOwn = await a.start();
    const b = makeHub("Chat B");
    const bOwn = await b.start();
    await waitFor(
      () => a.otherBridges().length === 1 && b.otherBridges().length === 1,
    );
    expect(b.sharedPortHolder()).toEqual({ kind: "peer", label: "Chat A" });
    expect(a.otherBridges().map((x) => x.label)).toEqual(["Chat B"]);

    const p = page(shared, { protocolVersion: 2 });
    await p.hello;
    await waitFor(() => peersOf(p)?.length === 2);
    expect(peersOf(p)).toEqual([
      {
        id: a.id,
        ports: [aOwn, shared],
        label: "Chat A",
        joinedAt: expect.any(Number),
      },
      {
        id: b.id,
        ports: [bOwn],
        label: "Chat B",
        joinedAt: expect.any(Number),
      },
    ]);
  });

  it("tells tabs when a chat joins, is renamed, or leaves", async () => {
    const a = makeHub("Chat A");
    await a.start();
    const p = page(shared);
    await p.hello;
    await waitFor(() => peersOf(p)?.length === 1);

    const b = makeHub("Chat B");
    await b.start();
    await waitFor(() => peersOf(p)?.length === 2);
    b.setLabel("Chat C");
    await waitFor(() => peersOf(p)?.[1]?.label === "Chat C");
    const entry = path.join(dir, `${b.id}.json`);
    expect(fs.existsSync(entry)).toBe(true);
    await b.stop();
    expect(fs.existsSync(entry)).toBe(false);
    await waitFor(() => peersOf(p)?.length === 1);
  });

  it("lists the shared port for whichever bridge opens it next", async () => {
    const a = makeHub("Chat A");
    await a.start();
    const b = makeHub("Chat B");
    const bOwn = await b.start();
    const p = page(bOwn);
    await p.hello;
    await a.stop();
    await waitFor(() => b.holdsSharedPort);
    await waitFor(
      () => JSON.stringify(peersOf(p)?.[0]?.ports) === `[${bOwn},${shared}]`,
    );
  });
});
