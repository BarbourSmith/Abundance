import React, { createContext, useContext, useState, useEffect } from "react";
import { Octokit, setSignedInOctokit } from "../js/githubClient.js";
import GlobalVariables from "../js/globalvariables.js";
import { beginOAuth } from "../js/oauthState.js";
import { withTimeout } from "../js/patientFetch.js";

// PKCE needs the proxy Lambda to forward code_verifier to GitHub. Turn it on
// (VITE_OAUTH_PKCE="true") only once that Lambda version is deployed.
const OAUTH_PKCE_ENABLED = import.meta.env.VITE_OAUTH_PKCE === "true";

const AuthContext = createContext();

// Token storage keys
const TOKEN_STORAGE_KEY = "gh_access_token";
const TOKEN_TIMESTAMP_KEY = "gh_token_timestamp";
const SESSION_CHECK_TIMEOUT_MS = 15000;
const TOKEN_EXPIRY_DAYS = 60; // GitHub tokens typically expire after 60 days

/**
 * Context provider for authentication and GitHub integration.
 * Centralizes user authentication state and GitHub Octokit instance.
 */
export function AuthProvider({ children }) {
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [authorizedUserOcto, setAuthorizedUserOcto] = useState(null);
  const [githubToken, setGithubToken] = useState(null);
  const [isRestoringSession, setIsRestoringSession] = useState(true);
  // True when GitHub couldn't be asked whether the stored login is still good
  const [sessionCheckFailed, setSessionCheckFailed] = useState(false);
  const [userScopes, setUserScopes] = useState([]);
  const [isReauthentication, setIsReauthentication] = useState(false);
  const [isReturningFromMode, setIsReturningFromMode] = useState(false);

  /**
   * Store access token in localStorage
   */
  const storeToken = (token) => {
    try {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
      localStorage.setItem(TOKEN_TIMESTAMP_KEY, Date.now().toString());
    } catch (error) {
      console.error("Failed to store token:", error);
    }
  };

  /**
   * Retrieve access token from localStorage
   */
  const getStoredToken = () => {
    try {
      const token = localStorage.getItem(TOKEN_STORAGE_KEY);
      const timestamp = localStorage.getItem(TOKEN_TIMESTAMP_KEY);

      if (!token || !timestamp) {
        return null;
      }

      // Check if token is expired (older than TOKEN_EXPIRY_DAYS)
      const tokenAge = Date.now() - parseInt(timestamp, 10);
      const maxAge = TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000; // Convert days to milliseconds

      if (tokenAge > maxAge) {
        clearStoredToken();
        return null;
      }

      return token;
    } catch (error) {
      console.error("Failed to retrieve token:", error);
      return null;
    }
  };

  /**
   * Clear stored token from localStorage
   */
  const clearStoredToken = () => {
    try {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      localStorage.removeItem(TOKEN_TIMESTAMP_KEY);
    } catch (error) {
      console.error("Failed to clear token:", error);
    }
  };

  /**
   * Validate the access token by making a test API call. `rejected` means
   * GitHub turned the token down, rather than not being reached.
   */
  const validateToken = async (token) => {
    try {
      const octokit = new Octokit({ auth: token });
      // Get user info and response headers
      const response = await withTimeout(
        octokit.request("GET /user"),
        SESSION_CHECK_TIMEOUT_MS,
      );
      const scopes = response.headers["x-oauth-scopes"]
        ? response.headers["x-oauth-scopes"].split(",").map((s) => s.trim())
        : [];
      return { valid: true, user: response.data, scopes };
    } catch (error) {
      console.error("Token validation failed:", error);
      return {
        valid: false,
        rejected: error.status === 401,
        user: null,
        scopes: [],
      };
    }
  };

  /**
   * Attempt to restore session from stored token
   */
  const restoreSession = async () => {
    setIsRestoringSession(true);
    setSessionCheckFailed(false);
    const token = getStoredToken();

    if (!token) {
      setIsRestoringSession(false);
      return false;
    }
    const { valid, rejected, user, scopes } = await validateToken(token);

    // The user signed in again in the meantime; that login stands
    if (getStoredToken() !== token) {
      setIsRestoringSession(false);
      return false;
    }

    if (valid && user) {
      const octokit = new Octokit({ auth: token });
      GlobalVariables.currentUser = user.login;
      setIsAuthorized(true);
      setAuthorizedUserOcto(octokit);
      setGithubToken(token);
      // Store scopes so we know token permissions without extra OAuth call
      setUserScopes(scopes);
      setIsRestoringSession(false);
      return true;
    } else {
      // Keep a token that couldn't be checked for the next try
      if (rejected) clearStoredToken();
      else setSessionCheckFailed(true);
      setUserScopes([]);
      setIsRestoringSession(false);
      return false;
    }
  };

  /**
   * Unified handler for login and re-authentication.
   * @param {Object} options
   *   - authType: "fork" | "like" | "reauth" | undefined
   *   - currentProjectRep: string (optional, for re-auth)
   *   - returnTo: string (optional, for re-auth)
   *   - repo: {owner, repo} (optional) the project this redirect is for.
   *     Defaults to the last project that finished loading, which is only
   *     right when the redirect is about that project.
   */
  const authRedirectHandler = ({
    authType,
    currentProjectRep,
    returnTo,
    repo,
    privateRepo = false,
  } = {}) => {
    // Save project if provided (for re-auth)
    if (currentProjectRep) {
      localStorage.setItem("pendingProjectSave", currentProjectRep);
    }

    const params = new URLSearchParams(window.location.search);
    let scope = "public_repo";
    if (params.has("private") || privateRepo) scope = "repo";

    const client_id =
      window.origin.includes("localhost") || window.origin.includes("abundance")
        ? import.meta.env.VITE_GH_OAUTH_CLIENT_ID
        : import.meta.env.VITE_GH_OAUTH_CLIENT_ID_MOB;

    // Repo for the callback: use provided repo or fall back to global currentRepo
    let repoState = null;
    if (repo?.owner && repo?.repo) {
      repoState = { owner: repo.owner, repo: repo.repo };
    } else if (GlobalVariables.currentRepo) {
      repoState = {
        owner: GlobalVariables.currentRepo.owner.login,
        repo: GlobalVariables.currentRepo.name,
      };
    }

    // The callback reads authType, repo and returnTo from this tab's
    // sessionStorage; GitHub only carries the random `state` back.
    return beginOAuth({
      authType,
      currentRepo: repoState,
      returnTo,
      usePkce: OAUTH_PKCE_ENABLED,
    }).then(({ state, codeChallenge }) => {
      const query = new URLSearchParams({
        client_id,
        response_type: "code",
        scope,
        redirect_uri: `${window.origin}/callback`,
        state,
      });
      if (codeChallenge) {
        query.set("code_challenge", codeChallenge);
        query.set("code_challenge_method", "S256");
      }
      window.location.assign(
        `https://github.com/login/oauth/authorize?${query}`,
      );
    });
  };

  // Share the login with code outside React, such as the agent's tools
  useEffect(() => {
    setSignedInOctokit(authorizedUserOcto);
  }, [authorizedUserOcto]);

  // Attempt to restore session on mount
  useEffect(() => {
    restoreSession();
  }, []);

  const value = {
    isAuthorized,
    setIsAuthorized,
    authorizedUserOcto,
    setAuthorizedUserOcto,
    authRedirectHandler,
    isRestoringSession,
    sessionCheckFailed,
    storeToken,
    clearStoredToken,
    restoreSession,
    userScopes,
    setUserScopes,
    isReauthentication,
    setIsReauthentication,
    isReturningFromMode,
    setIsReturningFromMode,
    githubToken,
    setGithubToken,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * Hook to use the AuthContext
 */
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
