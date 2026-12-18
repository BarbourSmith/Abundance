import "../../styles/ForkStatusRow.css";

/**
 * A forked project's standing against its parent, the way GitHub shows it: the
 * parent's name with a fork icon, commits behind and ahead as arrow counts, and
 * Sync and Open pull request buttons while they apply.
 */

const iconProps = {
  width: 14,
  height: 14,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
};

const ForkIcon = () => (
  <svg {...iconProps}>
    <circle cx="4" cy="3" r="1.6" />
    <circle cx="12" cy="3" r="1.6" />
    <circle cx="8" cy="13" r="1.6" />
    <path d="M4 4.6v1.4a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V4.6M8 8v3.4" />
  </svg>
);

const BehindIcon = () => (
  <svg {...iconProps}>
    <path d="M8 2.5v11M3.5 9 8 13.5 12.5 9" />
  </svg>
);

const AheadIcon = () => (
  <svg {...iconProps}>
    <path d="M8 13.5v-11M3.5 7 8 2.5 12.5 7" />
  </svg>
);

const CheckIcon = () => (
  <svg {...iconProps}>
    <path d="M3 8.5 6.5 12 13 4.5" />
  </svg>
);

const SyncIcon = () => (
  <svg {...iconProps}>
    <path d="M13 6.5A5 5 0 0 0 3.8 4.6M3 9.5a5 5 0 0 0 9.2 1.9" />
    <path d="M3.5 2v3h3M12.5 14v-3h-3" />
  </svg>
);

const PullRequestIcon = () => (
  <svg {...iconProps}>
    <circle cx="4" cy="3.5" r="1.6" />
    <circle cx="4" cy="12.5" r="1.6" />
    <circle cx="12" cy="12.5" r="1.6" />
    <path d="M4 5.1v5.8M12 10.9V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6" />
  </svg>
);

const commits = (n) => (n === 1 ? "1 commit" : `${n} commits`);

export default function ForkStatusRow({
  parentName,
  status,
  error,
  busy,
  onSync,
  onOpenPullRequest,
}) {
  let counts;
  if (error) {
    counts = <span className="fork-status__note">Couldn&apos;t check</span>;
  } else if (!status) {
    counts = <span className="fork-status__note">Checking…</span>;
  } else if (status.behindBy === 0 && status.aheadBy === 0) {
    counts = (
      <span
        className="fork-status__count"
        title={`Up to date with ${parentName}`}
      >
        <CheckIcon />
        Up to date
      </span>
    );
  } else {
    counts = (
      <>
        {status.behindBy > 0 && (
          <span
            className="fork-status__count"
            title={`${commits(status.behindBy)} behind ${parentName}`}
            aria-label={`${commits(status.behindBy)} behind`}
          >
            <BehindIcon />
            {status.behindBy}
          </span>
        )}
        {status.aheadBy > 0 && (
          <span
            className="fork-status__count"
            title={`${commits(status.aheadBy)} ahead of ${parentName}`}
            aria-label={`${commits(status.aheadBy)} ahead`}
          >
            <AheadIcon />
            {status.aheadBy}
          </span>
        )}
      </>
    );
  }

  const canSync = status?.behindBy > 0 && status.canPush;
  const canOpenPullRequest = status?.aheadBy > 0;

  return (
    <div className="fork-status">
      <div className="fork-status__line">
        <span
          className="fork-status__parent"
          title={`Forked from ${parentName}`}
        >
          <ForkIcon />
          <span className="fork-status__name">{parentName}</span>
        </span>
        <span className="fork-status__counts">{counts}</span>
      </div>
      {(canSync || canOpenPullRequest) && (
        <div className="fork-status__actions">
          {canSync && (
            <button
              type="button"
              className="scp-action fork-status__button"
              title={`Bring the latest changes from ${parentName} into this project`}
              disabled={busy}
              onClick={onSync}
            >
              <SyncIcon />
              {busy ? "Syncing…" : "Sync"}
            </button>
          )}
          {canOpenPullRequest && (
            <button
              type="button"
              className="scp-action fork-status__button"
              title={`Compare this project with ${parentName}`}
              disabled={busy}
              onClick={onOpenPullRequest}
            >
              <PullRequestIcon />
              Pull request
            </button>
          )}
        </div>
      )}
    </div>
  );
}
