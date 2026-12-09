/**
 * Required External Modules
 */

import express from "express";
import axios from "axios";
import serverless from "serverless-http";

/**
 * App Variables
 */

const app = express();

/**
 *  App Configuration
 */

app.use(express.json());

const CORS_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  Allow: "GET, OPTIONS, POST",
  "Access-Control-Allow-Methods": "GET, OPTIONS, POST",
  "Access-Control-Allow-Headers": "*",
};

// PKCE verifiers are 43-128 characters from this set (RFC 7636)
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

/**
 * Exchanges a GitHub OAuth code for a token with one OAuth app's secret.
 * Takes `code` and an optional PKCE `code_verifier` from the query string
 * or a JSON body. Never logs the code, the verifier or the token.
 */
function exchangeCode({ clientId, secretEnv, redirectUri }) {
  return async (req, res) => {
    res.set(CORS_HEADERS);
    const input = { ...(req.body || {}), ...req.query };
    const code = typeof input.code === "string" ? input.code : "";
    const verifier =
      typeof input.code_verifier === "string" ? input.code_verifier : "";
    if (!code) {
      return res.status(400).send({ success: false, message: "missing_code" });
    }
    if (verifier && !VERIFIER_PATTERN.test(verifier)) {
      return res
        .status(400)
        .send({ success: false, message: "invalid_code_verifier" });
    }

    try {
      const body = {
        client_id: clientId,
        client_secret: process.env[secretEnv],
        code,
        redirect_uri: redirectUri(),
      };
      if (verifier) body.code_verifier = verifier;

      const response = await axios.post(
        "https://github.com/login/oauth/access_token",
        body,
        { headers: { Accept: "application/json" } },
      );
      const { access_token, error } = response.data || {};
      if (!access_token) {
        return res
          .status(400)
          .send({ success: false, message: error || "exchange_failed" });
      }
      res.status(200).send({ success: true, message: access_token });
    } catch (error) {
      console.error("Token exchange failed:", error.response?.status);
      res.status(502).send({ success: false, message: "exchange_failed" });
    }
  };
}

const routes = {
  "/api/ourAutho": exchangeCode({
    clientId: "Ov23liN8Q3iGPXSUHUsH",
    secretEnv: "CLIENT_SECRET_GIT",
    redirectUri: () => "http://localhost:4444/callback",
  }),
  "/api/mobAutho": exchangeCode({
    clientId: "Ov23lioNfq4Q063COhYR",
    secretEnv: "CLIENT_SECRET_GIT_MOB",
    redirectUri: () => `${process.env.MOB_TEST_NETWORK}callback`,
  }),
  "/api/deployAutho": exchangeCode({
    clientId: "Ov23liogKqBPbZwB4H5C",
    secretEnv: "CLIENT_SECRET_GIT_DEPLOY",
    redirectUri: () => "https://abundance.maslowcnc.com/callback",
  }),
};

for (const [path, handler] of Object.entries(routes)) {
  app.get(path, handler);
  app.post(path, handler);
}

app.use(function (err, req, res, next) {
  console.error("Request failed:", err.name);
  res.status(500).send({ success: false, message: "server_error" });
});

export const handler = serverless(app);
