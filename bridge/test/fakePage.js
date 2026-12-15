import net from "node:net";
import WebSocket from "ws";
import {
  MUTUAL_AUTH_VERSION,
  PROTOCOL_VERSION,
} from "../../src/agent/protocol.js";
import { newNonce, signProof, tokensMatch } from "../token.js";

/**
 * A minimal stand-in for an Abundance tab: connects, says hello, and answers
 * tool.call requests with `handler(name, args, ctx)`. Notifications from the
 * bridge (such as bridge.peers) collect in page.notifications.
 *
 * With protocolVersion 2 it sends no token: it checks the bridge's proof
 * (page.bridgeProved), then proves itself with `proofToken` (default `token`)
 * in bridge.auth. page.hello resolves with the hello error, or with the
 * answer to bridge.auth.
 */
export function connectFakePage(
  port,
  {
    token,
    origin = "http://localhost:4444",
    clientId = null,
    protocolVersion = PROTOCOL_VERSION,
    project = { owner: "moatmaslow", repo: "Wall-Anchor" },
    focused = true,
    handler = async () => ({ ok: true }),
    sendHello = true,
    proofToken = token,
    clientNonce = newNonce(),
    sendAuth = true,
    resume = undefined,
  } = {},
) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin });
  // Version 2 sends these only once the bridge has proved itself
  const details = { clientId, project, focused, url: origin + "/run/x/y" };
  const page = {
    ws,
    calls: [],
    notifications: [],
    closed: new Promise((resolve) =>
      ws.on("close", (code, reason) =>
        resolve({ code, reason: reason.toString() }),
      ),
    ),
    hello: null,
    /** Version 2: the bridge's answer to bridge.hello, and whether its proof checked out. */
    challenge: null,
    bridgeProved: null,
    send(msg) {
      ws.send(JSON.stringify(msg));
    },
    close() {
      ws.close();
    },
  };
  page.opened = new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
    ws.on("unexpected-response", (_req, res) =>
      reject(new Error(`HTTP ${res.statusCode}`)),
    );
  });
  page.hello = new Promise((resolve) => {
    ws.on("message", async (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id === "hello") {
        if (protocolVersion !== MUTUAL_AUTH_VERSION || msg.error) {
          resolve(msg);
          return;
        }
        page.challenge = msg.result;
        const { serverNonce, proof } = msg.result;
        page.bridgeProved = tokensMatch(
          signProof(token, "bridge", clientNonce, serverNonce),
          proof,
        );
        if (!sendAuth) {
          resolve(msg);
          return;
        }
        page.send({
          jsonrpc: "2.0",
          id: "auth",
          method: "bridge.auth",
          params: {
            proof: signProof(proofToken, "page", clientNonce, serverNonce),
            ...details,
            ...(resume ? { resume } : {}),
          },
        });
        return;
      }
      if (msg.id === "auth") {
        resolve(msg);
        return;
      }
      if (msg.method && msg.id === undefined) {
        page.notifications.push(msg);
        return;
      }
      if (msg.method === "tool.call") {
        page.calls.push(msg.params);
        try {
          const result = await handler(msg.params.name, msg.params.arguments, {
            callId: msg.id,
            progress: (params) =>
              page.send({
                jsonrpc: "2.0",
                method: "tool.progress",
                params: { callId: msg.id, ...params },
              }),
          });
          if (result === undefined) return; // handler chose not to answer
          page.send({ jsonrpc: "2.0", id: msg.id, result });
        } catch (err) {
          page.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: err.code ?? -32603, message: err.message },
          });
        }
      }
    });
  });
  if (sendHello) {
    page.opened
      .then(() =>
        page.send({
          jsonrpc: "2.0",
          id: "hello",
          method: "bridge.hello",
          params:
            protocolVersion === MUTUAL_AUTH_VERSION
              ? { protocolVersion, clientNonce, appVersion: "test" }
              : { protocolVersion, token, ...details, appVersion: "test" },
        }),
      )
      .catch(() => {});
  }
  return page;
}

/** A port nothing listens on right now, to use as the shared port. */
export async function freePort() {
  const server = net.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return port;
}
