import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import WebSocket, { WebSocketServer } from "ws";
import {
  CLOSE_CODES,
  ERROR_CODES,
  MAX_CHATS,
  MUTUAL_AUTH_VERSION,
  PROTOCOL_VERSION,
  ToolError,
  isAllowedOrigin,
  isNonce,
  makeError,
  makeNotification,
  makeRequest,
  makeResult,
  parseMessage,
} from "../src/agent/protocol.js";
import { newNonce, signProof, tokensMatch } from "./token.js";

/** Protocol versions this bridge accepts from pages. */
const ACCEPTED_VERSIONS = [PROTOCOL_VERSION, MUTUAL_AUTH_VERSION];

const HEARTBEAT_MS = 20_000;

/** How often a bridge tries to open the shared port while another program holds it. */
const SHARED_PORT_RETRY_MS = 3_000;

/**
 * After handing the shared port to an older bridge, wait this long before
 * opening it again once it's free, so the older bridge can bind it.
 */
const YIELD_COOLDOWN_MS = 30_000;

/** Path an older bridge connects to when it takes over the shared port. */
const HANDOFF_PATH = "/handoff";

/** Close code for pages dropped because an older bridge took over the shared port. */
const HANDED_OFF = 4007;

/** A random ID for a bridge: 8 hex digits. */
export function newBridgeId() {
  return crypto.randomBytes(4).toString("hex");
}

/**
 * Accepts WebSocket connections from Abundance pages and relays tool calls to
 * them. Each authenticated connection is a "session" (one browser tab).
 *
 * Events:
 *   "session"        (session)            a page completed the handshake
 *   "session-closed" (session, code)      a page went away
 *   "session-update" (session)            a page reported new project info
 *   "rejected"       ({ reason, origin })  a connection was refused
 *   "ports"          (ports)              the ports this bridge listens on changed
 *   "handed-off"     ()                    an older bridge took over the shared port
 *
 * Every MCP client (each Claude chat) runs its own bridge, and every bridge
 * listens on a port of its own. Tabs look for the bridge on one shared port
 * (`port`, 4455 unless set otherwise), held by whichever bridge got it first:
 * the others keep trying to open it while it's free. With a registry, each
 * bridge lists itself in a folder all bridges read and tells its tabs about
 * the others ("bridge.peers"), so every tab connects to every chat.
 *
 * Bridges before this design hold the shared port alone and never share it.
 * claim() takes it from one of them; such a bridge can also take it back with
 * its take_over_bridge, and this bridge then keeps working on its own port.
 */
export class PageHub extends EventEmitter {
  /**
   * @param {object} options
   * @param {string} options.token - pairing token pages must present
   * @param {number} [options.port] - the shared port tabs look for; 0 for none
   * @param {string} [options.host] - always loopback in production
   * @param {string[]} [options.extraOrigins]
   * @param {number} [options.helloTimeoutMs]
   * @param {number} [options.callTimeoutMs] - default per-call timeout
   * @param {string} [options.bridgeVersion]
   * @param {string} [options.id] - this bridge's ID, told to tabs and other bridges
   * @param {string} [options.label] - how tabs name this chat
   * @param {import("./registry.js").BridgeRegistry} [options.registry]
   * @param {number} [options.sharedPortRetryMs]
   * @param {number} [options.yieldCooldownMs]
   */
  constructor({
    token,
    port = 0,
    host = "127.0.0.1",
    extraOrigins = [],
    helloTimeoutMs = 5_000,
    callTimeoutMs = 150_000,
    bridgeVersion = "0.0.0",
    id = newBridgeId(),
    label = `Chat ${id.slice(0, 4)}`,
    registry = null,
    sharedPortRetryMs = SHARED_PORT_RETRY_MS,
    yieldCooldownMs = YIELD_COOLDOWN_MS,
  }) {
    super();
    this.token = token;
    this.port = port;
    this.host = host;
    this.extraOrigins = extraOrigins;
    this.helloTimeoutMs = helloTimeoutMs;
    this.callTimeoutMs = callTimeoutMs;
    this.bridgeVersion = bridgeVersion;
    this.id = id;
    this.label = label;
    this.registry = registry;
    this.sharedPortRetryMs = sharedPortRetryMs;
    this.yieldCooldownMs = yieldCooldownMs;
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
    /** Listening servers by port: this bridge's own port, and the shared port while it holds it. */
    this.servers = new Map();
    /** The port only this bridge listens on, once started. */
    this.ownPort = null;
    /** Why this bridge couldn't open its own port; nothing reaches it then. */
    this.listenError = null;
    /** Why this bridge couldn't open the shared port (EADDRINUSE: another program holds it). */
    this.sharedPortError = null;
    /** True after an older bridge took the shared port from this one. */
    this.handedOff = false;
    this._yieldedAt = 0;
    this._binding = null;
    this._stopped = false;
    if (registry) {
      this._onRegistryChange = () => this._broadcastPeers();
      registry.on("change", this._onRegistryChange);
      // Without the folder, tabs just don't hear about other chats
      registry.on("error", (err) => {
        if (this.listenerCount("error")) this.emit("error", err);
      });
    }
  }

  /** True while any tab can connect to this bridge. */
  get listening() {
    return this.servers.size > 0;
  }

  /** True while this bridge holds the shared port. */
  get holdsSharedPort() {
    return !!this.port && this.servers.has(this.port);
  }

  /** The ports this bridge listens on, its own first. */
  get ports() {
    return [...this.servers.keys()].sort((a, b) =>
      a === this.ownPort ? -1 : b === this.ownPort ? 1 : a - b,
    );
  }

  /**
   * Start listening on a port of this bridge's own, then on the shared port if
   * it's free (and keep trying while it isn't). Resolves with the own port.
   */
  async start() {
    this._stopped = false;
    if (this.ownPort === null) {
      try {
        this.ownPort = await this._listen(0);
      } catch (err) {
        this.listenError = err;
        throw err;
      }
      this.listenError = null;
      this._heartbeat = setInterval(() => this._pingAll(), HEARTBEAT_MS);
      this._heartbeat.unref?.();
    }
    if (this.port) {
      await this._openSharedPort();
      clearInterval(this._sharedPortTimer);
      this._sharedPortTimer = setInterval(
        () => this._openSharedPort().catch(() => {}),
        this.sharedPortRetryMs,
      );
      this._sharedPortTimer.unref?.();
    }
    if (this.registry && !this.registry.entry) {
      this.registry.start({
        ports: this.ports,
        label: this.label,
        version: this.bridgeVersion,
      });
    }
    return this.ownPort;
  }

  async stop() {
    this._stopped = true;
    clearInterval(this._heartbeat);
    clearInterval(this._sharedPortTimer);
    this.registry?.off("change", this._onRegistryChange);
    this.registry?.stop();
    for (const session of this.sessions.values()) {
      this._failPending(session, "Bridge shutting down");
      session.ws.terminate();
    }
    this.sessions.clear();
    await Promise.all(
      [...this.servers.keys()].map((p) => this._closeServer(p)),
    );
  }

  /** Rename this chat; tabs see the new name with the next list of bridges. */
  setLabel(label) {
    this.label = label;
    this.registry?.update({ label });
  }

  /**
   * Who holds the shared port: this bridge ("self"), another current bridge
   * ("peer", with its label), another program such as an older bridge
   * ("other"), nobody yet ("free"), or there is no shared port ("none").
   * @returns {{ kind: string, label?: string }}
   */
  sharedPortHolder() {
    if (!this.port) return { kind: "none" };
    if (this.holdsSharedPort) return { kind: "self" };
    const peer = this.otherBridges().find((b) => b.ports.includes(this.port));
    if (peer) return { kind: "peer", label: peer.label };
    if (this.sharedPortError?.code === "EADDRINUSE") return { kind: "other" };
    return { kind: "free" };
  }

  /** The other current bridges on this computer (other chats), from the registry. */
  otherBridges() {
    return (this.registry?.bridges() || []).filter((b) => b.id !== this.id);
  }

  /**
   * Take the shared port from the program holding it, an older bridge that
   * doesn't share it. Resolves with the port.
   */
  async claim() {
    if (!this.port) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        "This bridge was started without a shared port (--port 0), so there is nothing to take over.",
      );
    }
    if (this.ownPort === null) await this.start();
    if (await this._openSharedPort({ force: true })) return this.port;
    if (this.sharedPortError?.code !== "EADDRINUSE") throw this.sharedPortError;
    await requestHandoff({
      host: this.host,
      port: this.port,
      token: this.token,
    });
    // The other bridge closes its server after answering; retry until it has.
    for (let attempt = 0; ; attempt++) {
      if (await this._openSharedPort({ force: true })) return this.port;
      if (this.sharedPortError?.code !== "EADDRINUSE" || attempt >= 20) {
        throw this.sharedPortError;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /**
   * Listen on the shared port if it's free. Resolves true once this bridge
   * holds it. Right after handing it to an older bridge, waits unless forced.
   */
  async _openSharedPort({ force = false } = {}) {
    if (!this.port || this._stopped) return false;
    if (this.holdsSharedPort) return true;
    if (!force && Date.now() - this._yieldedAt < this.yieldCooldownMs) {
      return false;
    }
    if (this._binding) return this._binding;
    this._binding = this._listen(this.port).then(
      () => {
        this.sharedPortError = null;
        this.handedOff = false;
        this._yieldedAt = 0;
        this._portsChanged();
        return true;
      },
      (err) => {
        this.sharedPortError = err;
        return false;
      },
    );
    try {
      return await this._binding;
    } finally {
      this._binding = null;
    }
  }

  /** Listen on a port (0 for any free one). Resolves with the bound port. */
  _listen(port) {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({
        host: this.host,
        port,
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
      wss.once("error", reject);
      wss.once("listening", () => {
        wss.off("error", reject);
        wss.on("error", (err) => this.emit("error", err));
        const bound = wss.address().port;
        if (this._stopped) {
          wss.close();
          reject(new Error("The bridge stopped."));
          return;
        }
        this.servers.set(bound, wss);
        wss.on("connection", (ws, req) => this._onConnection(ws, req, bound));
        resolve(bound);
      });
    });
  }

  _portsChanged() {
    this.registry?.update({ ports: this.ports });
    this.emit("ports", this.ports);
  }

  /**
   * Give the shared port to an older bridge that asked for it. Tabs that came
   * in through it reconnect to this bridge on its own port, or to the older one.
   */
  async _handOff() {
    const port = this.port;
    for (const session of [...this.sessions.values()]) {
      if (session.port !== port) continue;
      this.sessions.delete(session.id);
      this._failPending(
        session,
        "An older Abundance bridge in another chat took over the shared port.",
      );
      session.ws.close(HANDED_OFF, "Another bridge took over");
    }
    this.handedOff = true;
    this._yieldedAt = Date.now();
    await this._closeServer(port);
    this._portsChanged();
    this.emit("handed-off");
  }

  async _closeServer(port) {
    const wss = this.servers.get(port);
    this.servers.delete(port);
    if (!wss) return;
    for (const client of wss.clients) client.terminate();
    await new Promise((resolve) => wss.close(() => resolve()));
  }

  /**
   * True when enough chats joined after this one to fill a tab, so tabs
   * aren't told about this one any more.
   */
  get crowdedOut() {
    const bridges = this.registry?.bridges() || [];
    const index = bridges.findIndex((b) => b.id === this.id);
    return index >= 0 && index < bridges.length - MAX_CHATS;
  }

  /** Join again as the newest chat, taking the oldest one's place in tabs. */
  rejoin() {
    this.registry?.rejoin();
  }

  /** Tell tabs about the chats that joined last, so they connect to all of them. */
  _peersNotification() {
    const bridges = (this.registry?.bridges() || [])
      .slice(-MAX_CHATS)
      .map(({ id, ports, label, joinedAt }) => ({
        id,
        ports,
        label,
        joinedAt,
      }));
    return makeNotification("bridge.peers", { bridges });
  }

  _broadcastPeers() {
    if (!this.registry) return;
    const msg = this._peersNotification();
    for (const session of this.sessions.values()) this._send(session.ws, msg);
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

  _onConnection(ws, req, port) {
    if (req.url === HANDOFF_PATH) {
      this._onHandoffConnection(ws, port);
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
          session = this._handleAuth(ws, msg, challenge, origin, port);
          if (session) clearTimeout(helloTimer);
          return;
        }
        if (msg.method !== "bridge.hello" || msg.id === undefined) {
          ws.close(CLOSE_CODES.HELLO_TIMEOUT, "Expected bridge.hello");
          return;
        }
        const answer = this._handleHello(ws, msg, origin, port);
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
   * An older bridge asking for the shared port. Version 2 requests prove the
   * token with a nonce exchange; version 1 requests (bridges before 0.2.0)
   * send it. This bridge's own port is never handed over.
   */
  _onHandoffConnection(ws, port) {
    const timer = setTimeout(() => ws.terminate(), this.helloTimeoutMs);
    timer.unref?.();
    if (port !== this.port) {
      ws.once("message", (data) => {
        clearTimeout(timer);
        const msg = parseMessage(data.toString());
        this._send(
          ws,
          makeError(
            msg?.id ?? null,
            ERROR_CODES.CONFLICT,
            "This port belongs to one bridge and isn't handed over.",
          ),
        );
        ws.close(CLOSE_CODES.HELLO_TIMEOUT, "Not the shared port");
      });
      ws.on("error", () => {});
      return;
    }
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
  _handleHello(ws, msg, origin, port) {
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
          // Which chat this is, so a tab already connected to it can stop here
          bridgeId: this.id,
          label: this.label,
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
    return this._openSession(
      ws,
      msg.id,
      params,
      origin,
      PROTOCOL_VERSION,
      port,
    );
  }

  /**
   * A version 2 page's proof that it knows the token. It also carries the
   * page's details (clientId, resume, project, url, focused), which it only
   * sends once this bridge has proved itself.
   */
  _handleAuth(ws, msg, { params, clientNonce, serverNonce }, origin, port) {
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
      port,
    );
  }

  /** Register an authenticated page and answer its handshake. */
  _openSession(ws, replyId, params, origin, protocolVersion, port) {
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
      /** The port the tab came in through. */
      port,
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
        bridgeId: this.id,
        label: this.label,
        ...(resume ? { resume } : {}),
      }),
    );
    if (this.registry) this._send(ws, this._peersNotification());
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
