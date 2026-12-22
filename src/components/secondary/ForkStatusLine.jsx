import React from "react";
import { useAuth } from "../../contexts/AuthContext";
import { useForkStatus } from "../../hooks/useForkStatus.js";
import { OPEN_COLLABORATE_EVENT } from "../../js/collaboration.js";
import MenuIcon from "../icons/MenuIcons.jsx";
import "../../styles/ForkStatusLine.css";

const saves = (count) => (count === 1 ? "1 save" : `${count} saves`);

/**
 * "2 saves ahead, 1 behind", or as much as is known. These are commits, which
 * Collaborate sums up as fewer changes, so they're not called that here.
 */
export function forkStatusText({ status, error }) {
  if (error) return "Couldn't compare with the original";
  if (!status) return "Comparing with the original…";
  const { aheadBy, behindBy } = status;
  if (aheadBy && behindBy) return `${saves(aheadBy)} ahead, ${behindBy} behind`;
  if (aheadBy) return `${saves(aheadBy)} ahead`;
  if (behindBy) return `${saves(behindBy)} behind`;
  return "Same as the original";
}

/**
 * How a copied project compares with its original, and a button that opens
 * Collaborate, where the two are compared and changes sent or taken.
 */
export default function ForkStatusLine() {
  const { authorizedUserOcto } = useAuth();
  const fork = useForkStatus(authorizedUserOcto, true);
  if (!authorizedUserOcto) return null;
  const text = forkStatusText(fork);
  const original =
    fork.status && `${fork.status.parentOwner}/${fork.status.parentRepo}`;

  return (
    <div className="fork-status">
      <MenuIcon name="branch" size={14} />
      <span
        className="fork-status-text"
        title={original ? `Compared with ${original}` : undefined}
      >
        {text}
      </span>
      <button
        type="button"
        aria-label="Compare in Collaborate"
        title="Compare in Collaborate"
        onClick={() => window.dispatchEvent(new Event(OPEN_COLLABORATE_EVENT))}
      >
        <MenuIcon name="external" size={16} />
      </button>
    </div>
  );
}
