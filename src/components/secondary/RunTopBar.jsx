import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAppState, useAuth } from "../../contexts/index.js";
import { useProject } from "../../contexts/ProjectContext.jsx";
import GlobalVariables from "../../js/globalvariables.js";
import { githubAuthHeaders, withGitHubToken } from "../../js/indexApi.js";
import MenuIcon from "../icons/MenuIcons.jsx";
import BarMenu from "./BarMenu.jsx";
import ForkConfirmDialog from "./ForkConfirmDialog.jsx";
import { useProgressBar } from "./ProgressBarManager.jsx";
import RunSwitch from "./RunSwitch.jsx";
import ShareDialog from "./ShareDialog.jsx";
import TopBar from "./TopBar.jsx";

import "../../styles/RunMode.css";

const SPARK_COUNT = 8;

/**
 * Run mode's top bar: the project, the switch between changing and making it,
 * then sharing, liking, and either editing it
 * or, if it's someone else's, seeing how it's built and copying it.
 * @prop {string} owner, repoName - The project in the page's address
 * @prop {boolean} isOwner - It belongs to whoever is signed in
 * @prop {"change"|"make"} view, {function} setView - Which the switch shows
 */
export default function RunTopBar({ owner, repoName, isOwner, view, setView }) {
  const { authorizedUserOcto, authRedirectHandler, setIsReturningFromMode } =
    useAuth();
  const { redirectType, setRedirectType, setNotification } = useAppState();
  const { forkProject } = useProject();
  const navigate = useNavigate();

  const [shareDialog, setShareDialog] = useState(false);
  const [showForkDialog, setShowForkDialog] = useState(false);

  const [starredState, setStarred] = useState(false);
  const [likePending, setLikePending] = useState(false);
  const likeInFlight = useRef(false);
  // Changing this key replays the spark animation on the like button
  const [sparkKey, setSparkKey] = useState(0);

  const [forkProgress, setForkProgress] = useState(0);
  const [forkBarVisible, setForkBarVisible] = useState(false);
  useProgressBar("fork-run", forkBarVisible, forkProgress, "Copying", true);

  // Sharing, liking and copying act on the loaded project
  const loaded = Boolean(GlobalVariables.currentRepo);

  const currentOwner = GlobalVariables.currentAWSnode?.owner;
  const currentRepoName = GlobalVariables.currentAWSnode?.repoName;

  useEffect(() => {
    // check if the current user has starred the project
    if (!authorizedUserOcto || !currentOwner || !currentRepoName) {
      return;
    }
    let cancelled = false;

    fetchUserData()
      .then((awsUserJson) => {
        if (cancelled) return;
        const isLiked = awsUserJson.repos.some(
          (project) =>
            project.owner === currentOwner &&
            project.repoName === currentRepoName,
        );
        // Sync starred state with server state
        setStarred(isLiked);
        // now handle the redirect action that was requested
        if (redirectType === "fork") {
          // Show confirmation dialog after authentication
          setShowForkDialog(true);
        }
        if (redirectType === "like") {
          // Only add the like; an already liked project must not be toggled off
          if (!isLiked) {
            likeProject();
          } else {
            setRedirectType(null);
          }
        }
      })
      .catch((error) => {
        if (!cancelled) {
          console.error("Could not load liked state", error);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authorizedUserOcto, currentOwner, currentRepoName]);

  /* Helper function to fetch user data including liked projects from AWS API */
  const fetchUserData = async () => {
    /*get liked repos from user table*/
    const queryUserApiUrl =
      "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/USER-TABLE?user=" +
      GlobalVariables.currentUser +
      "&liked=true";

    const awsUser = await fetch(queryUserApiUrl, {
      headers: await githubAuthHeaders(),
    });
    if (!awsUser.ok) {
      throw new Error("Liked projects request failed: " + awsUser.status);
    }
    const awsUserJson = await awsUser.json();
    if (!Array.isArray(awsUserJson?.repos)) {
      throw new Error("Liked projects response had no repos list");
    }

    return awsUserJson;
  };

  /* Sends a like or unlike to AWS. The star updates right away and is rolled
     back if the request fails; the button stays disabled while it is in flight. */
  const updateLike = async (shouldLike) => {
    if (likeInFlight.current) return;
    const owner = GlobalVariables.currentAWSnode?.owner;
    const repoName = GlobalVariables.currentAWSnode?.repoName;
    if (!owner || !repoName) return;

    likeInFlight.current = true;
    setLikePending(true);
    setStarred(shouldLike);

    const apiUpdateUserUrl =
      "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/USER-TABLE";
    try {
      const response = await fetch(apiUpdateUserUrl, {
        method: "POST",
        body: JSON.stringify(
          await withGitHubToken({
            user: GlobalVariables.currentUser,
            attributeUpdates: { likedProjects: [{ owner, repoName }] },
            updateType: shouldLike ? "SET" : "REMOVE",
          }),
        ),
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      });
      if (!response.ok) {
        throw new Error("Like request failed: " + response.status);
      }
      if (shouldLike) {
        setSparkKey((key) => key + 1);
        setNotification("Liked project", "notice");
      } else {
        setNotification("Removed from liked projects", "notice");
      }
    } catch (error) {
      console.error("Could not update liked state", error);
      setStarred(!shouldLike);
      setNotification("Couldn't update your like. Please try again.", "error");
    } finally {
      likeInFlight.current = false;
      setLikePending(false);
      setRedirectType(null);
    }
  };

  /**
   * Like a project on github by unique ID.
   */
  const likeProject = () => updateLike(true);
  const unlikeProject = () => updateLike(false);

  // Handler for fork button click - show confirmation dialog
  const handleForkClick = () => {
    setShowForkDialog(true);
  };

  // Handler when user confirms fork
  const handleForkConfirm = () => {
    setShowForkDialog(false);
    if (authorizedUserOcto) {
      // User is logged in, proceed with fork
      forkProject(
        authorizedUserOcto,
        setForkBarVisible,
        setForkProgress,
        setRedirectType,
      );
    } else {
      // User needs to log in first, clear redirectType temporarily
      // It will be set again after auth when the dialog shows
      setRedirectType(null);
      authRedirectHandler({ authType: "fork" });
    }
  };

  // Handler when user cancels fork
  const handleForkCancel = () => {
    setShowForkDialog(false);
    // Clear redirect type if it was set
    if (redirectType === "fork") {
      setRedirectType(null);
    }
  };

  const openIn = (path) => {
    setIsReturningFromMode(true);
    navigate(`${path}/${owner}/${repoName}`);
  };
  const seeHowItsBuilt = () => openIn("/preview");
  // Guests go to the projects, not the page that asks them to sign in
  const browseProjects = () => navigate("/", { state: { fromRunMode: true } });

  const handleLikeClick = () => {
    if (!authorizedUserOcto) authRedirectHandler({ authType: "like" });
    else if (starredState) unlikeProject();
    else likeProject();
  };

  const moreMenu = () => [
    { heading: `By ${owner}` },
    { label: "See how it's built", icon: "arrange", onClick: seeHowItsBuilt },
    {
      label: "Make a copy",
      icon: "branch",
      onClick: handleForkClick,
      disabled: !loaded,
    },
    { label: "Browse projects", icon: "grid", onClick: browseProjects },
  ];

  return (
    <>
      <TopBar
        project={{ name: repoName, owner }}
        onLeave={browseProjects}
        viewSwitch={<RunSwitch view={view} onChange={setView} />}
      >
        <button
          id="Share-button"
          type="button"
          className="top-bar-button has-label"
          aria-label="Share this project"
          title="Share this project"
          disabled={!loaded}
          onClick={() => setShareDialog(true)}
        >
          <MenuIcon name="share" />
          <span>Share</span>
        </button>
        <button
          id="Star-button"
          type="button"
          className="top-bar-button has-label run-like"
          aria-label="Like this project"
          aria-pressed={starredState}
          title={starredState ? "Unlike this project" : "Like this project"}
          disabled={!loaded || likePending}
          onClick={handleLikeClick}
        >
          <MenuIcon name="heart" />
          <span>{starredState ? "Liked" : "Like"}</span>
          {sparkKey > 0 && (
            <i key={sparkKey} className="star-sparks" aria-hidden="true">
              {Array.from({ length: SPARK_COUNT }, (_, i) => (
                <i
                  key={i}
                  className="star-spark"
                  style={{ "--spark-angle": `${(360 / SPARK_COUNT) * i}deg` }}
                />
              ))}
            </i>
          )}
        </button>
        {isOwner ? (
          <button
            id="create-mode-btn"
            type="button"
            className="top-bar-action run-edit"
            aria-label="Edit"
            onClick={() => openIn("")}
          >
            <MenuIcon name="pencil" size={16} />
            <span>Edit</span>
          </button>
        ) : (
          <>
            <button
              id="preview-create-mode-btn"
              type="button"
              className="top-bar-button has-label run-wide-only"
              aria-label="See how it's built"
              title="See how it's built"
              onClick={seeHowItsBuilt}
            >
              <MenuIcon name="arrange" />
              <span>See how it&apos;s built</span>
            </button>
            <button
              id="Fork-button"
              type="button"
              className="top-bar-action run-wide-only"
              disabled={!loaded}
              onClick={handleForkClick}
            >
              <MenuIcon name="branch" size={16} />
              Make a copy
            </button>
            {/* In the place of those two on a phone */}
            <div className="run-narrow-only">
              <BarMenu label="More" items={moreMenu}>
                <MenuIcon name="more" />
              </BarMenu>
            </div>
          </>
        )}
      </TopBar>
      {shareDialog && <ShareDialog onClose={() => setShareDialog(false)} />}
      {showForkDialog && (
        <ForkConfirmDialog
          onClose={handleForkCancel}
          onConfirm={handleForkConfirm}
          projectName={repoName}
          projectOwner={owner}
        />
      )}
    </>
  );
}
