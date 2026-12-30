import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import GlobalVariables from "../../js/globalvariables.js";
import MenuIcon from "../icons/MenuIcons.jsx";

const ORIGIN = "previewOriginProject";

/** The project a molecule's preview was opened from, if it was. */
function readOrigin() {
  try {
    const origin = JSON.parse(sessionStorage.getItem(ORIGIN));
    return origin?.owner && origin?.repoName ? origin : null;
  } catch (error) {
    console.error("Error parsing origin project:", error);
    return null;
  }
}

/**
 * In the preview's top bar: goes back to run mode, or to the project the
 * preview was opened from.
 * @prop {string} owner, repoName - The project being previewed
 * @prop {function} onLeave - Called first
 */
export default function PreviewBackButton({ owner, repoName, onLeave }) {
  const navigate = useNavigate();
  const [origin] = useState(readOrigin);
  const label = origin ? "Back to Project" : "Run Mode";

  const leave = () => {
    onLeave();
    if (origin) {
      GlobalVariables.currentAWSnode = {
        owner: origin.owner,
        repoName: origin.repoName,
      };
      sessionStorage.removeItem(ORIGIN);
    }
    const path = origin
      ? `/${origin.owner}/${origin.repoName}`
      : `/run/${owner}/${repoName}`;
    // Once what onLeave changed has been drawn
    setTimeout(() => navigate(path), 0);
  };

  return (
    <button
      type="button"
      className="top-bar-back"
      aria-label={origin ? label : "Back to Run Mode"}
      title={origin ? "Back to the original project" : "Back to Run Mode"}
      onClick={leave}
    >
      <MenuIcon name="back" size={16} />
      <span>{label}</span>
    </button>
  );
}
