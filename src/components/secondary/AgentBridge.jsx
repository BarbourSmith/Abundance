import React, {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { agentBridge } from "../../agent/bridgeClient.js";
import GlobalVariables from "../../js/globalvariables.js";
import { useAppState } from "../../contexts/AppStateContext.jsx";
import { useDevSettings } from "../../contexts/DevSettingsContext.jsx";
import { PanelDockContext } from "./SimpleControlPanel.jsx";
import { version as appVersion } from "../../../package.json";
import "../../styles/DevSettingsModal.css";
import "../../styles/AgentBridge.css";

// Must match AGENT_SELECT_EVENT in src/agent/runtime.js. Duplicated so the
// runtime module stays lazily loaded.
const AGENT_SELECT_EVENT = "abundance-agent-select";
const OPEN_DIALOG_EVENT = "abundance-open-agent-dialog";
/** Adding this to any Abundance URL opens the Connect an AI agent dialog. */
export const AGENT_LINK_HASH = "#agent";

/** Open the Connect an AI agent dialog from anywhere (menus, buttons). */
export function openAgentDialog() {
  window.dispatchEvent(new CustomEvent(OPEN_DIALOG_EVENT));
}

/** Sparkle icon used for the AI agent button and menu entry. */
export function AgentIcon({ size = 20, color = "#c4a3d5" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M11 2L12.9 8.1L19 10L12.9 11.9L11 18L9.1 11.9L3 10L9.1 8.1Z"
        fill={color}
      />
      <path
        d="M18.5 14L19.4 16.6L22 17.5L19.4 18.4L18.5 21L17.6 18.4L15 17.5L17.6 16.6Z"
        fill={color}
        opacity="0.7"
      />
    </svg>
  );
}

/**
 * Square button that opens the Connect an AI agent dialog. Each mode places it
 * next to its own buttons with `style` (position, top, right, ...). While the
 * bridge is on, it also shows the connection status: a colored dot on the
 * button, with details on hover or focus, beside it towards `detailsSide`. In a
 * PanelDock it's a row like the menus' headings.
 */
export function AgentButton({ size = 40, style, detailsSide = "left" }) {
  const state = useAgentBridgeState();
  const enabled = state.settings.enabled;
  const docked = useContext(PanelDockContext);

  const label = enabled ? statusText(state) : "Connect an AI agent";
  if (docked) {
    return (
      <div className="scp scp--docked" role="status" aria-live="polite">
        <button
          id="Agent-button"
          type="button"
          className="scp-docked-header"
          onClick={openAgentDialog}
        >
          <AgentIcon size={18} />
          <span className="scp-title">{label}</span>
          {enabled && <AgentStatusDot state={state} />}
        </button>
      </div>
    );
  }

  const button = (
    <button
      id="Agent-button"
      style={{
        position: enabled ? "relative" : "fixed",
        background: "var(--abundance-color-background)",
        border: "1px solid var(--panel-border)",
        boxShadow: "0 4px 16px rgba(20,24,31,0.16)",
        borderRadius: 4,
        width: size,
        height: size,
        minWidth: 0,
        minHeight: 0,
        padding: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        transition: "box-shadow 0.2s",
        fontFamily: "var(--abundance-font-mono)",
        outline: "none",
        zIndex: 2,
        ...(enabled ? {} : style),
      }}
      onClick={openAgentDialog}
      title={enabled ? undefined : label}
      aria-label={label}
    >
      <AgentIcon />
      {enabled && <AgentStatusDot state={state} className="agent-button-dot" />}
    </button>
  );

  if (!enabled) return button;
  return (
    <div
      className="agent-button-status"
      data-details={detailsSide}
      role="status"
      aria-live="polite"
      style={{ position: "fixed", zIndex: 2, ...style }}
    >
      <AgentChipDetails state={state} className="agent-button-details" />
      {button}
    </div>
  );
}

function currentProject() {
  const node = GlobalVariables.currentAWSnode;
  if (!node?.owner) return null;
  return { owner: node.owner, repo: node.repoName };
}

export function useAgentBridgeState() {
  return useSyncExternalStore(agentBridge.subscribe, agentBridge.getState);
}

function statusText(state) {
  switch (state.status) {
    case "connected":
      return state.chats?.length > 1
        ? `AI agents connected: ${state.chats.length} chats`
        : "AI agent connected";
    case "connecting":
      return "AI agent: connecting…";
    case "error":
      return `AI agent: ${state.error || "not connected"}`;
    default:
      return "AI agent off";
  }
}

/**
 * Mounted once in the app shell. Starts the bridge client, relays agent
 * selection requests into React state, opens Developer Settings with
 * Ctrl/Cmd+Shift+D on every page, shows the Connect an AI agent dialog (from
 * menus or an #agent link). The connection status shows on the AgentButton.
 */
export function AgentBridgeHost() {
  const { setActiveAtom } = useAppState();
  const { openDevSettings } = useDevSettings();
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    const open = () => setDialogOpen(true);
    // An #agent link opens the dialog, then the hash is dropped so a reload
    // or shared URL doesn't keep reopening it.
    const checkHash = () => {
      if (window.location.hash === AGENT_LINK_HASH) {
        setDialogOpen(true);
        window.history.replaceState(
          window.history.state,
          "",
          window.location.pathname + window.location.search,
        );
      }
    };
    checkHash();
    window.addEventListener(OPEN_DIALOG_EVENT, open);
    window.addEventListener("hashchange", checkHash);
    return () => {
      window.removeEventListener(OPEN_DIALOG_EVENT, open);
      window.removeEventListener("hashchange", checkHash);
    };
  }, []);

  useEffect(() => {
    agentBridge.getProject = currentProject;
    agentBridge.appVersion = appVersion;
    agentBridge.start();
  }, []);

  useEffect(() => {
    const onSelect = (e) => {
      if (e.detail?.atom) setActiveAtom(e.detail.atom);
    };
    window.addEventListener(AGENT_SELECT_EVENT, onSelect);
    return () => window.removeEventListener(AGENT_SELECT_EVENT, onSelect);
  }, [setActiveAtom]);

  useEffect(() => {
    const onKey = (e) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        (e.key === "D" || e.key === "d")
      ) {
        // Firefox and Chrome bind this to "bookmark all tabs"; keep the
        // browser from also doing that.
        e.preventDefault();
        openDevSettings();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openDevSettings]);

  return (
    <>
      {dialogOpen && <AgentBridgeDialog onClose={() => setDialogOpen(false)} />}
      <AgentConfirmDialog />
    </>
  );
}

/**
 * Asks the user before the agent uploads a file from their computer or opens
 * a pull request (agentBridge.askUser). Escape and the close button say no.
 */
function AgentConfirmDialog() {
  const { confirmation, chats } = useAgentBridgeState();
  const id = confirmation?.id;
  // With several chats connected, say which one is asking
  const askedBy =
    confirmation?.chat && chats?.length > 1 ? confirmation.chat : null;

  useEffect(() => {
    if (id === undefined) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        agentBridge.answerConfirmation(id, false);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [id]);

  if (!confirmation) return null;
  const answer = (allowed) => agentBridge.answerConfirmation(id, allowed);

  return (
    <div className="dev-settings-overlay agent-confirm-overlay">
      <div
        className="dev-settings-modal agent-confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="agent-confirm-title"
        aria-describedby="agent-confirm-message"
      >
        <div className="dev-settings-header">
          <h2 id="agent-confirm-title">
            <AgentIcon size={18} /> {confirmation.title}
          </h2>
          <button
            className="dev-settings-close-btn"
            onClick={() => answer(false)}
            aria-label="Don't allow"
          >
            ✕
          </button>
        </div>
        <div className="dev-settings-content">
          <p id="agent-confirm-message" className="agent-confirm-message">
            {confirmation.message}
          </p>
          {askedBy && (
            <p className="agent-confirm-chat">Asked by the chat {askedBy}.</p>
          )}
          {confirmation.waiting > 0 && (
            <p className="agent-confirm-chat">
              {confirmation.waiting === 1
                ? "1 more question is waiting."
                : `${confirmation.waiting} more questions are waiting.`}
            </p>
          )}
        </div>
        <div className="dev-settings-footer agent-confirm-footer">
          <button
            className="dev-settings-reset-btn"
            onClick={() => answer(false)}
            autoFocus
          >
            Don't allow
          </button>
          <button
            className="dev-settings-close-submit-btn"
            onClick={() => answer(true)}
          >
            {confirmation.allowLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Standalone dialog for pairing, reachable without developer shortcuts. */
function AgentBridgeDialog({ onClose }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="dev-settings-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="dev-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-dialog-title"
      >
        <div className="dev-settings-header">
          <h2 id="agent-dialog-title">Connect an AI agent</h2>
          <button
            className="dev-settings-close-btn"
            onClick={onClose}
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        <div className="dev-settings-content">
          <AgentBridgeSettings />
        </div>
        <div className="dev-settings-footer">
          <button className="dev-settings-close-submit-btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

/** Status dot: gray off, blue connecting, green connected, red error. */
function AgentStatusDot({ state, className = "" }) {
  const activity = state.activity;
  const busy = activity && activity.ok === null;
  return (
    <span
      className={`agent-chip-dot ${className}`.trim()}
      data-status={state.status}
      data-busy={busy ? "true" : "false"}
    />
  );
}

/** Status text, the running tool, and Retry/Disconnect buttons. */
function AgentChipDetails({ state, className = "" }) {
  const [now, setNow] = useState(Date.now());
  const activity = state.activity;
  const busy = activity && activity.ok === null;
  const recent = activity && now - activity.at < 4000;

  useEffect(() => {
    if (!activity) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), 4100);
    return () => clearTimeout(timer);
  }, [activity]);

  const connected = state.status === "connected";
  // With several chats connected, say which one is working
  const severalChats = state.chats?.length > 1;
  const chatNames = state.chats?.map((c) => c.label).join(", ");

  return (
    <span className={`agent-chip-details ${className}`.trim()}>
      <span
        className="agent-chip-label"
        title={
          severalChats
            ? `${statusText(state)}: ${chatNames}`
            : statusText(state)
        }
      >
        {statusText(state)}
      </span>
      {connected && (busy || recent) && (
        <span className="agent-chip-activity">
          {severalChats && activity.chat
            ? `${activity.chat}: ${activity.tool}`
            : activity.tool}
        </span>
      )}
      {state.status === "error" &&
        (state.errorKind === "no-token" ? (
          <button className="agent-chip-button" onClick={openAgentDialog}>
            Set up
          </button>
        ) : (
          <button
            className="agent-chip-button"
            onClick={() => agentBridge.retry()}
          >
            Retry
          </button>
        ))}
      <button
        className="agent-chip-button"
        onClick={() => agentBridge.updateSettings({ enabled: false })}
        title="Disconnect, turn the AI agent bridge off, and forget the pairing token"
      >
        Disconnect
      </button>
    </span>
  );
}

/** Section of the Developer Settings modal that configures the bridge. */
export function AgentBridgeSettings() {
  const state = useAgentBridgeState();
  // The page keeps the token only as a key it can't read back, so the field
  // starts empty and only ever holds a token being pasted.
  const [token, setToken] = useState("");
  const [port, setPort] = useState(String(state.settings.port));
  const [showToken, setShowToken] = useState(false);
  const paired = state.settings.paired;

  // Save as the user types (after a short pause), on Enter, on blur, and when
  // the dialog closes, so a pasted token is never lost to Escape or Enter.
  const latest = useRef({ token, port });
  latest.current = { token, port };
  const committedToken = useRef("");
  const pending = useRef(null);
  /** The pasted token, once per change, so saving again doesn't reconnect. */
  const newToken = () => {
    const t = latest.current.token.trim();
    if (!t || t === committedToken.current) return undefined;
    committedToken.current = t;
    return t;
  };
  const commit = useCallback(() => {
    clearTimeout(pending.current);
    pending.current = null;
    agentBridge.updateSettings({
      token: newToken(),
      port: Number(latest.current.port),
    });
  }, []);
  const commitSoon = () => {
    clearTimeout(pending.current);
    pending.current = setTimeout(commit, 400);
  };
  useEffect(
    () => () => {
      if (pending.current) commit();
    },
    [commit],
  );
  const commitOnEnter = (e) => {
    if (e.key === "Enter") commit();
  };

  return (
    <div className="dev-setting-item">
      <div className="dev-setting-checkbox">
        <input
          type="checkbox"
          id="agent-bridge-enabled"
          checked={state.settings.enabled}
          onChange={(e) => {
            const enabled = e.target.checked;
            if (!enabled) {
              // Turning off forgets the token
              setToken("");
              committedToken.current = "";
            }
            agentBridge.updateSettings({
              enabled,
              token: enabled ? newToken() : undefined,
              port: Number(port),
            });
          }}
        />
        <label htmlFor="agent-bridge-enabled">Connect local AI agent</label>
      </div>
      <p className="dev-setting-description">
        Connect an MCP-compatible AI agent running on this computer to the
        project open in this browser. A connected agent can change the project,
        and asks here before it uploads a file from this computer or opens a
        pull request.
      </p>
      <p className="agent-settings-intro">
        Already set up on this computer? Skip to step 2.
      </p>
      <ol className="agent-settings-steps">
        <li>
          Ask your AI app on this computer:
          <CopyBlock text={INSTALL_PROMPT} />
        </li>
        <li>
          Restart your AI app as it tells you, then in a new chat ask:
          <CopyBlock text={TOKEN_PROMPT} />
        </li>
        <li>
          Paste the pairing token below, confirm the port, then turn on
          <strong> Connect local AI agent</strong>.
        </li>
        <li>
          Ask your AI agent:
          <CopyBlock text={CONNECT_PROMPT} />
        </li>
        <li>
          From there, prompt your AI directly to interact with the open project.
        </li>
      </ol>
      <div className="agent-settings-row">
        <label htmlFor="agent-bridge-token">Pairing token</label>
        <input
          id="agent-bridge-token"
          type={showToken ? "text" : "password"}
          value={token}
          placeholder={
            paired ? "Paired. Paste a new token to replace it." : "abd-…"
          }
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setToken(e.target.value);
            commitSoon();
          }}
          onKeyDown={commitOnEnter}
          onBlur={commit}
        />
        <button
          className="agent-chip-button"
          onClick={() => setShowToken((s) => !s)}
        >
          {showToken ? "Hide" : "Show"}
        </button>
      </div>
      <div className="agent-settings-row">
        <label htmlFor="agent-bridge-port">Port</label>
        <input
          id="agent-bridge-port"
          type="number"
          min="1"
          max="65535"
          value={port}
          onChange={(e) => {
            setPort(e.target.value);
            commitSoon();
          }}
          onKeyDown={commitOnEnter}
          onBlur={commit}
        />
      </div>
      <p className="agent-settings-help">
        {paired
          ? "This browser is paired. It keeps the token as a key it can't read back, and turning the connection off forgets it."
          : "The token is kept as a key this browser can't read back, and turning the connection off forgets it."}
      </p>
      <p className="agent-settings-status" data-status={state.status}>
        {statusText(state)}
      </p>
      {state.chats?.length > 1 && (
        <ul className="agent-settings-chats" aria-label="Connected chats">
          {state.chats.map((chat) => (
            <li key={chat.id}>{chat.label}</li>
          ))}
        </ul>
      )}
      <p className="agent-settings-help">
        A connected agent can change the project. Each change is one undo step,
        and saved versions stay in the project's GitHub history. Several chats
        can connect at once: this tab finds every chat's bridge through the port
        above, and their changes take turns.
      </p>
    </div>
  );
}

const INSTALL_PROMPT =
  "Set up the Abundance MCP server in the AI app I'm using right now. It's the npm package @maslowcnc/abundance-bridge, a stdio server started with \"npx -y @maslowcnc/abundance-bridge@latest\". First check that Node.js 18 or newer is installed, and install it if it isn't. Then add the server to this app's MCP configuration under the name \"abundance\". Finally, tell me what I need to restart so the new tools load.";
const TOKEN_PROMPT =
  "Please find my Abundance pairing token. Start the Abundance connection if needed, then tell me the pairing token and port to enter on abundance.maslowcnc.com.";
const CONNECT_PROMPT =
  "Connect to the Abundance project open in my browser. Tell me the project name and what's in it.";

/** Monospace block with a copy button. */
function CopyBlock({ text }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="agent-settings-copy">
      <code className="agent-settings-prompt">{text}</code>
      <button className="agent-chip-button" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
