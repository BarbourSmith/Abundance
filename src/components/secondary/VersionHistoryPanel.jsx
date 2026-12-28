import React, { useMemo, useState } from "react";
import {
  describeVersion,
  groupVersions,
  versionName,
} from "../../js/projectVersions.js";
import { COMPARISON_PARTS } from "../../js/versionComparison.js";
import MenuIcon from "../icons/MenuIcons.jsx";
import BarMenu from "./BarMenu.jsx";

import "../../styles/HistoryMode.css";

const timeOfDay = (date) =>
  new Date(date).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

const fullDate = (date) =>
  new Date(date).toLocaleString(undefined, {
    dateStyle: "long",
    timeStyle: "short",
  });

/**
 * One version in the list. Choosing it shows it, or when comparing, checks or
 * unchecks it as one of the two versions to compare.
 */
function VersionRow({ version, isCurrent, comparing, side, selected, onPick }) {
  const { kind, title } = version.unsaved
    ? { kind: "unsaved", title: "Unsaved changes" }
    : describeVersion(version);
  return (
    <button
      type="button"
      className={`version-row${selected ? " is-selected" : ""}`}
      {...(comparing
        ? { role: "checkbox", "aria-checked": selected }
        : { "aria-current": selected ? "true" : undefined })}
      onClick={() => onPick(version.id)}
    >
      {comparing && <span className="version-check" aria-hidden="true" />}
      <span className="version-row-text">
        <span className="version-row-title" title={title}>
          {title}
        </span>
        <span className="version-row-meta">
          {version.unsaved ? "Only in the editor" : timeOfDay(version.date)}
          {isCurrent && <span className="version-badge">Current</span>}
          {kind === "ai" && <span className="version-badge is-quiet">AI</span>}
          {kind === "named" && (
            <span className="version-badge is-quiet">Named</span>
          )}
          {side && <span className="version-badge is-quiet">{side}</span>}
        </span>
      </span>
    </button>
  );
}

/** Auto saves in a row, folded away unless asked for or one is selected. */
function AutoSaves({ versions, hasSelected, renderRow }) {
  const [chosen, setChosen] = useState(null);
  const open = chosen ?? hasSelected;
  return (
    <>
      <button
        type="button"
        className="version-fold"
        aria-expanded={open}
        onClick={() => setChosen(!open)}
      >
        {versions.length} auto saves
      </button>
      {open && (
        <div className="version-fold-rows">{versions.map(renderRow)}</div>
      )}
    </>
  );
}

/** The version being looked at, in full. */
function VersionDetails({ version, isCurrent, onRevert }) {
  if (version.unsaved) {
    return (
      <p className="version-details-message">
        These changes are in the editor but haven't been saved yet.
      </p>
    );
  }
  const { kind, title } = describeVersion(version);
  return (
    <div className="version-details">
      <div>
        <p className="version-details-date">{fullDate(version.date)}</p>
        <p className="version-details-message">{title}</p>
        {version.author && (
          <p className="version-details-author">
            By {version.author}
            {kind === "ai" && "'s AI agent"}
          </p>
        )}
        {isCurrent && (
          <p className="version-details-author">This is the current version.</p>
        )}
      </div>
      {onRevert && !isCurrent && (
        <button
          type="button"
          className="abundance-button abundance-button-primary"
          onClick={() => onRevert(version)}
        >
          Revert to This Version
        </button>
      )}
    </div>
  );
}

/** What is compared, and which parts of the comparison to show. */
function ComparisonDetails({ from, to, shown, onShownChange }) {
  return (
    <>
      <p className="version-details-message">
        From <strong>{from}</strong> to <strong>{to}</strong>
      </p>
      <div className="version-parts">
        {COMPARISON_PARTS.map(({ key, label, color }) => (
          <label key={key} className="version-part">
            <input
              type="checkbox"
              checked={shown[key]}
              onChange={(e) =>
                onShownChange({ ...shown, [key]: e.target.checked })
              }
            />
            <span
              className="version-swatch"
              style={{ backgroundColor: color }}
              aria-hidden="true"
            />
            {label}
          </label>
        ))}
      </div>
    </>
  );
}

/**
 * The version history: the project's versions, newest first, to look at one
 * or compare two. HistoryMode shows the model beside it.
 *
 * @prop {object[]} versions - Newest first. One with `unsaved` set stands for
 *   the editor's unsaved changes.
 * @prop {"view"|"compare"} mode
 * @prop {string[]} selectedIds - The version viewed, or those checked to compare
 * @prop {{text: string, isError?: boolean}|null} status - What's going on
 * @prop {Function} [onRevert] - Given when the user may revert the project
 * @prop {{name: string, items: Function, busy: string|null}|null} [branchMenu]
 *   The branch shown and a menu of things to do with branches (see BarMenu),
 *   or null to leave branches out
 * @prop {string[]} [otherBranches] - Branches this one can be compared with
 * @prop {string|null} [otherBranch] - The one it's compared with, if any, in
 *   place of two of its own versions
 * @prop {{base: string, head: string}|null} [branchSides] - The branches
 *   compared, once known: what `head` changed from `base`
 * @prop {Function} [onPullRequest] - Given when the user may propose merging
 *   `head` into `base`
 */
export default function VersionHistoryPanel({
  versions,
  mode,
  onModeChange,
  selectedIds,
  onPick,
  status,
  shown,
  onShownChange,
  onRevert,
  listing, // "loading", "ready" or "failed"
  listError,
  hasMore,
  onLoadMore,
  backLabel,
  onBack,
  branchMenu = null,
  otherBranches = [],
  otherBranch = null,
  onOtherBranchChange,
  branchSides = null,
  onPullRequest,
}) {
  const comparing = mode === "compare";
  const comparingBranches = comparing && otherBranch !== null;
  const currentId = versions[0]?.id;
  const [unsaved] = versions.filter((version) => version.unsaved);
  const days = useMemo(
    () =>
      groupVersions(
        versions.filter((version) => !version.unsaved),
        { currentId },
      ),
    [versions, currentId],
  );
  // Newest first, so the first one checked in the list is the newer one
  const selected = versions.filter(({ id }) => selectedIds.includes(id));
  const [newer, older] = selected;

  const renderRow = (version) => (
    <VersionRow
      key={version.id}
      version={version}
      isCurrent={version.id === currentId && !version.unsaved}
      comparing={comparing}
      side={
        comparing && selected.length === 2
          ? { [newer.id]: "Newer", [older.id]: "Older" }[version.id]
          : undefined
      }
      selected={selectedIds.includes(version.id)}
      onPick={onPick}
    />
  );

  return (
    <aside className="version-panel" aria-label="Version history">
      <header className="version-panel-header">
        <h2>Version History</h2>
        <button type="button" className="version-back" onClick={onBack}>
          {backLabel}
        </button>
      </header>
      <div className="version-controls">
        <div className="version-modes" role="group" aria-label="What to show">
          <button
            type="button"
            aria-pressed={!comparing}
            onClick={() => onModeChange("view")}
          >
            View
          </button>
          <button
            type="button"
            aria-pressed={comparing}
            disabled={versions.length < 2 && otherBranches.length === 0}
            title={
              versions.length < 2 &&
              otherBranches.length === 0 &&
              listing === "ready"
                ? "There's only one version to look at"
                : undefined
            }
            onClick={() => onModeChange("compare")}
          >
            Compare
          </button>
        </div>
        {branchMenu && (
          <BarMenu
            label={`Branch: ${branchMenu.name}`}
            className="version-branch-button"
            items={branchMenu.items}
          >
            <MenuIcon name="branch" size={14} />
            <span>{branchMenu.busy ?? branchMenu.name}</span>
          </BarMenu>
        )}
      </div>
      {comparing && otherBranches.length > 0 && (
        <label className="version-compare-with">
          Compare
          <select
            value={otherBranch ?? ""}
            onChange={(e) => onOtherBranchChange(e.target.value || null)}
          >
            <option value="">two versions of this branch</option>
            {otherBranches.map((name) => (
              <option key={name} value={name}>
                this branch with {name}
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="version-list">
        {comparingBranches && (
          <p className="version-list-note">
            The newest version of each branch is compared.
          </p>
        )}
        {!comparingBranches && unsaved && renderRow(unsaved)}
        {(comparingBranches ? [] : days).map(({ heading, entries }) => (
          <section
            key={`${heading}-${entries[0].version?.id ?? entries[0].autoSaves[0].id}`}
          >
            <h3>{heading}</h3>
            {entries.map((entry) =>
              entry.version ? (
                renderRow(entry.version)
              ) : (
                <AutoSaves
                  key={entry.autoSaves[0].id}
                  versions={entry.autoSaves}
                  hasSelected={entry.autoSaves.some(({ id }) =>
                    selectedIds.includes(id),
                  )}
                  renderRow={renderRow}
                />
              ),
            )}
          </section>
        ))}
        {listing === "loading" && (
          <p className="version-list-note">Loading versions…</p>
        )}
        {listing === "failed" && (
          <p className="version-list-note is-error">
            Couldn't load the versions: {listError}
          </p>
        )}
        {listing === "ready" && versions.length === 0 && (
          <p className="version-list-note">
            This project hasn't been saved yet.
          </p>
        )}
        {(hasMore || listing === "failed") &&
          listing !== "loading" &&
          !comparingBranches && (
            <button type="button" className="version-more" onClick={onLoadMore}>
              {listing === "failed" ? "Try Again" : "Show Older Versions"}
            </button>
          )}
      </div>

      <footer className="version-footer">
        {comparing &&
          !comparingBranches &&
          selected.length < 2 &&
          listing !== "loading" && (
            <p className="version-details-message">
              Check two versions to see what changed between them.
            </p>
          )}
        {comparing && !comparingBranches && selected.length === 2 && (
          <ComparisonDetails
            from={versionName(older)}
            to={versionName(newer)}
            {...{ shown, onShownChange }}
          />
        )}
        {comparingBranches && branchSides && (
          <>
            <ComparisonDetails
              from={branchSides.base}
              to={branchSides.head}
              {...{ shown, onShownChange }}
            />
            {onPullRequest && (
              <button
                type="button"
                className="abundance-button abundance-button-primary version-pull-request"
                title={`Propose merging ${branchSides.head} into ${branchSides.base}`}
                onClick={onPullRequest}
              >
                Open Pull Request
              </button>
            )}
          </>
        )}
        {!comparing && selected[0] && (
          <VersionDetails
            version={selected[0]}
            isCurrent={selected[0].id === currentId}
            onRevert={onRevert}
          />
        )}
        <p
          role="status"
          className={`version-status${status?.isError ? " is-error" : ""}`}
        >
          {status?.text}
        </p>
      </footer>
    </aside>
  );
}
