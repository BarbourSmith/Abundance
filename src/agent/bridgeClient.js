/**
 * Browser side of the local agent bridge.
 *
 * When the user turns it on, the page opens a WebSocket to the bridge on
 * 127.0.0.1 and runs the version 2 handshake (see MUTUAL_AUTH_VERSION in
 * ./protocol.js). The bridge must prove it has the pairing token before the
 * page sends anything about itself or answers a single tool call, and the
 * token itself is never sent. Then the page answers tool calls by running
 * them against the live project (./runtime.js, loaded lazily).
 *
 * Every chat runs its own bridge. The page comes in through the port in its
 * settings; each bridge then lists the others ("bridge.peers") and the page
 * connects to every one, so several chats can work in this tab at once. Their
 * edits run one at a time, and questions to the user wait in line, each
 * naming the chat that asked.
 *
 * The token is kept as a non-extractable key (./pairingKey.js), not as text,
 * and Disconnect forgets it.
 *
 * Nothing here touches the network unless the user enabled the bridge, so
 * ordinary visitors never probe localhost or see a local-network prompt.
 *
 * UI components subscribe with `subscribe` / `getState` (useSyncExternalStore).
 */
import {
  CLOSE_CODES,
  DEFAULT_BRIDGE_PORT,
  ERROR_CODES,
  MAX_CHATS,
  MUTUAL_AUTH_VERSION,
  isNonce,
  makeError,
  makeNotification,
  makeRequest,
  makeResult,
  parseMessage,
} from "./protocol.js";
import { TOOLS_BY_NAME } from "./tools.js";
import {
  createKeyStore,
  importPairingKey,
  newNonce,
  sameProof,
  signProof,
} from "./pairingKey.js";

export const SETTINGS_STORAGE_KEY = "abundance-agent-bridge";
const CLIENT_ID_KEY = "abundance-agent-bridge-client";
/**
 * The secrets bridges gave this tab to take its sessions back, by bridge
 * (per tab).
 */
export const RESUMES_KEY = "abundance-agent-bridge-resumes";
/** Where pages before multi-chat support kept their one secret. */
const OLD_RESUME_KEY = "abundance-agent-bridge-resume";
const MAX_BACKOFF_MS = 30_000;
const PROJECT_POLL_MS = 2_000;
/**
 * How long a question to the user waits for an answer once it's showing
 * before counting as a no.
 */
const CONFIRM_TIMEOUT_MS = 4 * 60_000;
/**
 * While a call waits behind another edit or for the user, the page says so
 * this often. That also keeps the bridge from giving up on the call: it
 * allows most calls 150 s without word from the page.
 */
const WAITING_PROGRESS_MS = 20_000;
const BRIDGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Settings persisted in localStorage: whether the bridge is on and its port.
 * `legacyToken` is a token saved there by an older version of the page, to
 * be moved into the key store and removed.
 */
export function loadSettings(storage = safeLocalStorage()) {
  const defaults = {
    enabled: false,
    port: DEFAULT_BRIDGE_PORT,
    paired: false,
    legacyToken: "",
  };
  try {
    const raw = storage?.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      enabled: !!parsed.enabled,
      port: Number(parsed.port) || DEFAULT_BRIDGE_PORT,
      paired: false,
      legacyToken: typeof parsed.token === "string" ? parsed.token.trim() : "",
    };
  } catch {
    return defaults;
  }
}

function saveSettings({ enabled, port }, storage = safeLocalStorage()) {
  try {
    storage?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ enabled, port }));
  } catch {
    // storage full or blocked: settings just won't persist
  }
}

function safeLocalStorage() {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Safari refuses connections from an https page to a local ws:// server, so
 * say that instead of suggesting the bridge isn't running.
 */
function unreachableMessage(port) {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent || "";
  const isSafari =
    /safari/i.test(ua) && !/chrome|chromium|crios|android|edg/i.test(ua);
  const isHttps =
    typeof location !== "undefined" && location.protocol === "https:";
  if (isSafari && isHttps) {
    return "Safari blocks secure sites from reaching programs on this computer. Use Chrome or Firefox for the AI agent.";
  }
  return `Can't reach the bridge on port ${port}. Is it running?`;
}

/** The other end answered without the version 2 handshake. */
function oldBridgeMessage(port) {
  return `The program on port ${port} doesn't use the current bridge handshake. If it's the Abundance bridge, restart your AI app so it updates the bridge to version 0.2.0 or newer, then press Retry.`;
}

/** The other end couldn't prove it has the pairing token. */
function badProofMessage(port) {
  return `The program on port ${port} couldn't prove it has your pairing token. Ask your AI agent for the token again (bridge_status shows it), paste it, then press Retry.`;
}

const REPLACED_MESSAGE = "Another connection from this tab replaced this one.";

function sessionValue(key, value) {
  try {
    if (value === undefined) return sessionStorage.getItem(key);
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // no sessionStorage: the tab just gets a new session after a reload
  }
  return null;
}

function clientId() {
  try {
    let id = sessionStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      id = `c-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
      sessionStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

function loadResumes() {
  try {
    const parsed = JSON.parse(sessionValue(RESUMES_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function resumeFor(bridgeId) {
  const value = loadResumes()[bridgeId];
  return typeof value === "string" ? value : undefined;
}

function saveResume(bridgeId, resume) {
  const all = loadResumes();
  all[bridgeId] = resume;
  sessionValue(RESUMES_KEY, JSON.stringify(all));
}

function forgetResumes() {
  sessionValue(RESUMES_KEY, null);
  sessionValue(OLD_RESUME_KEY, null);
}

function cleanLabel(label, fallback) {
  return typeof label === "string" && label.trim()
    ? label.trim().slice(0, 120)
    : fallback;
}

/** A bridge's list of the bridges running on this computer, checked. */
function readPeers(params) {
  const list = Array.isArray(params?.bridges) ? params.bridges : [];
  const peers = [];
  for (const bridge of list.slice(0, MAX_CHATS)) {
    if (typeof bridge?.id !== "string" || !BRIDGE_ID.test(bridge.id)) continue;
    const ports = (Array.isArray(bridge.ports) ? bridge.ports : [])
      .filter((p) => Number.isInteger(p) && p > 0 && p < 65536)
      .slice(0, 4);
    if (!ports.length) continue;
    peers.push({
      id: bridge.id,
      ports,
      label: cleanLabel(bridge.label, `Chat ${bridge.id.slice(0, 4)}`),
      // Bridges before 0.4.2 don't say when a chat joined
      joinedAt: Number.isFinite(bridge.joinedAt) ? bridge.joinedAt : 0,
    });
  }
  return peers;
}

/** What a call waiting behind another edit tells its chat. */
function waitingMessage(current, chat) {
  if (!current) return "Waiting for earlier edits to finish.";
  if (current.chat?.id === chat?.id) {
    return `Waiting for this chat's earlier edit (${current.tool}) to finish.`;
  }
  return `Waiting for an edit from another chat (${current.chat?.label || "unnamed"}, ${current.tool}) to finish. Re-read what you're about to change once this call starts: that chat may have changed it.`;
}

export class AgentBridgeClient {
  /**
   * @param {object} [deps] - injectable for tests
   * @param {typeof WebSocket} [deps.WebSocketImpl]
   * @param {() => Promise<{ runTool: Function }>} [deps.loadRuntime]
   * @param {() => object|null} [deps.getProject]
   * @param {string} [deps.appVersion]
   * @param {ReturnType<typeof createKeyStore>} [deps.keyStore]
   */
  constructor({
    WebSocketImpl = typeof WebSocket === "undefined" ? null : WebSocket,
    loadRuntime = () => import("./runtime.js"),
    getProject = () => null,
    appVersion = "unknown",
    keyStore = createKeyStore(),
  } = {}) {
    this.WebSocketImpl = WebSocketImpl;
    this.loadRuntime = loadRuntime;
    this.getProject = getProject;
    this.appVersion = appVersion;
    this.keyStore = keyStore;
    this.listeners = new Set();
    const { legacyToken, ...settings } = loadSettings();
    this.settings = settings;
    /** The pairing key (a non-extractable CryptoKey), once loaded. */
    this.key = null;
    this._keyLoaded = this._loadKey(legacyToken);
    this.state = {
      status: "off", // off | connecting | connected | error
      /** This tab's session ID in the first connected chat's bridge. */
      sessionId: null,
      error: null,
      activity: null, // { tool, chat, at, ok }
      settings: this.settings,
      /** The question for the user showing now: { id, title, message, allowLabel, chat, waiting } */
      confirmation: null,
      /** The connected chats: [{ id, label, port, sessionId }] */
      chats: [],
    };
    /** Questions for the user, in the order asked; the first is showing. */
    this._questions = [];
    this._nextConfirmationId = 1;
    /** Open and opening connections, at most one per bridge (each chat runs its own). */
    this.connections = new Set();
    /** The bridges on this computer, as a connected one last listed them. */
    this.peers = [];
    /** When each chat joined, by bridge ID, from the bridges' lists. */
    this._joinedAt = new Map();
    /** Bridges that refused this tab; not tried again until the settings change. */
    this.refused = new Set();
    this._peerTimers = new Map();
    this._peerBackoff = new Map();
    /** Backoff and timer for the port in the settings, used while no chat is connected. */
    this.backoffMs = 1000;
    this.reconnectTimer = null;
    /** True while a reconnect to that port is scheduled (not after a fatal close). */
    this.waitingToRetry = false;
    this.editQueue = Promise.resolve();
    this._editsPending = 0;
    /** The edit running now: { tool, chat } */
    this._currentEdit = null;
    this.lastProject = null;
    /**
     * Set by the editor route: (reason) => Promise<{ saved, message? }>. Null
     * when the page can't save (run mode).
     */
    this.saveHandler = null;
    /**
     * Set by the editor route: ({ title, description }) =>
     * Promise<{ opened, url?, message? }>. Null when the page can't save.
     */
    this.pullRequestHandler = null;
    this._onFocusChange = () => {
      const focused = this._isFocused();
      this._sendUpdate({ focused });
      // Background tabs run timers late, so the backoff can stretch to
      // minutes. When the user comes back to the tab, try again right away.
      if (!focused || !this.settings.enabled) return;
      if (this.waitingToRetry && this.connections.size === 0) {
        this.backoffMs = 1000;
        this._connect();
      }
      for (const id of [...this._peerTimers.keys()]) {
        clearTimeout(this._peerTimers.get(id));
        this._peerTimers.delete(id);
        this._peerBackoff.delete(id);
        const peer = this.peers.find((p) => p.id === id);
        if (peer) this._connectPeer(peer);
      }
    };
    this._started = false;
  }

  // ------------------------------------------------------------ public API

  subscribe = (listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = () => this.state;

  /** Begin honoring the saved settings. Safe to call more than once. */
  start() {
    if (this._started) return;
    this._started = true;
    if (typeof window !== "undefined") {
      window.addEventListener("focus", this._onFocusChange);
      window.addEventListener("blur", this._onFocusChange);
      document.addEventListener?.("visibilitychange", this._onFocusChange);
    }
    this._projectTimer = setInterval(
      () => this._checkProject(),
      PROJECT_POLL_MS,
    );
    this._keyLoaded.then(() => {
      if (this._started && this.settings.enabled && !this.connections.size) {
        this._connect();
      }
    });
  }

  stop() {
    this._started = false;
    clearInterval(this._projectTimer);
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", this._onFocusChange);
      window.removeEventListener("blur", this._onFocusChange);
      document.removeEventListener?.("visibilitychange", this._onFocusChange);
    }
    this._disconnect("off");
  }

  /**
   * Update and persist settings; reconnects when anything relevant changed.
   * A non-empty `token` replaces the pairing key. Turning the bridge off
   * forgets the key, so connecting again needs the token pasted again.
   * @param {{ enabled?: boolean, port?: number|string, token?: string }} patch
   * @returns {Promise<void>} settled once a pasted token is stored
   */
  updateSettings({ token, ...patch }) {
    const pasted = String(token ?? "").trim();
    const enabled =
      patch.enabled === undefined ? this.settings.enabled : !!patch.enabled;
    const port =
      Number(patch.port ?? this.settings.port) || DEFAULT_BRIDGE_PORT;
    const turningOff = this.settings.enabled && !enabled;
    const replacing = !!pasted && !turningOff;
    const changed =
      enabled !== this.settings.enabled ||
      port !== this.settings.port ||
      replacing;
    this.settings = { enabled, port, paired: this.settings.paired };
    saveSettings(this.settings);
    this._setState({ settings: this.settings });
    if (!changed) return Promise.resolve();
    this._disconnect(enabled ? "connecting" : "off");
    if (turningOff) return this._forgetKey();
    if (!replacing) {
      if (enabled) this._connect();
      return Promise.resolve();
    }
    return this._setKey(pasted).then(() => {
      if (this.settings.enabled && !this.connections.size) this._connect();
    });
  }

  /**
   * Ask the user on the page before an agent action that sends something
   * outside the project (an upload from their computer, a pull request).
   * Resolves true only when they choose Allow. Questions from several chats
   * wait in line; a timeout, or the asking chat (or every chat) disconnecting,
   * counts as no. While the question waits, `progress` hears about it, which
   * keeps the bridge from giving up on the call.
   * @param {{ title: string, message: string, allowLabel?: string, chat?: { id: string, label: string } | null, progress?: Function | null }} question
   * @returns {Promise<boolean>}
   */
  askUser({
    title,
    message,
    allowLabel = "Allow",
    chat = null,
    progress = null,
  }) {
    const id = this._nextConfirmationId++;
    return new Promise((resolve) => {
      const entry = {
        id,
        title,
        message,
        allowLabel,
        chat,
        resolve,
        timer: null,
        ping: null,
      };
      this._questions.push(entry);
      if (progress) {
        const tell = () =>
          progress({
            message:
              this._questions[0] === entry
                ? "Waiting for the user to answer."
                : "Waiting for the user to answer an earlier question first.",
          });
        if (this._questions[0] !== entry) tell();
        entry.ping = setInterval(tell, WAITING_PROGRESS_MS);
      }
      this._showQuestion();
    });
  }

  /** The user's answer to a question from askUser. */
  answerConfirmation(id, allowed) {
    const index = this._questions.findIndex((q) => q.id === id);
    if (index < 0) return;
    const [entry] = this._questions.splice(index, 1);
    clearTimeout(entry.timer);
    clearInterval(entry.ping);
    entry.resolve(!!allowed);
    this._showQuestion();
  }

  /** Retry now instead of waiting for the backoff timer. */
  retry() {
    if (!this.settings.enabled) return;
    this._disconnect("connecting");
    this.backoffMs = 1000;
    this._connect();
  }

  // ------------------------------------------------------------ internals

  async _loadKey(legacyToken) {
    try {
      if (legacyToken) {
        // Move a token saved as text by an older page into the key store
        await this._setKey(legacyToken);
        saveSettings(this.settings);
        return;
      }
      this.key = await this.keyStore.get();
    } catch (err) {
      console.error("[agent-bridge] could not load the pairing key", err);
      this.key = null;
    }
    this._setPaired(!!this.key);
  }

  async _setKey(token) {
    const key = await importPairingKey(token);
    this.key = key;
    forgetResumes();
    this._setPaired(true);
    await this.keyStore.set(key);
  }

  async _forgetKey() {
    this.key = null;
    forgetResumes();
    this._setPaired(false);
    await this.keyStore.clear();
  }

  _setPaired(paired) {
    if (this.settings.paired === paired) return;
    this.settings = { ...this.settings, paired };
    this._setState({ settings: this.settings });
  }

  _setState(patch) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (e) {
        console.error("[agent-bridge] listener failed", e);
      }
    }
  }

  _isFocused() {
    if (typeof document === "undefined") return true;
    return (
      document.visibilityState !== "hidden" && (document.hasFocus?.() ?? true)
    );
  }

  _showQuestion() {
    const head = this._questions[0];
    if (!head) {
      if (this.state.confirmation) this._setState({ confirmation: null });
      return;
    }
    // The time to answer starts when the question shows
    head.timer ??= setTimeout(
      () => this.answerConfirmation(head.id, false),
      CONFIRM_TIMEOUT_MS,
    );
    this._setState({
      confirmation: {
        id: head.id,
        title: head.title,
        message: head.message,
        allowLabel: head.allowLabel,
        chat: head.chat?.label ?? null,
        waiting: this._questions.length - 1,
      },
    });
  }

  /** Say no to the questions a chat asked (all of them for null). */
  _declineQuestions(chatId) {
    for (const q of [...this._questions]) {
      if (chatId === null || q.chat?.id === chatId) {
        this.answerConfirmation(q.id, false);
      }
    }
  }

  /** Connect through the port in the settings, while no chat is connected. */
  _connect() {
    clearTimeout(this.reconnectTimer);
    this.waitingToRetry = false;
    if (!this.WebSocketImpl) {
      this._setState({
        status: "error",
        error: "This browser has no WebSocket support.",
      });
      return;
    }
    if (!this.key) {
      this._setState({
        status: "error",
        errorKind: "no-token",
        error: "Paste the bridge's pairing token to connect.",
      });
      return;
    }
    if (this.connections.size > 0) return;
    this._setState({ status: "connecting", error: null, errorKind: null });
    this._open(this.settings.port, { kind: "door" });
  }

  /** Connect to a chat's bridge another bridge told this tab about. */
  _connectPeer(peer) {
    if (!this.settings.enabled || !this.key || !this.WebSocketImpl) return;
    if (this.refused.has(peer.id) || this._peerTimers.has(peer.id)) return;
    for (const c of this.connections) {
      if (c.bridgeId === peer.id || c.expectedId === peer.id) return;
    }
    if (this.connections.size >= MAX_CHATS && !this._makeRoomFor(peer)) return;
    this._open(peer.ports[0], {
      kind: "peer",
      expectedId: peer.id,
      label: peer.label,
    });
  }

  /**
   * Disconnect the chat that joined longest ago, if it joined before `peer`.
   * Chats with a tool call running keep their place.
   * @returns {boolean} whether there is room now
   */
  _makeRoomFor(peer) {
    const joinedAt = (id) => this._joinedAt.get(id) ?? 0;
    let oldest = null;
    for (const c of this.connections) {
      if (c.calls > 0) continue;
      c.joinedAt = joinedAt(c.bridgeId ?? c.expectedId);
      if (!oldest || c.joinedAt < oldest.joinedAt) oldest = c;
    }
    if (!oldest || oldest.joinedAt >= joinedAt(peer.id)) return false;
    const ws = oldest.ws;
    oldest.ws = null; // dropped on purpose: no retry
    this.connections.delete(oldest);
    try {
      ws?.close(CLOSE_CODES.PAGE_DISCONNECT, "A newer chat took this place");
    } catch {
      // already closed
    }
    if (oldest.connected) this._publishChats();
    return true;
  }

  /**
   * Open one connection to one bridge and run the handshake.
   * @param {number} port
   * @param {{ kind: "door"|"peer", expectedId?: string|null, label?: string|null }} options
   */
  _open(port, { kind, expectedId = null, label = null }) {
    const key = this.key;
    const conn = {
      port,
      kind,
      expectedId,
      /** Which chat's bridge this is, once it has proved itself. */
      bridgeId: null,
      label,
      sessionId: null,
      connected: false,
      /** Tool calls from this chat running now. */
      calls: 0,
      /** A reason to stop without retrying: { kind, message } */
      refusal: null,
      /** Closed because this tab already has a connection to the same bridge. */
      duplicate: false,
      ws: null,
      send: () => {},
    };
    let ws;
    try {
      ws = new this.WebSocketImpl(`ws://127.0.0.1:${port}`);
    } catch (err) {
      this._closed(
        conn,
        undefined,
        false,
        `Could not open a connection: ${err.message}`,
      );
      return;
    }
    conn.ws = ws;
    this.connections.add(conn);

    // Every connection starts unproven: until the bridge proves it has the
    // key, the page sends nothing about itself and ignores every request.
    const clientNonce = newNonce();
    let verified = false;
    let helloDone = false;
    let incoming = Promise.resolve();
    const send = (msg) => {
      if (conn.ws === ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
    };
    conn.send = send;
    const refuse = (kind, message) => {
      conn.refusal ??= { kind, message };
      try {
        ws.close();
      } catch {
        // already closed
      }
    };

    const onHandshakeMessage = async (msg) => {
      if (conn.ws !== ws || conn.refusal || conn.duplicate) return;
      if (!verified) {
        if (msg.id !== "hello" || msg.method !== undefined) return;
        const answer = msg.result;
        if (
          msg.error ||
          answer?.protocolVersion !== MUTUAL_AUTH_VERSION ||
          !isNonce(answer?.serverNonce) ||
          typeof answer?.proof !== "string"
        ) {
          refuse("old-bridge", oldBridgeMessage(port));
          return;
        }
        const expected = await signProof(
          key,
          "bridge",
          clientNonce,
          answer.serverNonce,
        );
        if (!sameProof(expected, answer.proof)) {
          refuse("bad-proof", badProofMessage(port));
          return;
        }
        verified = true;
        // Which chat this is. Bridges before multi-chat support don't say.
        const bridgeId =
          typeof answer.bridgeId === "string" && BRIDGE_ID.test(answer.bridgeId)
            ? answer.bridgeId
            : `port-${port}`;
        if (this._connectionTo(bridgeId, conn)) {
          // Already connected to this chat, through another of its ports
          conn.duplicate = true;
          try {
            ws.close(CLOSE_CODES.PAGE_DISCONNECT, "Already connected");
          } catch {
            // already closed
          }
          return;
        }
        conn.bridgeId = bridgeId;
        conn.label = cleanLabel(answer.label, conn.label || `Port ${port}`);
        send(
          makeRequest("auth", "bridge.auth", {
            proof: await signProof(
              key,
              "page",
              clientNonce,
              answer.serverNonce,
            ),
            clientId: clientId(),
            resume: resumeFor(bridgeId),
            url: typeof location === "undefined" ? null : location.href,
            project: this.getProject(),
            focused: this._isFocused(),
          }),
        );
        return;
      }
      if (msg.id !== "auth" || msg.method !== undefined) return;
      if (msg.error) {
        refuse("bad-proof", badProofMessage(port));
        return;
      }
      helloDone = true;
      if (typeof msg.result?.resume === "string") {
        saveResume(conn.bridgeId, msg.result.resume);
      }
      conn.connected = true;
      conn.sessionId = msg.result?.sessionId ?? null;
      conn.label = cleanLabel(msg.result?.label, conn.label);
      this._connected(conn);
    };

    ws.onopen = () => {
      send(
        makeRequest("hello", "bridge.hello", {
          protocolVersion: MUTUAL_AUTH_VERSION,
          clientNonce,
          appVersion: this.appVersion,
        }),
      );
    };

    ws.onmessage = (event) => {
      const msg = parseMessage(
        typeof event.data === "string" ? event.data : "",
      );
      if (!msg) return;
      // In order, and nothing but the handshake until it's done
      incoming = incoming
        .then(() =>
          helloDone ? this._onMessage(conn, msg) : onHandshakeMessage(msg),
        )
        .catch((err) => {
          console.error("[agent-bridge] handshake failed", err);
          if (!helloDone) refuse("bad-proof", badProofMessage(port));
        });
    };

    ws.onclose = (event) => {
      if (conn.ws !== ws) return; // dropped on purpose
      conn.ws = null;
      this._closed(conn, event?.code, helloDone);
    };

    ws.onerror = () => {
      // onclose follows and handles reconnecting.
    };
  }

  /** The open connection to a bridge, other than `except`. */
  _connectionTo(bridgeId, except) {
    for (const c of this.connections) {
      if (c !== except && c.bridgeId === bridgeId) return c;
    }
    return null;
  }

  _connected(conn) {
    this.backoffMs = 1000;
    clearTimeout(this._peerTimers.get(conn.bridgeId));
    this._peerTimers.delete(conn.bridgeId);
    this._peerBackoff.delete(conn.bridgeId);
    this.lastProject = JSON.stringify(this.getProject());
    this._publishChats();
  }

  /** After the handshake: requests and notes from a bridge. */
  _onMessage(conn, msg) {
    if (msg.method === "tool.call" && msg.id !== undefined) {
      // Not awaited: reads run alongside other calls
      this._handleToolCall(conn, msg);
      return;
    }
    if (msg.method === "bridge.peers" && msg.id === undefined) {
      this._onPeers(msg.params);
    }
  }

  /** A bridge listed the bridges running on this computer: connect to each. */
  _onPeers(params) {
    const peers = readPeers(params);
    this.peers = peers;
    const listed = new Set(peers.map((p) => p.id));
    for (const { id, joinedAt } of peers) {
      if (joinedAt > (this._joinedAt.get(id) ?? 0)) {
        this._joinedAt.set(id, joinedAt);
      }
    }
    // Stop trying chats that have gone
    for (const [id, timer] of this._peerTimers) {
      if (listed.has(id)) continue;
      clearTimeout(timer);
      this._peerTimers.delete(id);
      this._peerBackoff.delete(id);
    }
    // A chat's name can change once its bridge knows which app it runs in
    let renamed = false;
    for (const c of this.connections) {
      const peer = peers.find((p) => p.id === c.bridgeId);
      if (peer && peer.label !== c.label) {
        c.label = peer.label;
        renamed = true;
      }
    }
    if (renamed) this._publishChats();
    // Newest first, so a full tab ends up with the newest chats
    const joined = (p) => this._joinedAt.get(p.id) ?? 0;
    for (const peer of [...peers].sort((a, b) => joined(b) - joined(a))) {
      this._connectPeer(peer);
    }
  }

  /** A connection closed or never opened. */
  _closed(conn, code, helloDone, failure) {
    this.connections.delete(conn);
    if (conn.duplicate) return; // closed by this tab: nothing changed
    const wasConnected = conn.connected;
    // The page's own words: the other end isn't trusted to explain itself
    let refusal = conn.refusal;
    if (!refusal && !helloDone) {
      if (code === CLOSE_CODES.VERSION_MISMATCH) {
        refusal = { kind: "old-bridge", message: oldBridgeMessage(conn.port) };
      } else if (code === CLOSE_CODES.BAD_TOKEN) {
        refusal = { kind: "bad-proof", message: badProofMessage(conn.port) };
      }
    }
    if (!refusal && code === CLOSE_CODES.REPLACED) {
      refusal = { kind: "replaced", message: REPLACED_MESSAGE };
    }
    const id = conn.bridgeId ?? conn.expectedId;
    if (refusal && id) this.refused.add(id);
    // The questions it asked can't be answered any more
    if (conn.bridgeId) this._declineQuestions(conn.bridgeId);
    if (!this.settings.enabled) return;
    if (wasConnected) this._publishChats();

    // Other chats stay connected; try this one again while it's listed
    if (!refusal && id && this.peers.some((p) => p.id === id)) {
      this._schedulePeerRetry(id);
    }
    if (this.connections.size > 0) return;

    // No chat is connected or connecting: start over through the port in
    // the settings. The list of chats is out of date by now.
    this._clearPeers();
    if (refusal) {
      this._setState({
        status: "error",
        sessionId: null,
        chats: [],
        errorKind: refusal.kind,
        error: refusal.message,
      });
      return; // retrying can't succeed until the bridge or token changes
    }
    this._scheduleReconnect(
      failure ??
        (wasConnected
          ? "Lost the connection to the bridge. Reconnecting…"
          : unreachableMessage(this.settings.port)),
    );
  }

  _schedulePeerRetry(id) {
    clearTimeout(this._peerTimers.get(id));
    const delay = this._peerBackoff.get(id) ?? 1000;
    this._peerBackoff.set(id, Math.min(delay * 2, MAX_BACKOFF_MS));
    const timer = setTimeout(() => {
      this._peerTimers.delete(id);
      const peer = this.peers.find((p) => p.id === id);
      if (peer) this._connectPeer(peer);
    }, delay);
    this._peerTimers.set(id, timer);
  }

  _clearPeers() {
    this.peers = [];
    for (const timer of this._peerTimers.values()) clearTimeout(timer);
    this._peerTimers.clear();
    this._peerBackoff.clear();
  }

  /** Report the connected chats; the first one's session ID stands for the tab. */
  _publishChats() {
    const live = [...this.connections].filter((c) => c.connected);
    const chats = live.map((c) => ({
      id: c.bridgeId,
      label: c.label,
      port: c.port,
      sessionId: c.sessionId,
    }));
    if (!live.length) {
      // Others may still be connecting; with none, _closed reports the error
      this._setState({
        chats,
        sessionId: null,
        ...(this.state.status === "connected" ? { status: "connecting" } : {}),
      });
      return;
    }
    this._setState({
      status: "connected",
      error: null,
      errorKind: null,
      sessionId: live[0].sessionId,
      chats,
    });
  }

  _scheduleReconnect(message) {
    this._setState({
      status: "error",
      sessionId: null,
      chats: [],
      error: message,
    });
    clearTimeout(this.reconnectTimer);
    this.waitingToRetry = true;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = setTimeout(() => {
      if (this.settings.enabled && !this.connections.size) this._connect();
    }, delay);
  }

  _disconnect(status) {
    clearTimeout(this.reconnectTimer);
    this.waitingToRetry = false;
    this._clearPeers();
    this.refused.clear();
    const connections = [...this.connections];
    this.connections.clear();
    for (const conn of connections) {
      const ws = conn.ws;
      conn.ws = null;
      try {
        ws?.close(CLOSE_CODES.PAGE_DISCONNECT, "Disconnected by the user");
      } catch {
        // already closed
      }
    }
    this._declineQuestions(null);
    this._setState({ status, sessionId: null, error: null, chats: [] });
  }

  _sendUpdate(params) {
    const msg = makeNotification("session.update", params);
    for (const conn of this.connections) {
      if (conn.connected) conn.send(msg);
    }
  }

  _checkProject() {
    if (this.state.status !== "connected") return;
    const project = JSON.stringify(this.getProject());
    if (project !== this.lastProject) {
      this.lastProject = project;
      this._sendUpdate({
        project: this.getProject(),
        url: typeof location === "undefined" ? null : location.href,
      });
    }
  }

  /**
   * Run an edit (or view change) after the ones already waiting, so undo
   * groups never interleave, telling the chat while it waits.
   */
  _queueEdit({ name, chat, progress }, run) {
    let timer = null;
    if (this._editsPending > 0) {
      const tell = () =>
        progress({ message: waitingMessage(this._currentEdit, chat) });
      tell();
      timer = setInterval(tell, WAITING_PROGRESS_MS);
    }
    this._editsPending += 1;
    const start = async () => {
      clearInterval(timer);
      this._currentEdit = { tool: name, chat };
      try {
        return await run();
      } finally {
        this._currentEdit = null;
        this._editsPending -= 1;
      }
    };
    const promise = this.editQueue.then(start, start);
    this.editQueue = promise.catch(() => {});
    return promise;
  }

  async _handleToolCall(conn, msg) {
    const { name, arguments: args } = msg.params || {};
    const tool = TOOLS_BY_NAME[name];
    const chat = { id: conn.bridgeId, label: conn.label };
    const progress = (p) =>
      conn.send(makeNotification("tool.progress", { callId: msg.id, ...p }));
    const run = async () => {
      const runtime = await this.loadRuntime();
      return runtime.runTool(name, args || {}, { progress, chat });
    };

    conn.calls += 1;
    // Edits and view changes, from every chat, run one at a time.
    const promise =
      tool && tool.permission !== "read"
        ? this._queueEdit({ name, chat, progress }, run)
        : run();

    const activity = (ok) => ({
      tool: name,
      chat: chat.label,
      at: Date.now(),
      ok,
    });
    this._setState({ activity: activity(null) });
    try {
      const result = await promise;
      conn.send(makeResult(msg.id, result === undefined ? null : result));
      this._setState({ activity: activity(true) });
    } catch (err) {
      const code = Number.isInteger(err?.code)
        ? err.code
        : ERROR_CODES.INTERNAL_ERROR;
      if (code === ERROR_CODES.INTERNAL_ERROR)
        console.error(`[agent-bridge] ${name} failed`, err);
      conn.send(makeError(msg.id, code, err?.message || String(err)));
      this._setState({ activity: activity(false) });
    } finally {
      conn.calls -= 1;
    }
  }
}

/** The page's single bridge client. */
export const agentBridge = new AgentBridgeClient();
