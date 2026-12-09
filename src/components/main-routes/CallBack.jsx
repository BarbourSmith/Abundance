import React, { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Octokit } from "../../js/githubClient.js";
import GlobalVariables from "../../js/globalvariables.js";
import RegisteredMark from "../secondary/RegisteredMark.jsx";

import { useAuth } from "../../contexts/AuthContext";
import { githubAuthHeaders } from "../../js/indexApi.js";
import {
  consumeOAuthCallback,
  safeReturnPath,
} from "../../js/oauthState.js";

const Callback = ({ setRedirectType }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    isAuthorized,
    setIsAuthorized,
    authorizedUserOcto,
    setAuthorizedUserOcto,
    storeToken,
    setUserScopes,
    setIsReauthentication,
    setIsReturningFromMode,
  } = useAuth();

  // The callback must run once per page load: its sign-in is consumed on
  // the first run, so a second run would find nothing and bail out.
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    handled.current = true;

    // Check `state` against the sign-in this tab started before touching the
    // code. A callback this tab didn't start, or one GitHub reports as an
    // error, never reaches the exchange.
    const callback = consumeOAuthCallback(location.search);
    if (!callback.ok) {
      console.warn(`Sign-in callback rejected: ${callback.reason}`);
      setIsAuthorized(false);
      navigate("/", { replace: true });
      return;
    }

    const serverEndpoint =
      window.origin.includes("abundance") || window.origin.includes("localhost")
        ? import.meta.env.VITE_AUTHO_SERVER_ENDPOINT
        : import.meta.env.VITE_AUTHO_SERVER_ENDPOINT_MOB;
    const serverUrl = import.meta.env.VITE_AUTHO_SERVER_URL;

    const callSecureApi = async () => {
      try {
        const query = new URLSearchParams({ code: callback.code });
        if (callback.verifier) query.set("code_verifier", callback.verifier);
        const response = await fetch(
          `${serverUrl}/api/${serverEndpoint}?${query}`,
          {
            method: "GET",
            headers: {
              "Content-Type": "application/json",
            },
          },
        );

        const result = await response.json();
        const access_token = result?.message;
        if (
          !response.ok ||
          result?.success === false ||
          typeof access_token !== "string" ||
          !access_token
        ) {
          throw new Error("Code exchange failed");
        }

        const authorizedUser = new Octokit({
          auth: access_token,
        });
        const userResponse = await authorizedUser.request("/user");
        const { data, headers } = userResponse;
        if (!data?.login) throw new Error("No GitHub user for this token");

        // Keep the token only once GitHub has confirmed whose it is
        storeToken(access_token);

        // Check and log OAuth scopes
        const scopes = headers["x-oauth-scopes"]
          ? headers["x-oauth-scopes"].split(",").map((s) => s.trim())
          : [];

        GlobalVariables.currentUser = data.login;
        setIsAuthorized(true);
        setAuthorizedUserOcto(authorizedUser);
        setUserScopes(scopes);
        return authorizedUser;
      } catch (error) {
        console.error("Sign-in failed:", error);
        setIsAuthorized(false);
        return null;
      }
    };

    callSecureApi().then((authorizedUser) => {
      if (!authorizedUser) {
        navigate("/", { replace: true });
        return;
      }
      const { authType, currentRepo } = callback;
      const returnTo = callback.returnTo
        ? safeReturnPath(callback.returnTo)
        : null;

      // Detect reauthentication and mode return
      if (authType === "reauth") {
        setIsReauthentication(true);
      }
      if (returnTo) {
        setIsReturningFromMode(true);
      }

      setRedirectType(authType);
      if (
        (authType === "fork" || authType === "like") &&
        currentRepo?.owner &&
        currentRepo?.repo
      ) {
        navigate(
          safeReturnPath(
            `/run/${encodeURIComponent(currentRepo.owner)}/${encodeURIComponent(currentRepo.repo)}`,
          ),
        );
      } else if (returnTo) {
        let owner, repoName;
        if (authType === "reauth" && currentRepo) {
          owner = currentRepo.owner;
          repoName = currentRepo.repo;
        } else {
          // Match /run/owner/repoName or /owner/repoName
          const match = returnTo.match(/(?:\/run)?\/(\w[\w-]*)\/(\w[\w-]*)/);
          if (match) {
            owner = match[1];
            repoName = match[2];
          }
        }

        // Validate that we extracted owner and repoName before fetching
        if (!owner || !repoName) {
          navigate(returnTo);
          return;
        }

        // Pre-fetch the AWS node to save the destination route a round trip
        githubAuthHeaders(authorizedUser)
          .then((headers) =>
            fetch(
              `https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/fetchSingleRepo?owner=${encodeURIComponent(owner)}&repoName=${encodeURIComponent(repoName)}`,
              { headers },
            ),
          )
          .then((res) => res.json())
          .then((data) => {
            // A restricted node (private project this token can't see) is
            // only owner/name; let the destination route fetch it itself.
            if (data && data.item && !data.item.restricted) {
              GlobalVariables.currentAWSnode = data.item;
            }
            navigate(returnTo);
          })
          .catch((e) => {
            console.error("Error fetching AWS project data:", e);
            // Destination route fetches the node itself, so a failure here is not a reason to redirect
            navigate(returnTo);
          });
      } else {
        navigate("/");
      }
    });
  }, [location, setIsAuthorized]);

  return (
    <div
      className="projects-popup login-popup"
      style={{
        padding: "0",
        border: "10px solid #3e3d3d",
      }}
    >
      <div
        className="form animate fade-in-up one"
        style={{ marginTop: "50px" }}
      >
        <div
          id="redirecting-popup-inner-div"
          className="logindiv"
          style={{ width: "100%" }}
        >
          <img
            className="logo"
            src={
              import.meta.env.VITE_APP_PATH_FOR_PICS +
              "/imgs/abundance_logo.png"
            }
            alt="logo"
          />
          <div className="welcome">
            <img
              src={
                import.meta.env.VITE_APP_PATH_FOR_PICS +
                "/imgs/abundance_lettering.png"
              }
              alt="logo"
              className="login-logo"
            />
            <RegisteredMark />
          </div>
          {isAuthorized ? (
            <p>Welcome. Redirecting you to your projects...</p>
          ) : (
            <p style={{ padding: "0 20px" }}>Logging you in ...</p>
          )}
        </div>
      </div>
    </div>
  );
};

export default Callback;
