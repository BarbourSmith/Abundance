import React from "react";
import GlobalVariables from "../../js/globalvariables.js";
import MenuIcon from "../icons/MenuIcons.jsx";
import BarMenu from "./BarMenu.jsx";

import "../../styles/CollaborateMenu.css";

/** What the Collaborate page shows first for the open project. */
const mainEntry = () => {
  if (GlobalVariables.currentBranch) return "Compare with the main branch";
  if (GlobalVariables.currentRepo?.fork) return "Compare with the original";
  return "Changes from others";
};

/**
 * The top bar's menu for working on the project with other people, with a
 * count of what waits for the user.
 * @prop {{count: number, requests: object[]}} waiting - From useWaiting
 * @prop {boolean} isSaving - Whether the project is being saved to open the
 *   Collaborate page
 * @prop {(number?: number) => void} onOpen - Opens that page, on a pull request
 *   if given its number
 * @prop {function} onOpenBranches
 */
export default function CollaborateMenu({
  waiting,
  isSaving,
  onOpen,
  onOpenBranches,
}) {
  const { count, requests } = waiting;

  const items = () => {
    const disabled = !GlobalVariables.currentRepo || isSaving;
    const entries = [
      {
        label: mainEntry(),
        icon: "users",
        onClick: () => onOpen(),
        disabled,
      },
      {
        label: "Branches and versions",
        icon: "branch",
        onClick: onOpenBranches,
      },
    ];
    if (!count) return entries;
    entries.push({ heading: "Waiting for you" });
    // The rest of the count is a newer version of the original
    if (count > requests.length) {
      entries.push({
        label: "The original was updated",
        icon: "refresh",
        onClick: () => onOpen(),
        disabled,
      });
    }
    requests.forEach(({ number, by, title }) =>
      entries.push({
        key: number,
        label: `${title} (${by})`,
        title, // may be cut short
        icon: "pullRequest",
        onClick: () => onOpen(number),
        disabled,
      }),
    );
    return entries;
  };

  return (
    <BarMenu
      id="collaborate-menu-button"
      label={count ? `Collaborate (${count} waiting)` : "Collaborate"}
      items={items}
    >
      {isSaving ? (
        <span
          className="collaborate-menu-spinner"
          role="status"
          aria-label="Saving first"
          title="Saving your changes, then opening Collaborate"
        />
      ) : (
        <MenuIcon name="users" />
      )}
      {!isSaving && count > 0 && (
        <span className="collaborate-menu-count">
          {count > 99 ? "99+" : count}
        </span>
      )}
    </BarMenu>
  );
}
