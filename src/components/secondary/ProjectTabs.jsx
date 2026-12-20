import React, { useEffect, useRef } from "react";

const TABS = [
  { key: "getting_started", label: "Getting started", signedIn: true },
  { key: "owned", label: "My projects", signedIn: true },
  { key: "liked", label: "Liked", signedIn: true },
  { key: "featured", label: "Featured" },
  { key: "all", label: "Molecule library" },
];
// Opened from the Getting started page
const PARENT_TAB = { faq: "getting_started" };

/**
 * The lists on the projects page: a column on the left, or a row that scrolls
 * sideways on a phone.
 * @prop {string} current - Key of the one that's open
 * @prop {boolean} signedIn - Whether to include the user's own lists
 * @prop {boolean} isNewUser - Draws attention to Getting started
 * @prop {boolean} hasPullRequests - Marks My projects
 */
export default function ProjectTabs({
  current,
  onSelect,
  signedIn,
  isNewUser,
  hasPullRequests,
}) {
  const row = useRef(null);
  const open = (signedIn && PARENT_TAB[current]) || current;

  useEffect(() => {
    const tab = row.current.querySelector("[aria-current]");
    if (!tab) return;
    row.current.scrollLeft =
      tab.offsetLeft - (row.current.clientWidth - tab.offsetWidth) / 2;
  }, [open, signedIn]);

  return (
    <nav ref={row} className="project-tabs" aria-label="Project lists">
      {TABS.filter((tab) => signedIn || !tab.signedIn).map(({ key, label }) => (
        <button
          key={key}
          type="button"
          className={
            isNewUser && key === "getting_started" && open !== key
              ? "project-tab project-tab-highlight"
              : "project-tab"
          }
          aria-current={open === key ? "page" : undefined}
          onClick={() => onSelect(key)}
        >
          {label}
          {key === "owned" && hasPullRequests && (
            <span
              className="pr-dot"
              role="img"
              aria-label="You have pull requests"
              title="You have pull requests"
            />
          )}
        </button>
      ))}
    </nav>
  );
}
