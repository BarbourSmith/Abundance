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
/** The secret the bridge gave this tab to take its session back (per tab). */
const RESUME_KEY = "abundance-agent-bridge-resume";
const MAX_BACKOFF_MS = 30_000;
const PROJECT_POLL_MS = 2_000;
/**
 * How long a question to the user waits before counting as a no. Shorter
 * than the bridge's 5 minute timeout for import_file, so the agent hears why.
 */
const CONFIRM_TIMEOUT_MS = 4 * 60_000;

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
      sessionId: null,
      error: null,
      activity: null, // { tool, at, ok }
      settings: this.settings,
      /** A question for the user: { id, title, message, allowLabel } */
      confirmation: null,
    };
    this._confirmation = null; // { id, resolve, timer }
    this._nextConfirmationId = 1;
    this.ws = null;
    this.backoffMs = 1000;
    this.reconnectTimer = null;
    this.editQueue = Promise.resolve();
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
    /** True while a reconnect is scheduled (not after a fatal close). */
    this.waitingToRetry = false;
    this._onFocusChange = () => {
      const focused = this._isFocused();
      this._sendUpdate({ focused });
      // Background tabs run timers late, so the backoff can stretch to
      // minutes. When the user comes back to the tab, try again right away.
      if (focused && this.waitingToRetry && this.settings.enabled && !this.ws) {
        this.backoffMs = 1000;
        this._connect();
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
      if (this._started && this.settings.enabled && !this.ws) this._connect();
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
      if (this.settings.enabled && !this.ws) this._connect();
    });
  }

  /**
   * Ask the user on the page before an agent action that sends something
   * outside the project (an upload from their computer, a pull request).
   * Resolves true only when they choose Allow; a second question while one is
   * open, a timeout, or the connection ending all count as no.
   * @param {{ title: string, message: string, allowLabel?: string }} question
   * @returns {Promise<boolean>}
   */
  askUser({ title, message, allowLabel = "Allow" }) {
    if (this._confirmation) return Promise.resolve(false);
    const id = this._nextConfirmationId++;
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.answerConfirmation(id, false),
        CONFIRM_TIMEOUT_MS,
      );
      this._confirmation = { id, resolve, timer };
      this._setState({ confirmation: { id, title, message, allowLabel } });
    });
  }

  /** The user's answer to the question from askUser. */
  answerConfirmation(id, allowed) {
    const pending = this._confirmation;
    if (!pending || pending.id !== id) return;
    clearTimeout(pending.timer);
    this._confirmation = null;
    this._setState({ confirmation: null });
    pending.resolve(!!allowed);
  }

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
    sessionValue(RESUME_KEY, null);
    this._setPaired(true);
    await this.keyStore.set(key);
  }

  async _forgetKey() {
    this.key = null;
    sessionValue(RESUME_KEY, null);
    this._setPaired(false);
    await this.keyStore.clear();
  }

  _setPaired(paired) {
    if (this.settings.paired === paired) return;
    this.settings = { ...this.settings, paired };
    this._setState({ settings: this.settings });
  }

  /** Retry now instead of waiting for the backoff timer. */
  retry() {
    if (!this.settings.enabled) return;
    this._disconnect("connecting");
    this.backoffMs = 1000;
    this._connect();
  }

  // ------------------------------------------------------------ internals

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
    const key = this.key;
    if (!key) {
      this._setState({
        status: "error",
        errorKind: "no-token",
        error: "Paste the bridge's pairing token to connect.",
      });
      return;
    }
    const port = this.settings.port;
    this._setState({ status: "connecting", error: null, errorKind: null });
    let ws;
    try {
      ws = new this.WebSocketImpl(`ws://127.0.0.1:${port}`);
    } catch (err) {
      this._scheduleReconnect(`Could not open a connection: ${err.message}`);
      return;
    }
    this.ws = ws;

    // Every connection starts unproven: until the bridge proves it has the
    // key, the page sends nothing about itself and ignores every request.
    const clientNonce = newNonce();
    let verified = false;
    let helloDone = false;
    /** A reason to stop without retrying: { kind, message } */
    let refusal = null;
    let handshake = Promise.resolve();
    const send = (msg) => {
      if (this.ws === ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
    };
    const refuse = (kind, message) => {
      refusal ??= { kind, message };
      try {
        ws.close();
      } catch {
        // already closed
      }
    };

    const onHandshakeMessage = async (msg) => {
      if (this.ws !== ws || refusal) return;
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
        send(
          makeRequest("auth", "bridge.auth", {
            proof: await signProof(
              key,
              "page",
              clientNonce,
              answer.serverNonce,
            ),
            clientId: clientId(),
            resume: sessionValue(RESUME_KEY) || undefined,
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
        sessionValue(RESUME_KEY, msg.result.resume);
      }
      this.backoffMs = 1000;
      this.lastProject = JSON.stringify(this.getProject());
      this._setState({
        status: "connected",
        sessionId: msg.result?.sessionId ?? null,
        error: null,
        errorKind: null,
      });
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
      if (!helloDone) {
        // In order, and nothing else until the handshake is done
        handshake = handshake
          .then(() => onHandshakeMessage(msg))
          .catch((err) => {
            console.error("[agent-bridge] handshake failed", err);
            refuse("bad-proof", badProofMessage(port));
          });
        return;
      }
      if (msg.method === "tool.call" && msg.id !== undefined) {
        this._handleToolCall(msg);
      }
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return; // superseded by a newer socket
      this.ws = null;
      // The call that asked can't be answered any more
      if (this._confirmation) {
        this.answerConfirmation(this._confirmation.id, false);
      }
      if (!this.settings.enabled) {
        this._setState({ status: "off", sessionId: null });
        return;
      }
      // The page's own words: the other end isn't trusted to explain itself
      const code = event?.code;
      if (!refusal && !helloDone) {
        if (code === CLOSE_CODES.VERSION_MISMATCH) {
          refusal = { kind: "old-bridge", message: oldBridgeMessage(port) };
        } else if (code === CLOSE_CODES.BAD_TOKEN) {
          refusal = { kind: "bad-proof", message: badProofMessage(port) };
        }
      }
      if (refusal) {
        this._setState({
          status: "error",
          sessionId: null,
          errorKind: refusal.kind,
          error: refusal.message,
        });
        return; // retrying can't succeed until the bridge or token changes
      }
      if (code === CLOSE_CODES.REPLACED) {
        this._setState({
          status: "error",
          sessionId: null,
          error: "Another connection from this tab replaced this one.",
        });
        return;
      }
      this._scheduleReconnect(
        helloDone
          ? "Lost the connection to the bridge. Reconnecting…"
          : unreachableMessage(port),
      );
    };

    ws.onerror = () => {
      // onclose follows and handles reconnecting.
    };
  }

  _scheduleReconnect(message) {
    this._setState({ status: "error", sessionId: null, error: message });
    clearTimeout(this.reconnectTimer);
    this.waitingToRetry = true;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = setTimeout(() => {
      if (this.settings.enabled && !this.ws) this._connect();
    }, delay);
  }

  _disconnect(status) {
    clearTimeout(this.reconnectTimer);
    this.waitingToRetry = false;
    const ws = this.ws;
    this.ws = null;
    if (this._confirmation)
      this.answerConfirmation(this._confirmation.id, false);
    if (ws) {
      try {
        ws.close(CLOSE_CODES.PAGE_DISCONNECT, "Disconnected by the user");
      } catch {
        // already closed
      }
    }
    this._setState({ status, sessionId: null, error: null });
  }

  _send(msg) {
    const ws = this.ws;
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  _sendUpdate(params) {
    if (this.state.status === "connected") {
      this._send(makeNotification("session.update", params));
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

  async _handleToolCall(msg) {
    const { name, arguments: args } = msg.params || {};
    const tool = TOOLS_BY_NAME[name];
    const progress = (p) =>
      this._send(makeNotification("tool.progress", { callId: msg.id, ...p }));
    const run = async () => {
      const runtime = await this.loadRuntime();
      return runtime.runTool(name, args || {}, { progress });
    };

    // Edits and view changes run one at a time so undo groups never interleave.
    let promise;
    if (tool && tool.permission !== "read") {
      promise = this.editQueue.then(run, run);
      this.editQueue = promise.catch(() => {});
    } else {
      promise = run();
    }

    this._setState({ activity: { tool: name, at: Date.now(), ok: null } });
    try {
      const result = await promise;
      this._send(makeResult(msg.id, result === undefined ? null : result));
      this._setState({ activity: { tool: name, at: Date.now(), ok: true } });
    } catch (err) {
      const code = Number.isInteger(err?.code)
        ? err.code
        : ERROR_CODES.INTERNAL_ERROR;
      if (code === ERROR_CODES.INTERNAL_ERROR)
        console.error(`[agent-bridge] ${name} failed`, err);
      this._send(makeError(msg.id, code, err?.message || String(err)));
      this._setState({ activity: { tool: name, at: Date.now(), ok: false } });
    }
  }
}

/** The page's single bridge client. */
export const agentBridge = new AgentBridgeClient();
