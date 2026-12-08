import React, { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Octokit } from "../../js/githubClient.js";
import GlobalVariables from "../../js/globalvariables.js";
import RegisteredMark from "../secondary/RegisteredMark.jsx";

import { useAuth } from "../../contexts/AuthContext";
import { githubAuthHeaders } from "../../js/indexApi.js";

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

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("code")) {
      setIsAuthorized(true);
    }
    const serverEndpoint =
      window.origin.includes("abundance") || window.origin.includes("localhost")
        ? import.meta.env.VITE_AUTHO_SERVER_ENDPOINT
        : import.meta.env.VITE_AUTHO_SERVER_ENDPOINT_MOB;
    const serverUrl = import.meta.env.VITE_AUTHO_SERVER_URL;

    const callSecureApi = async () => {
      try {
        const code = params.get("code");

        const response = await fetch(
          `${serverUrl}/api/${serverEndpoint}?code=${encodeURIComponent(code)}`,
          {
            method: "GET",
            headers: {
              "Content-Type": "application/json",
            },
          },
        );

        const result = await response.json();
        const access_token = result.message;

        // Store the token for future use
        storeToken(access_token);

        const authorizedUser = new Octokit({
          auth: access_token,
        });
        const userResponse = await authorizedUser.request("/user");
        const { data, headers } = userResponse;
        // Check and log OAuth scopes
        const scopes = headers["x-oauth-scopes"]
          ? headers["x-oauth-scopes"].split(",").map((s) => s.trim())
          : [];

        GlobalVariables.currentUser = data.login;
        if (GlobalVariables.currentUser) {
          setAuthorizedUserOcto(authorizedUser);
          setUserScopes(scopes);
          return authorizedUser;
        }
      } catch (error) {
        setIsAuthorized(false);
      }
    };

    // Call the function to fetch the access token
    callSecureApi().then((authorizedUser) => {
      try {
        // CSRF validation: verify that a CSRF token was stored during OAuth initiation
        const storedCSRFToken = localStorage.getItem("latestCSRFToken");
        if (!storedCSRFToken) {
          console.error(
            "CSRF token validation failed: No token found in localStorage",
          );
          setIsAuthorized(false);
          navigate("/");
          return;
        }
        // Clear the CSRF token after successful validation (one-time use)
        localStorage.removeItem("latestCSRFToken");

        const stateParam = params.get("state");
        const state = stateParam ? JSON.parse(stateParam) : {};

        // Detect reauthentication and mode return
        if (state.authType === "reauth") {
          setIsReauthentication(true);
        }
        if (state.returnTo) {
          setIsReturningFromMode(true);
        }

        setRedirectType(state.authType);
        if (state.authType === "fork" || state.authType === "like") {
          navigate(`/run/${state.currentRepo.owner}/${state.currentRepo.repo}`);
        } else if (state.returnTo && authorizedUser) {
          let owner, repoName;
          if (state.authType === "reauth" && state.currentRepo) {
            owner = state.currentRepo.owner;
            repoName = state.currentRepo.repo;
          } else {
            // Match /run/owner/repoName or /owner/repoName
            const match = state.returnTo.match(
              /(?:\/run)?\/(\w[\w-]*)\/(\w[\w-]*)/,
            );
            if (match) {
              owner = match[1];
              repoName = match[2];
            }
          }

          // Validate that we extracted owner and repoName before fetching
          if (!owner || !repoName) {
            navigate(state.returnTo);
            return;
          }

          // Pre-fetch the AWS node to save the destination route a round trip
          githubAuthHeaders(authorizedUser)
            .then((headers) =>
              fetch(
                `https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/fetchSingleRepo?owner=${owner}&repoName=${repoName}`,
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
              navigate(state.returnTo);
            })
            .catch((e) => {
              console.error("Error fetching AWS project data:", e);
              // Destination route fetches the node itself, so a failure here is not a reason to redirect
              navigate(state.returnTo);
            });
        } else {
          navigate("/");
        }
      } catch (error) {
        console.error("Error parsing state parameter:", error);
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
