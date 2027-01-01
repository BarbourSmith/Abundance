import React, { useEffect, useId, useRef, useState } from "react";
import HighlightRow from "./HighlightRow.jsx";
import { nameChanges } from "../../js/atomChanges.js";
import { timeAgo } from "../../js/collaboration.js";
import { describeConflictValue } from "../../js/projectMerge.js";
import { COMPARISON_PARTS } from "../../js/versionComparison.js";

const things = (count) => (count === 1 ? "1 thing" : `${count} things`);

/** How to talk about a copy and its original, or a branch and the main one. */
const wordsFor = (fork) => {
  const { isBranch, branch, parentBranch, parentOwner, parentRepo } = fork;
  return isBranch
    ? {
        title: `Compared with ${parentBranch}`,
        about: `You're on the ${branch} branch`,
        failed: `Couldn't compare it with ${parentBranch}`,
        them: parentBranch,
        newer: `${parentBranch} has a newer version`,
        unchanged: `This branch has nothing new for ${parentBranch}`,
        changed: (count) => `This branch changed ${things(count)}`,
        ownNewer: "This branch has a newer version",
        back: "This branch's changes",
        preview: "The model shows this branch as it would be with these.",
        both: (names) =>
          `This branch also changed ${names}. You choose which to keep when you get them.`,
        getAll: "Get these changes",
        adds: "This adds them to this branch. You can go back in Version history.",
      }
    : {
        title: "Compared with the original",
        about: `Copied from ${parentRepo} by ${parentOwner}`,
        failed: "Couldn't compare it with the original",
        them: parentOwner,
        newer: `${parentOwner} saved a newer version`,
        unchanged: "You haven't changed anything yet",
        changed: (count) => `You changed ${things(count)}`,
        ownNewer: "You saved a newer version",
        back: "Your changes",
        preview: "The model shows your copy as it would be with these.",
        both: (names) =>
          `You also changed ${names}. You choose which to keep when you get them.`,
        getAll: "Get their changes",
        adds: "This adds them to your copy. You can go back in Version history.",
      };
};

/**
 * What the sides of a conflict are called: `main` is the project being merged
 * into, `head` the changes.
 */
const conflictSides = (project, request, mine) => {
  const branches = request
    ? request.isFromBranch && { main: project.branch, head: request.headBranch }
    : project.fork.isBranch && {
        main: project.fork.parentBranch,
        head: project.fork.branch,
      };
  if (branches) return { who: "Both branches", ...branches };
  const them = request ? request.by : project.fork.parentOwner;
  return mine === "main"
    ? { who: "You both", main: "Mine", head: them }
    : { who: "You both", main: them, head: "Mine" };
};

const SYMBOLS = {
  added: ["+", "New"],
  changed: ["•", "Changed"],
  removed: ["−", "Gone"],
};

/** What changed, one row each. Pointing at one shows it in the model. */
function ChangeList({ changes, onPoint }) {
  if (changes.length === 0) {
    return <p className="collab-quiet">Nothing that changes the design.</p>;
  }
  return (
    <ul className="collab-changes">
      {changes.map((change) => {
        const [symbol, meaning] = SYMBOLS[change.state];
        return (
          <li key={`${change.state} ${change.id}`}>
            <HighlightRow
              className="collab-change"
              tabIndex={0}
              onHighlight={(on) => onPoint(on ? change : null)}
            >
              <span className={`collab-symbol is-${change.state}`}>
                <span aria-hidden="true">{symbol}</span>
                <span className="collab-hidden">{meaning}</span>
              </span>
              <span>
                <span className="collab-change-name">{change.name}</span>
                <span className="collab-quiet">{change.detail}</span>
              </span>
            </HighlightRow>
          </li>
        );
      })}
    </ul>
  );
}

/** Which version to keep of what both sides changed, one at a time. */
function Conflicts({ question, sides }) {
  const [choices, setChoices] = useState({});
  const { conflicts, mine, answer } = question;
  const index = conflicts.findIndex(({ id }) => !choices[id]);
  const conflict = conflicts[index];
  if (!conflict) return null;
  const theirs = mine === "main" ? "head" : "main";

  const keep = (side) => {
    const next = { ...choices, [conflict.id]: side };
    setChoices(next);
    if (index === conflicts.length - 1) answer(next);
  };

  return (
    <div className="collab-question" role="group" aria-label="Which to keep">
      <strong>
        {sides.who} changed {conflict.label || "the project"}
        {conflicts.length > 1 && ` (${index + 1} of ${conflicts.length})`}
      </strong>
      <p className="collab-quiet">Which do you want to keep?</p>
      <div className="collab-buttons">
        <button type="button" onClick={() => keep(mine)}>
          {sides[mine]}: {describeConflictValue(conflict[mine])}
        </button>
        <button type="button" onClick={() => keep(theirs)}>
          {sides[theirs]}: {describeConflictValue(conflict[theirs])}
        </button>
      </div>
      <button
        type="button"
        className="collab-link-button"
        onClick={() => answer(null)}
      >
        Cancel
      </button>
    </div>
  );
}

function ShareLink({ url }) {
  const [copied, setCopied] = useState(false);
  const field = useRef(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // Not allowed to use the clipboard: leave it selected, ready to copy
      field.current?.select();
    }
  };
  return (
    <>
      <input
        ref={field}
        className="collab-field"
        aria-label="Link to your project"
        readOnly
        value={url}
        onFocus={(event) => event.target.select()}
      />
      <button type="button" className="is-main is-wide" onClick={copy}>
        <span aria-live="polite">{copied ? "Link copied" : "Copy link"}</span>
      </button>
    </>
  );
}

const copiesMade = (copies) =>
  copies === 0
    ? "Nobody has made a copy yet."
    : copies === 1
      ? "1 person has made a copy."
      : `${copies} people have made a copy.`;

/** A question with room for an answer, and what to do with it. */
function TextForm({
  label,
  action,
  busyAction,
  required = false,
  busy,
  note,
  onCancel,
  onSubmit,
}) {
  const [text, setText] = useState("");
  const id = useId();
  const form = useRef(null);
  // Opens at the end of the panel, where its buttons could be out of view
  useEffect(() => {
    form.current.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <form
      ref={form}
      className="collab-section"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(text);
      }}
    >
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        className="collab-field"
        autoFocus
        rows={3}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="collab-buttons">
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="is-main"
          disabled={busy || (required && !text.trim())}
        >
          {busy ? busyAction : action}
        </button>
      </div>
      {note && <p className="collab-quiet">{note}</p>}
    </form>
  );
}

/** What became of the changes sent to the original. */
function Sent({ sent, owner, busy, onTakeBack }) {
  return (
    <section className="collab-section">
      <h3>Sent to {owner}</h3>
      <p className="collab-quiet">{sent.description || sent.title}</p>
      <ol className="collab-steps">
        <li className="is-done">Sent {timeAgo(sent.date)}</li>
        <li className="is-now">Waiting for a reply</li>
        <li>Accepted</li>
      </ol>
      <p className="collab-quiet">
        Anything you change and save now is added to it.
      </p>
      <div className="collab-buttons">
        <a href={sent.url} target="_blank" rel="noreferrer">
          See on GitHub
        </a>
        <button type="button" disabled={!!busy} onClick={onTakeBack}>
          {busy === "take-back" ? "Taking it back…" : "Take it back"}
        </button>
      </div>
    </section>
  );
}

/** The open pull request from a branch to the main one. */
function BranchRequest({ sent, fork, busy, onReview, onClose }) {
  return (
    <section className="collab-section">
      <h3>Pull request into {fork.parentBranch}</h3>
      <p className="collab-quiet">
        {sent.description || sent.title}, {timeAgo(sent.date)}.{" "}
        <a href={sent.url} target="_blank" rel="noreferrer">
          See on GitHub
        </a>
      </p>
      <p className="collab-quiet">
        Anything you save on {fork.branch} is added to it until it's merged.
      </p>
      <div className="collab-buttons">
        <button type="button" disabled={!!busy} onClick={onClose}>
          {busy === "take-back" ? "Closing it…" : "Close it"}
        </button>
        <button
          type="button"
          className="is-main"
          disabled={!!busy}
          onClick={onReview}
        >
          Merge…
        </button>
      </div>
    </section>
  );
}

/** How a copy differs from its original, or a branch from main, both ways. */
function CopyView({
  fork,
  busy,
  question,
  note,
  onPoint,
  onSeeTheirs,
  onReview,
  otherView,
  actions,
}) {
  const [writing, setWriting] = useState(false);
  const { isBranch } = fork;
  const waiting = fork.sent?.state === "waiting";
  // Once sent, so that taking it back doesn't open the form again
  useEffect(() => {
    if (waiting) setWriting(false);
  }, [waiting]);
  const owner = fork.parentOwner;
  const words = wordsFor(fork);
  const heading = (
    <>
      <h2>{words.title}</h2>
      <p className="collab-quiet">{words.about}</p>
      {otherView}
      {note}
    </>
  );
  if (fork.error) {
    return (
      <>
        {heading}
        <p className="collab-status is-error">
          {words.failed}: {fork.error}
        </p>
      </>
    );
  }
  const { changes } = fork.mine;
  const { sent } = fork;
  const theirs = fork.theirs?.changes ?? [];
  // Said until there's something new to send
  const outcome = isBranch
    ? null
    : !waiting && sent?.headSha === fork.headSha && sent.state === "closed"
      ? `${owner} didn't take the changes you sent.`
      : sent?.state === "accepted" && !fork.isAhead
        ? `${owner} accepted the changes you sent.`
        : null;
  // Merging a branch leaves it behind by a commit that changes nothing
  const showsTheirs = fork.isBehind && !(isBranch && theirs.length === 0);
  return (
    <>
      {heading}
      {outcome && <p className="collab-note">{outcome}</p>}
      {showsTheirs && (
        <section className="collab-section">
          <h3>
            {theirs.length > 0
              ? `${words.them} changed ${things(theirs.length)} since`
              : words.newer}
          </h3>
          {theirs.length > 0 && (
            <p className="collab-quiet">{nameChanges(theirs)}</p>
          )}
          {!question && (
            <div className={theirs.length > 0 ? "collab-buttons" : undefined}>
              {theirs.length > 0 && (
                <button type="button" disabled={!!busy} onClick={onSeeTheirs}>
                  See them
                </button>
              )}
              <button
                type="button"
                className={theirs.length > 0 ? undefined : "is-wide"}
                disabled={!!busy}
                onClick={actions.getTheirs}
              >
                {busy === "get" ? "Getting them…" : "Get them"}
              </button>
            </div>
          )}
        </section>
      )}
      {question}
      <section className="collab-section">
        <h3>
          {!fork.isAhead
            ? words.unchanged
            : changes.length > 0
              ? words.changed(changes.length)
              : words.ownNewer}
        </h3>
        {fork.isAhead && <ChangeList changes={changes} onPoint={onPoint} />}
      </section>
      {waiting && isBranch ? (
        <BranchRequest
          {...{ sent, fork, busy, onReview }}
          onClose={actions.takeBack}
        />
      ) : waiting ? (
        <Sent
          sent={sent}
          owner={owner}
          busy={busy}
          onTakeBack={actions.takeBack}
        />
      ) : writing ? (
        <TextForm
          {...(isBranch
            ? {
                label: "What did you change? (optional)",
                action: "Open",
                busyAction: "Opening…",
                note: `You can look at it once more before it's merged into ${fork.parentBranch}.${
                  showsTheirs
                    ? ` This branch gets what's new on ${fork.parentBranch} first.`
                    : ""
                }`,
              }
            : {
                label: "What did you change, and why?",
                action: "Send",
                busyAction: "Sending…",
                required: true,
                note: `This opens a pull request on GitHub. ${owner} decides whether to use it.${
                  fork.isBehind ? " Your copy gets their changes first." : ""
                }`,
              })}
          busy={!!busy}
          onCancel={() => setWriting(false)}
          onSubmit={actions.send}
        />
      ) : (
        fork.isAhead && (
          <div className="collab-foot">
            <button
              type="button"
              className="is-main is-wide"
              disabled={!!busy}
              onClick={() => setWriting(true)}
            >
              {isBranch
                ? `Open a pull request into ${fork.parentBranch}`
                : "Send my changes"}
            </button>
          </div>
        )
      )}
    </>
  );
}

/** What the owner of the original changed since, before taking it. */
function TheirsView({ fork, busy, question, onPoint, onBack, actions }) {
  const { changes, both } = fork.theirs;
  const words = wordsFor(fork);
  return (
    <>
      <h2>What {words.them} changed</h2>
      <button
        type="button"
        className="collab-link-button is-back"
        disabled={!!busy}
        onClick={onBack}
      >
        ‹ {words.back}
      </button>
      <p className="collab-quiet">{words.preview}</p>
      <section className="collab-section">
        <h3>
          {`${things(changes.length)} ${
            changes.length === 1 ? "changes" : "change"
          }`}
        </h3>
        <ChangeList changes={changes} onPoint={onPoint} />
        {both.length > 0 && !question && (
          <p className="collab-quiet">{words.both(both.join(", "))}</p>
        )}
      </section>
      {question ?? (
        <div className="collab-foot">
          <button
            type="button"
            className="is-main is-wide"
            disabled={!!busy}
            onClick={actions.getTheirs}
          >
            {busy === "get" ? "Getting them…" : words.getAll}
          </button>
          <p className="collab-quiet">{words.adds}</p>
        </div>
      )}
    </>
  );
}

/** One set of changes someone sent, or from a branch of the project. */
function RequestView({
  request,
  mainBranch,
  comparison,
  busy,
  question,
  onPoint,
  onBack,
  actions,
}) {
  const [declining, setDeclining] = useState(false);
  const count = comparison?.changes.length;
  const { isFromBranch } = request;
  return (
    <>
      <h2>{request.title}</h2>
      <button
        type="button"
        className="collab-link-button is-back"
        disabled={!!busy}
        onClick={onBack}
      >
        ‹ All changes
      </button>
      <p className="collab-quiet">
        From {isFromBranch ? `the ${request.headBranch} branch` : request.by},{" "}
        {timeAgo(request.date)}
      </p>
      {request.description && (
        <p className="collab-text">{request.description}</p>
      )}
      <section className="collab-section">
        <h3>
          {comparison
            ? `${things(count)} ${count === 1 ? "changes" : "change"}`
            : "Looking at what changes…"}
        </h3>
        {comparison && (
          <ChangeList changes={comparison.changes} onPoint={onPoint} />
        )}
      </section>
      {question ??
        (declining ? (
          <TextForm
            label={`Tell ${request.by} why (optional)`}
            action="Decline"
            busyAction="Declining…"
            busy={!!busy}
            onCancel={() => setDeclining(false)}
            onSubmit={actions.decline}
          />
        ) : (
          <div className="collab-foot">
            <div className="collab-buttons">
              <button
                type="button"
                disabled={!!busy}
                onClick={() =>
                  isFromBranch ? actions.decline("") : setDeclining(true)
                }
              >
                {!isFromBranch
                  ? "Decline"
                  : busy === "decline"
                    ? "Closing it…"
                    : "Close it"}
              </button>
              <button
                type="button"
                className="is-main"
                // Only what can be seen gets accepted
                disabled={!!busy || !comparison}
                onClick={actions.accept}
              >
                {isFromBranch
                  ? busy === "accept"
                    ? "Merging…"
                    : `Merge into ${mainBranch}`
                  : busy === "accept"
                    ? "Accepting…"
                    : "Accept"}
              </button>
            </div>
            <p className="collab-quiet">
              {isFromBranch
                ? `Merging adds these to ${mainBranch}, which is what others see.`
                : "Accepting adds these to your project."}{" "}
              You can go back in Version history.
            </p>
          </div>
        ))}
    </>
  );
}

function Requests({ requests, onOpen }) {
  return requests.map((request) => (
    <button
      key={request.number}
      type="button"
      className="collab-request"
      onClick={() => onOpen(request.number)}
    >
      <strong>{request.title}</strong>
      <span className="collab-quiet">
        {request.isFromBranch ? request.headBranch : request.by},{" "}
        {timeAgo(request.date)}
      </span>
    </button>
  ));
}

/** Pull requests in the order they're shown, each kind under its heading. */
function groupRequests(requests) {
  const sent = requests.filter(({ isFromBranch }) => !isFromBranch);
  const fromBranches = requests.filter(({ isFromBranch }) => isFromBranch);
  const people = new Set(sent.map(({ by }) => by)).size;
  return [
    {
      heading: `${people === 1 ? "1 person" : `${people} people`} sent you changes`,
      requests: sent,
    },
    { heading: "From your branches", requests: fromBranches },
  ].filter((group) => group.requests.length > 0);
}

const RequestSections = ({ groups, onOpen }) =>
  groups.map(({ heading, requests }) => (
    <section key={heading} className="collab-section">
      <h3>{heading}</h3>
      <Requests requests={requests} onOpen={onOpen} />
    </section>
  ));

/** A project that isn't a copy, or that has been sent changes. */
function OwnerView({ requests, copies, shareUrl, note, onOpen }) {
  const [first, ...others] = groupRequests(requests);
  if (first) {
    return (
      <>
        <h2>{first.heading}</h2>
        {note}
        <Requests requests={first.requests} onOpen={onOpen} />
        <RequestSections groups={others} onOpen={onOpen} />
        <section className="collab-section">
          <h3>Invite more people</h3>
          <p className="collab-quiet">{copiesMade(copies)}</p>
          <ShareLink url={shareUrl} />
        </section>
      </>
    );
  }
  return (
    <>
      <h2>Build it with others</h2>
      {note}
      <p className="collab-text">
        Share your project. Anyone can make a copy, change it and send you their
        changes. You choose what to keep.
      </p>
      <section className="collab-section">
        <p className="collab-quiet">{copiesMade(copies)}</p>
        <ShareLink url={shareUrl} />
      </section>
    </>
  );
}

/**
 * Which parts of the comparison the 3D view shows. While it shows an atom
 * instead, `onBack` is given, which brings the comparison back.
 */
export function ComparisonKey({ shown, onShownChange, onBack }) {
  if (onBack) {
    return (
      <div className="collab-key">
        <button type="button" onClick={onBack}>
          Back to the comparison
        </button>
      </div>
    );
  }
  return (
    <div className="collab-key" role="group" aria-label="Show in the model">
      {COMPARISON_PARTS.map(({ key, label, color }) => (
        <label key={key}>
          <input
            type="checkbox"
            checked={shown[key]}
            onChange={(event) =>
              onShownChange({ ...shown, [key]: event.target.checked })
            }
          />
          <span style={{ backgroundColor: color }} aria-hidden="true" />
          {key === "unchanged" ? "Same" : label}
        </label>
      ))}
    </div>
  );
}

/**
 * The Collaborate page's panel: how a copy compares with its original, or a
 * branch with the main one, the changes others sent, or how to get some.
 *
 * @prop {object|null} project - From loadCollaboration, once loaded
 * @prop {object|null} request - The set of changes that is open
 * @prop {boolean} seesTheirs - Whether the original's changes are open
 * @prop {object|null} comparison - What that would change, once known
 * @prop {string|null} busy - What is being done: "get", "send", "take-back",
 *   "accept" or "decline"
 * @prop {object|null} question - What both sides changed, to choose from
 * @prop {string|null} note - What was just done
 * @prop {{text: string, isError?: boolean}|null} status - What's going on
 * @prop {(change: object|null) => void} onPoint
 * @prop {(withOriginal: boolean) => void} onCompareWith - Compares the branch
 *   of a copy with the copy's original, or with its main branch again
 */
export default function CollaboratePanel({
  project,
  request,
  seesTheirs,
  comparison,
  busy,
  question,
  note,
  status,
  shareUrl,
  onPoint,
  onOpen,
  onCompareWith,
  actions,
}) {
  const conflicts = question && (
    <Conflicts
      question={question}
      sides={conflictSides(project, request, question.mine)}
    />
  );
  const noteLine = note && (
    <p className="collab-note" role="status">
      {note}
    </p>
  );
  const fork = project?.fork;
  // The branch's own pull request is shown with its changes
  const listed = (project?.requests ?? []).filter(
    ({ number }) =>
      !(
        fork?.isBranch &&
        fork.sent?.state === "waiting" &&
        fork.sent.number === number
      ),
  );
  const otherView = project?.openBranch && project.isCopy && (
    <button
      type="button"
      className="collab-link-button is-back"
      disabled={!!busy}
      onClick={() => onCompareWith(!!fork.isBranch)}
    >
      Compare with {fork.isBranch ? "the original" : project.branch} instead
    </button>
  );
  const statusLine = useRef(null);
  useEffect(() => {
    if (status?.isError)
      statusLine.current.scrollIntoView({ block: "nearest" });
  }, [status]);

  return (
    <aside className="collab-panel" aria-label="Collaborate">
      {request ? (
        <RequestView
          key={request.number}
          {...{ request, comparison, busy, onPoint, actions }}
          mainBranch={project.branch}
          question={conflicts}
          onBack={() => onOpen(null)}
        />
      ) : seesTheirs ? (
        <TheirsView
          fork={fork}
          {...{ busy, onPoint, actions }}
          question={conflicts}
          onBack={() => onOpen(null)}
        />
      ) : fork ? (
        <>
          <CopyView
            {...{ fork, busy, otherView, onPoint, actions }}
            onReview={() => onOpen(fork.sent.number)}
            onSeeTheirs={() => onOpen("theirs")}
            question={conflicts}
            note={noteLine}
          />
          <RequestSections groups={groupRequests(listed)} onOpen={onOpen} />
        </>
      ) : project ? (
        <OwnerView
          requests={project.requests}
          copies={project.copies}
          {...{ shareUrl, onOpen }}
          note={noteLine}
        />
      ) : (
        <h2>Collaborate</h2>
      )}
      <p
        ref={statusLine}
        role="status"
        className={`collab-status${status?.isError ? " is-error" : ""}`}
      >
        {status?.text}
      </p>
    </aside>
  );
}
