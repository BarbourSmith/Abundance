import React, { useState } from "react";
import MenuIcon from "../icons/MenuIcons.jsx";

import "../../styles/PullRequestNotice.css";

const STORE = "abundance-dismissed-pull-requests";

function dismissedIn(key) {
  try {
    return JSON.parse(localStorage.getItem(STORE))?.[key] ?? [];
  } catch {
    return [];
  }
}

function dismiss(key, numbers) {
  try {
    const all = JSON.parse(localStorage.getItem(STORE)) ?? {};
    localStorage.setItem(STORE, JSON.stringify({ ...all, [key]: numbers }));
  } catch {
    // Without storage, it stays away until the project is opened again
  }
}

/**
 * Says in the top bar that others sent changes to the open project. Once
 * dismissed it stays away, until someone sends another.
 * @prop {string} project - "owner/name"
 * @prop {{number: number, by: string, title: string}[]} requests
 * @prop {function} onReview
 */
export default function PullRequestNotice({ project, requests, onReview }) {
  const [closed, setClosed] = useState({ project, numbers: [] });
  const dismissed = [
    ...dismissedIn(project),
    ...(closed.project === project ? closed.numbers : []),
  ];
  const fresh = requests.filter(({ number }) => !dismissed.includes(number));
  if (!fresh.length) return null;

  const text =
    fresh.length === 1
      ? `${fresh[0].by} sent a pull request`
      : `${fresh.length} open pull requests`;
  return (
    <div className="top-bar-notice pull-request-notice" role="status">
      <MenuIcon name="pullRequest" size={16} />
      <span title={fresh.map(({ title }) => title).join("\n")}>{text}</span>
      <button type="button" onClick={onReview}>
        Review
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={() => {
          const numbers = requests.map(({ number }) => number);
          dismiss(project, numbers);
          setClosed({ project, numbers });
        }}
      >
        ×
      </button>
    </div>
  );
}
