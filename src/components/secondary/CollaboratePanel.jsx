import React, { useEffect, useId, useRef, useState } from "react";
import HighlightRow from "./HighlightRow.jsx";
import { nameChanges } from "../../js/atomChanges.js";
import { timeAgo } from "../../js/collaboration.js";
import { describeConflictValue } from "../../js/projectMerge.js";
import { COMPARISON_PARTS } from "../../js/versionComparison.js";

const things = (count) => (count === 1 ? "1 thing" : `${count} things`);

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
function Conflicts({ question, them }) {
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
        You both changed {conflict.label || "the project"}
        {conflicts.length > 1 && ` (${index + 1} of ${conflicts.length})`}
      </strong>
      <p className="collab-quiet">Which do you want to keep?</p>
      <div className="collab-buttons">
        <button type="button" onClick={() => keep(mine)}>
          Mine: {describeConflictValue(conflict[mine])}
        </button>
        <button type="button" onClick={() => keep(theirs)}>
          {them}: {describeConflictValue(conflict[theirs])}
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

/** How a copy differs from its original, both ways. */
function CopyView({
  fork,
  busy,
  question,
  note,
  onPoint,
  onSeeTheirs,
  actions,
}) {
  const [writing, setWriting] = useState(false);
  const owner = fork.parentOwner;
  if (fork.error) {
    return (
      <>
        <h2>Compared with the original</h2>
        <p className="collab-quiet">
          Copied from {fork.parentRepo} by {owner}
        </p>
        {note}
        <p className="collab-status is-error">
          Couldn't compare it with the original: {fork.error}
        </p>
      </>
    );
  }
  const { changes } = fork.mine;
  const { sent } = fork;
  const theirs = fork.theirs?.changes ?? [];
  const waiting = sent?.state === "waiting";
  // Said until there's something new to send
  const outcome =
    !waiting && sent?.headSha === fork.headSha && sent.state === "closed"
      ? `${owner} didn't take the changes you sent.`
      : sent?.state === "accepted" && !fork.isAhead
        ? `${owner} accepted the changes you sent.`
        : null;
  return (
    <>
      <h2>Compared with the original</h2>
      <p className="collab-quiet">
        Copied from {fork.parentRepo} by {owner}
      </p>
      {note}
      {outcome && <p className="collab-note">{outcome}</p>}
      {fork.isBehind && (
        <section className="collab-section">
          <h3>
            {theirs.length > 0
              ? `${owner} changed ${things(theirs.length)} since`
              : `${owner} saved a newer version`}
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
            ? "You haven't changed anything yet"
            : changes.length > 0
              ? `You changed ${things(changes.length)}`
              : "You saved a newer version"}
        </h3>
        {fork.isAhead && <ChangeList changes={changes} onPoint={onPoint} />}
      </section>
      {waiting ? (
        <Sent
          sent={sent}
          owner={owner}
          busy={busy}
          onTakeBack={actions.takeBack}
        />
      ) : writing ? (
        <TextForm
          label="What did you change, and why?"
          action="Send"
          busyAction="Sending…"
          required
          busy={!!busy}
          note={`This opens a pull request on GitHub. ${owner} decides whether to use it.${
            fork.isBehind ? " Your copy gets their changes first." : ""
          }`}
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
              Send my changes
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
  return (
    <>
      <h2>What {fork.parentOwner} changed</h2>
      <button
        type="button"
        className="collab-link-button is-back"
        disabled={!!busy}
        onClick={onBack}
      >
        ‹ Your changes
      </button>
      <p className="collab-quiet">
        The model shows your copy as it would be with these.
      </p>
      <section className="collab-section">
        <h3>
          {`${things(changes.length)} ${
            changes.length === 1 ? "changes" : "change"
          }`}
        </h3>
        <ChangeList changes={changes} onPoint={onPoint} />
        {both.length > 0 && !question && (
          <p className="collab-quiet">
            You also changed {both.join(", ")}. You choose which to keep when
            you get them.
          </p>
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
            {busy === "get" ? "Getting them…" : "Get their changes"}
          </button>
          <p className="collab-quiet">
            This adds them to your copy. You can go back in Version history.
          </p>
        </div>
      )}
    </>
  );
}

/** One set of changes someone sent. */
function RequestView({
  request,
  comparison,
  busy,
  question,
  onPoint,
  onBack,
  actions,
}) {
  const [declining, setDeclining] = useState(false);
  const count = comparison?.changes.length;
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
        From {request.by}, {timeAgo(request.date)}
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
                onClick={() => setDeclining(true)}
              >
                Decline
              </button>
              <button
                type="button"
                className="is-main"
                // Only what can be seen gets accepted
                disabled={!!busy || !comparison}
                onClick={actions.accept}
              >
                {busy === "accept" ? "Accepting…" : "Accept"}
              </button>
            </div>
            <p className="collab-quiet">
              Accepting adds these to your project. You can go back in Version
              history.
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
        {request.by}, {timeAgo(request.date)}
      </span>
    </button>
  ));
}

function requestsHeading(requests) {
  const people = new Set(requests.map(({ by }) => by)).size;
  return `${people === 1 ? "1 person" : `${people} people`} sent you changes`;
}

/** A project that isn't a copy, or that has been sent changes. */
function OwnerView({ requests, copies, shareUrl, note, onOpen }) {
  if (requests.length > 0) {
    return (
      <>
        <h2>{requestsHeading(requests)}</h2>
        {note}
        <Requests requests={requests} onOpen={onOpen} />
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
 * The Collaborate tab's panel: how a copy compares with its original, the
 * changes others sent, or how to get some.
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
  actions,
}) {
  const conflicts = question && (
    <Conflicts
      question={question}
      them={request ? request.by : project.fork.parentOwner}
    />
  );
  const noteLine = note && (
    <p className="collab-note" role="status">
      {note}
    </p>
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
          question={conflicts}
          onBack={() => onOpen(null)}
        />
      ) : seesTheirs ? (
        <TheirsView
          fork={project.fork}
          {...{ busy, onPoint, actions }}
          question={conflicts}
          onBack={() => onOpen(null)}
        />
      ) : project?.fork ? (
        <>
          <CopyView
            fork={project.fork}
            {...{ busy, onPoint, actions }}
            onSeeTheirs={() => onOpen("theirs")}
            question={conflicts}
            note={noteLine}
          />
          {project.requests.length > 0 && (
            <section className="collab-section">
              <h3>{requestsHeading(project.requests)}</h3>
              <Requests requests={project.requests} onOpen={onOpen} />
            </section>
          )}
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
