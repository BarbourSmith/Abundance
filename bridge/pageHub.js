import { EventEmitter } from "node:events";
import WebSocket, { WebSocketServer } from "ws";
import {
  CLOSE_CODES,
  ERROR_CODES,
  MUTUAL_AUTH_VERSION,
  PROTOCOL_VERSION,
  ToolError,
  isAllowedOrigin,
  isNonce,
  makeError,
  makeRequest,
  makeResult,
  parseMessage,
} from "../src/agent/protocol.js";
import { newNonce, signProof, tokensMatch } from "./token.js";

/** Protocol versions this bridge accepts from pages. */
const ACCEPTED_VERSIONS = [PROTOCOL_VERSION, MUTUAL_AUTH_VERSION];

const HEARTBEAT_MS = 20_000;

/** Path another bridge connects to when it takes over the port. */
const HANDOFF_PATH = "/handoff";

/** Close code for pages dropped because another bridge took over the port. */
const HANDED_OFF = 4007;

/**
 * Accepts WebSocket connections from Abundance pages and relays tool calls to
 * them. Each authenticated connection is a "session" (one browser tab).
 *
 * Events:
 *   "session"        (session)            a page completed the handshake
 *   "session-closed" (session, code)      a page went away
 *   "session-update" (session)            a page reported new project info
 *   "rejected"       ({ reason, origin })  a connection was refused
 *   "handed-off"     ()                    another bridge took over the port
 *
 * Every MCP client (each Claude chat) runs its own bridge, and only one can
 * hold the port. claim() takes the port from whichever bridge holds it; pages
 * reconnect to the new holder on their own.
 */
export class PageHub extends EventEmitter {
  /**
   * @param {object} options
   * @param {string} options.token - pairing token pages must present
   * @param {number} [options.port]
   * @param {string} [options.host] - always loopback in production
   * @param {string[]} [options.extraOrigins]
   * @param {number} [options.helloTimeoutMs]
   * @param {number} [options.callTimeoutMs] - default per-call timeout
   * @param {string} [options.bridgeVersion]
   */
  constructor({
    token,
    port = 0,
    host = "127.0.0.1",
    extraOrigins = [],
    helloTimeoutMs = 5_000,
    callTimeoutMs = 150_000,
    bridgeVersion = "0.0.0",
  }) {
    super();
    this.token = token;
    this.port = port;
    this.host = host;
    this.extraOrigins = extraOrigins;
    this.helloTimeoutMs = helloTimeoutMs;
    this.callTimeoutMs = callTimeoutMs;
    this.bridgeVersion = bridgeVersion;
    /** @type {Map<string, Session>} */
    this.sessions = new Map();
    this._nextCallId = 1;
    this._nextSessionNumber = 1;
    /**
     * By page client ID: { id, resume }, so a reloaded tab keeps its session
     * ID. A version 2 tab must show the resume secret it was given to take
     * that ID back.
     */
    this._clients = new Map();
    /** The tab the last call without a session ID went to. */
    this._lastTargetId = null;
    this.wss = null;
    this.listenError = null;
    /** True after another bridge took the port from this one. */
    this.handedOff = false;
  }

  /** Start listening. Resolves with the bound port. */
  start() {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({
        host: this.host,
        port: this.port,
        maxPayload: 256 * 1024 * 1024,
        verifyClient: (info, done) => {
          const origin = info.origin || info.req.headers.origin;
          // Browsers always send an Origin, so a handoff request without one
          // comes from a local process. It still needs the pairing token.
          if (info.req.url === HANDOFF_PATH && !origin) {
            done(true);
            return;
          }
          if (!isAllowedOrigin(origin, this.extraOrigins)) {
            this.emit("rejected", { reason: "origin", origin });
            done(false, 403, "Origin not allowed");
            return;
          }
          done(true);
        },
      });
      const onError = (err) => {
        this.listenError = err;
        reject(err);
      };
      wss.once("error", onError);
      wss.once("listening", () => {
        wss.off("error", onError);
        wss.on("error", (err) => this.emit("error", err));
        this.wss = wss;
        this.port = wss.address().port;
        this.listenError = null;
        this.handedOff = false;
        this._heartbeat = setInterval(() => this._pingAll(), HEARTBEAT_MS);
        this._heartbeat.unref?.();
        resolve(this.port);
      });
      wss.on("connection", (ws, req) => this._onConnection(ws, req));
    });
  }

  async stop() {
    clearInterval(this._heartbeat);
    for (const session of this.sessions.values()) {
      this._failPending(session, "Bridge shutting down");
      session.ws.terminate();
    }
    this.sessions.clear();
    await this._closeServer();
  }

  /**
   * Listen on the port, taking it from another bridge if one holds it.
   * Resolves with the bound port.
   */
  async claim() {
    if (this.wss) return this.port;
    try {
      return await this.start();
    } catch (err) {
      if (err.code !== "EADDRINUSE") throw err;
    }
    await requestHandoff({
      host: this.host,
      port: this.port,
      token: this.token,
    });
    // The other bridge closes its server after answering; retry until it has.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.start();
      } catch (err) {
        if (err.code !== "EADDRINUSE" || attempt >= 20) throw err;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }

  /** Give the port to another bridge. Pages reconnect to it on their own. */
  async _handOff() {
    clearInterval(this._heartbeat);
    for (const session of this.sessions.values()) {
      this._failPending(
        session,
        "Another Claude chat took over the Abundance bridge.",
      );
      session.ws.close(HANDED_OFF, "Another bridge took over");
    }
    this.sessions.clear();
    this.handedOff = true;
    await this._closeServer();
    this.emit("handed-off");
  }

  async _closeServer() {
    const wss = this.wss;
    this.wss = null;
    if (!wss) return;
    for (const client of wss.clients) client.terminate();
    await new Promise((resolve) => wss.close(() => resolve()));
  }

  // ------------------------------------------------------------------ sessions

  listSessions() {
    const active = this.activeSession();
    return [...this.sessions.values()].map((s) => ({
      session_id: s.id,
      active: s === active,
      project: s.info.project || null,
      url: s.info.url || null,
      focused: !!s.info.focused,
      app_version: s.info.appVersion || null,
      connected_at: new Date(s.connectedAt).toISOString(),
    }));
  }

  /**
   * The session tool calls go to when none is named: the one pinned with
   * selectSession, else the most recently focused tab, else the newest.
   */
  activeSession() {
    if (this.pinnedSessionId && this.sessions.has(this.pinnedSessionId)) {
      return this.sessions.get(this.pinnedSessionId);
    }
    let best = null;
    for (const s of this.sessions.values()) {
      if (!best) {
        best = s;
        continue;
      }
      const sScore = s.lastFocusAt || 0;
      const bScore = best.lastFocusAt || 0;
      if (
        sScore > bScore ||
        (sScore === bScore && s.connectedAt > best.connectedAt)
      ) {
        best = s;
      }
    }
    return best;
  }

  selectSession(sessionId) {
    if (!this.sessions.has(sessionId)) {
      throw new ToolError(
        ERROR_CODES.NOT_FOUND,
        `No connected session "${sessionId}". Call list_sessions to see what is connected.`,
      );
    }
    this.pinnedSessionId = sessionId;
    this._lastTargetId = sessionId;
    return this.sessions.get(sessionId);
  }

  /**
   * Call a tool in a page.
   * @param {string|undefined} sessionId
   * @param {string} name
   * @param {object} args
   * @param {{ timeoutMs?: number, onProgress?: Function }} [options]
   */
  call(sessionId, name, args, { timeoutMs, onProgress } = {}) {
    const session = sessionId
      ? this.sessions.get(sessionId)
      : this.activeSession();
    // Calls without a session ID never move to another tab on their own, since
    // any connected tab can say it has focus: the agent has to choose.
    const last = this._lastTargetId && this.sessions.get(this._lastTargetId);
    if (!sessionId && session && last && last.id !== session.id) {
      return Promise.reject(
        new ToolError(
          ERROR_CODES.CONFLICT,
          `Another Abundance tab, ${describeSession(session)}, says it has focus now. The last call went to ${describeSession(last)}. Call use_session with the tab the user wants (list_sessions shows them), or pass session_id.`,
        ),
      );
    }
    if (!sessionId && session) this._lastTargetId = session.id;
    if (!session) {
      return Promise.reject(
        new ToolError(
          ERROR_CODES.NO_PROJECT,
          sessionId
            ? `No connected session "${sessionId}".`
            : "No Abundance page is connected to the bridge. Call bridge_status for pairing instructions to give the user.",
        ),
      );
    }
    const id = this._nextCallId++;
    const timeout = timeoutMs ?? this.callTimeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(
          new ToolError(
            ERROR_CODES.TIMEOUT,
            `The page did not answer ${name} within ${Math.round(timeout / 1000)}s.`,
          ),
        );
      }, timeout);
      timer.unref?.();
      session.pending.set(id, { resolve, reject, timer, onProgress, name });
      this._send(
        session.ws,
        makeRequest(id, "tool.call", { name, arguments: args ?? {} }),
      );
    });
  }

  // ------------------------------------------------------------------ internals

  _onConnection(ws, req) {
    if (req.url === HANDOFF_PATH) {
      this._onHandoffConnection(ws);
      return;
    }
    const origin = req.headers.origin;
    ws.isAlive = true;
    ws.on("pong", () => {
      ws.isAlive = true;
    });

    let session = null;
    /** Set between a version 2 hello and the page's proof. */
    let pendingAuth = null;
    const helloTimer = setTimeout(() => {
      if (!session) {
        this.emit("rejected", { reason: "hello-timeout", origin });
        ws.close(CLOSE_CODES.HELLO_TIMEOUT, "No hello received");
      }
    }, this.helloTimeoutMs);
    helloTimer.unref?.();

    ws.on("message", (data) => {
      const msg = parseMessage(data.toString());
      if (!msg) return;

      if (!session) {
        if (pendingAuth) {
          if (msg.method !== "bridge.auth" || msg.id === undefined) {
            ws.close(CLOSE_CODES.HELLO_TIMEOUT, "Expected bridge.auth");
            return;
          }
          const challenge = pendingAuth;
          pendingAuth = null;
          session = this._handleAuth(ws, msg, challenge, origin);
          if (session) clearTimeout(helloTimer);
          return;
        }
        if (msg.method !== "bridge.hello" || msg.id === undefined) {
          ws.close(CLOSE_CODES.HELLO_TIMEOUT, "Expected bridge.hello");
          return;
        }
        const answer = this._handleHello(ws, msg, origin);
        // The hello timer keeps running until a version 2 page proves itself
        if (answer?.challenge) pendingAuth = answer.challenge;
        else {
          clearTimeout(helloTimer);
          session = answer;
        }
        return;
      }
      this._onSessionMessage(session, msg);
    });

    ws.on("close", (code) => {
      clearTimeout(helloTimer);
      if (session && this.sessions.get(session.id) === session) {
        this.sessions.delete(session.id);
        this._failPending(session, "The Abundance page disconnected.");
        this.emit("session-closed", session, code);
      }
    });
    ws.on("error", () => {});
  }

  /**
   * Another bridge asking for the port. Version 2 requests prove the token
   * with a nonce exchange; version 1 requests (bridges before 0.2.0) send it.
   */
  _onHandoffConnection(ws) {
    const timer = setTimeout(() => ws.terminate(), this.helloTimeoutMs);
    timer.unref?.();
    let challenge = null;
    const refuse = (id) => {
      clearTimeout(timer);
      this._send(
        ws,
        makeError(
          id,
          ERROR_CODES.PERMISSION_DENIED,
          "Pairing token does not match this bridge.",
        ),
      );
      ws.close(CLOSE_CODES.BAD_TOKEN, "Bad pairing token");
      this.emit("rejected", { reason: "handoff-token", origin: null });
    };
    const accept = (id) => {
      clearTimeout(timer);
      this._send(ws, makeResult(id, { ok: true }));
      ws.close();
      this._handOff().catch((err) => this.emit("error", err));
    };
    ws.on("message", (data) => {
      const msg = parseMessage(data.toString());
      if (challenge) {
        if (msg?.method !== "bridge.handoff.auth" || msg.id === undefined) {
          clearTimeout(timer);
          ws.close(CLOSE_CODES.HELLO_TIMEOUT, "Expected bridge.handoff.auth");
          return;
        }
        const expected = signProof(
          this.token,
          "requester",
          challenge.clientNonce,
          challenge.serverNonce,
        );
        challenge = null;
        if (tokensMatch(expected, msg.params?.proof)) accept(msg.id);
        else refuse(msg.id);
        return;
      }
      if (msg?.method !== "bridge.handoff" || msg.id === undefined) {
        clearTimeout(timer);
        ws.close(CLOSE_CODES.HELLO_TIMEOUT, "Expected bridge.handoff");
        return;
      }
      const clientNonce = msg.params?.clientNonce;
      if (clientNonce === undefined) {
        // Version 1: the token itself
        if (tokensMatch(this.token, msg.params?.token)) accept(msg.id);
        else refuse(msg.id);
        return;
      }
      if (!isNonce(clientNonce)) {
        refuse(msg.id);
        return;
      }
      const serverNonce = newNonce();
      challenge = { clientNonce, serverNonce };
      this._send(
        ws,
        makeResult(msg.id, {
          serverNonce,
          proof: signProof(this.token, "holder", clientNonce, serverNonce),
        }),
      );
    });
    ws.on("error", () => {});
  }

  /**
   * First message from a page. Version 1 carries the token and opens the
   * session. Version 2 carries a nonce: answer with this bridge's proof and
   * return { challenge } to wait for the page's proof in bridge.auth.
   */
  _handleHello(ws, msg, origin) {
    const params = msg.params || {};
    if (!ACCEPTED_VERSIONS.includes(params.protocolVersion)) {
      const newest = Math.max(...ACCEPTED_VERSIONS);
      const message = `Protocol mismatch: page speaks v${params.protocolVersion}, bridge speaks v${ACCEPTED_VERSIONS.join(" and v")}. Update ${
        (params.protocolVersion ?? 0) < newest
          ? "the page (reload it)"
          : "the bridge (restart your AI app; installs using @maslowcnc/abundance-bridge@latest update on restart)"
      }.`;
      this._send(ws, makeError(msg.id, ERROR_CODES.INVALID_REQUEST, message));
      ws.close(CLOSE_CODES.VERSION_MISMATCH, "Protocol version mismatch");
      this.emit("rejected", { reason: "version", origin });
      return null;
    }
    if (params.protocolVersion === MUTUAL_AUTH_VERSION) {
      if (!isNonce(params.clientNonce)) {
        this._send(
          ws,
          makeError(
            msg.id,
            ERROR_CODES.INVALID_REQUEST,
            "bridge.hello needs a clientNonce of 22 to 128 base64url characters.",
          ),
        );
        ws.close(CLOSE_CODES.HELLO_TIMEOUT, "Bad bridge.hello");
        this.emit("rejected", { reason: "hello", origin });
        return null;
      }
      const serverNonce = newNonce();
      this._send(
        ws,
        makeResult(msg.id, {
          protocolVersion: MUTUAL_AUTH_VERSION,
          bridgeVersion: this.bridgeVersion,
          serverNonce,
          proof: signProof(
            this.token,
            "bridge",
            params.clientNonce,
            serverNonce,
          ),
        }),
      );
      return {
        challenge: { params, clientNonce: params.clientNonce, serverNonce },
      };
    }
    if (!tokensMatch(this.token, params.token)) {
      this._send(
        ws,
        makeError(
          msg.id,
          ERROR_CODES.PERMISSION_DENIED,
          "Pairing token does not match this bridge.",
        ),
      );
      ws.close(CLOSE_CODES.BAD_TOKEN, "Bad pairing token");
      this.emit("rejected", { reason: "token", origin });
      return null;
    }
    return this._openSession(ws, msg.id, params, origin, PROTOCOL_VERSION);
  }

  /**
   * A version 2 page's proof that it knows the token. It also carries the
   * page's details (clientId, resume, project, url, focused), which it only
   * sends once this bridge has proved itself.
   */
  _handleAuth(ws, msg, { params, clientNonce, serverNonce }, origin) {
    const expected = signProof(this.token, "page", clientNonce, serverNonce);
    if (!tokensMatch(expected, msg.params?.proof)) {
      this._send(
        ws,
        makeError(
          msg.id,
          ERROR_CODES.PERMISSION_DENIED,
          "Pairing token does not match this bridge.",
        ),
      );
      ws.close(CLOSE_CODES.BAD_TOKEN, "Bad pairing token");
      this.emit("rejected", { reason: "token", origin });
      return null;
    }
    const { proof: _proof, ...details } = msg.params || {};
    return this._openSession(
      ws,
      msg.id,
      { ...params, ...details },
      origin,
      MUTUAL_AUTH_VERSION,
    );
  }

  /** Register an authenticated page and answer its handshake. */
  _openSession(ws, replyId, params, origin, protocolVersion) {
    // A tab that reconnects keeps its session ID and replaces its stale
    // socket. In version 2 it must show the resume secret this bridge gave
    // it; a connection that only repeats the client ID gets a new session.
    const clientId =
      typeof params.clientId === "string" ? params.clientId : null;
    const v2 = protocolVersion === MUTUAL_AUTH_VERSION;
    const known = clientId ? this._clients.get(clientId) : null;
    const resumes =
      !!clientId && (!v2 || !known || tokensMatch(known.resume, params.resume));
    let id = null;
    if (resumes) {
      id = known?.id || null;
      for (const existing of this.sessions.values()) {
        if (existing.clientId === clientId) {
          id ??= existing.id;
          this.sessions.delete(existing.id);
          this._failPending(existing, "The page reconnected.");
          existing.ws.close(
            CLOSE_CODES.REPLACED,
            "Replaced by a newer connection",
          );
        }
      }
    }
    if (!id) id = `tab-${this._nextSessionNumber++}`;
    const resume = v2 ? newNonce() : undefined;
    if (resumes) this._clients.set(clientId, { id, resume });

    const session = {
      id,
      clientId,
      ws,
      origin,
      connectedAt: Date.now(),
      lastFocusAt: params.focused ? Date.now() : 0,
      info: pickInfo(params),
      pending: new Map(),
    };
    this.sessions.set(id, session);
    this._send(
      ws,
      makeResult(replyId, {
        sessionId: id,
        protocolVersion,
        bridgeVersion: this.bridgeVersion,
        ...(resume ? { resume } : {}),
      }),
    );
    this.emit("session", session);
    return session;
  }

  _onSessionMessage(session, msg) {
    // Response to a tool.call we sent.
    if (msg.id !== undefined && msg.method === undefined) {
      const pending = session.pending.get(msg.id);
      if (!pending) return;
      session.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(
          new ToolError(
            msg.error.code ?? ERROR_CODES.INTERNAL_ERROR,
            msg.error.message,
            msg.error.data,
          ),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (msg.method === "session.update") {
      const params = msg.params || {};
      session.info = { ...session.info, ...pickInfo(params) };
      if (params.focused) session.lastFocusAt = Date.now();
      this.emit("session-update", session);
      return;
    }

    if (msg.method === "tool.progress") {
      const params = msg.params || {};
      const pending = session.pending.get(params.callId);
      if (!pending) return;
      // Progress means the page is alive: restart the timeout clock.
      pending.timer.refresh?.();
      pending.onProgress?.(params);
      return;
    }

    if (msg.id !== undefined) {
      this._send(
        session.ws,
        makeError(
          msg.id,
          ERROR_CODES.METHOD_NOT_FOUND,
          `Unknown method ${msg.method}`,
        ),
      );
    }
  }

  _failPending(session, message) {
    for (const [id, pending] of session.pending) {
      clearTimeout(pending.timer);
      pending.reject(new ToolError(ERROR_CODES.NO_PROJECT, message));
      session.pending.delete(id);
    }
  }

  _pingAll() {
    for (const session of this.sessions.values()) {
      const ws = session.ws;
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        // socket already closing
      }
    }
  }

  _send(ws, msg) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }
}

function describeSession(session) {
  const p = session.info.project;
  return p?.owner ? `${session.id} (${p.owner}/${p.repo})` : session.id;
}

function pickInfo(params) {
  const info = {};
  for (const key of ["project", "url", "focused", "appVersion"]) {
    if (params[key] !== undefined) info[key] = params[key];
  }
  return info;
}

/**
 * Ask the bridge listening on host:port to give up the port. The pairing
 * token is never sent: both bridges prove they know it, so a program that
 * isn't an Abundance bridge with this token learns nothing from the request.
 * @param {{ host: string, port: number, token: string, timeoutMs?: number }} options
 */
export function requestHandoff({ host, port, token, timeoutMs = 5_000 }) {
  const refused = (detail) =>
    new ToolError(
      ERROR_CODES.CONFLICT,
      `The program on port ${port} did not hand over the bridge (${detail}). It may be an older Abundance bridge: close the other Claude chat, or restart its abundance MCP server, then try again.`,
    );
  const denied = (detail) =>
    new ToolError(
      ERROR_CODES.PERMISSION_DENIED,
      `The program on port ${port} did not hand over the bridge: ${detail} If it's an Abundance bridge older than 0.2.0, close that Claude chat or restart its abundance MCP server, then try again.`,
    );
  const clientNonce = newNonce();
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}:${port}${HANDOFF_PATH}`);
    const finish = (err) => {
      clearTimeout(timer);
      ws.removeAllListeners();
      ws.on("error", () => {});
      ws.terminate();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => finish(refused("no answer")), timeoutMs);
    timer.unref?.();
    ws.on("open", () => {
      ws.send(
        JSON.stringify(makeRequest(1, "bridge.handoff", { clientNonce })),
      );
    });
    ws.on("message", (data) => {
      const msg = parseMessage(data.toString());
      if (msg?.id === 1) {
        if (msg.error) {
          finish(denied(msg.error.message));
          return;
        }
        const serverNonce = msg.result?.serverNonce;
        const expected = isNonce(serverNonce)
          ? signProof(token, "holder", clientNonce, serverNonce)
          : null;
        if (!expected || !tokensMatch(expected, msg.result?.proof)) {
          finish(
            denied(
              "it didn't prove it has this bridge's pairing token, so it may not be an Abundance bridge, or its token differs.",
            ),
          );
          return;
        }
        ws.send(
          JSON.stringify(
            makeRequest(2, "bridge.handoff.auth", {
              proof: signProof(token, "requester", clientNonce, serverNonce),
            }),
          ),
        );
        return;
      }
      if (msg?.id === 2) {
        if (msg.error) finish(denied(msg.error.message));
        else finish();
      }
    });
    ws.on("unexpected-response", (_req, res) =>
      finish(refused(`HTTP ${res.statusCode}`)),
    );
    ws.on("error", (err) => finish(refused(err.message)));
    ws.on("close", () => finish(refused("connection closed")));
  });
}
