import React, { useState } from "react";
import { partOfTag } from "../../utils/geometryFilterByTags.js";
import {
  isOnlyTags,
  isTagShown,
  onlyTags,
  SHOW_ALL,
  withHidden,
  withShown,
} from "../../js/viewFilter.js";

const Eye = ({ open }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
  >
    <ellipse cx="10" cy="10" rx="8" ry="5" />
    {open ? (
      <circle cx="10" cy="10" r="2.5" fill="currentColor" stroke="none" />
    ) : (
      <path d="M3 17 17 3" />
    )}
  </svg>
);

/**
 * Buttons to show only these tags, or everything again, and to show or hide
 * them.
 */
function ShowButtons({ name, tags, viewFilter: { list, filter, setFilter } }) {
  const shown = tags.some((tag) => isTagShown(list, filter, tag));
  const withThem = withShown(filter, tags);
  // A part stays hidden while a tag it has is hidden, and the other way round
  const blocked =
    !shown && !tags.some((tag) => isTagShown(list, withThem, tag));
  const alone = isOnlyTags(list, filter, tags);
  return (
    <>
      <button
        type="button"
        className="run-shown-only"
        aria-label={`Show only ${name}`}
        aria-pressed={alone}
        onClick={() => setFilter(alone ? SHOW_ALL : onlyTags(tags))}
      >
        Only
      </button>
      <button
        type="button"
        className="run-shown-eye"
        aria-label={`Show ${name}`}
        aria-pressed={shown}
        disabled={blocked}
        title={blocked ? "Hidden by another tag or part" : undefined}
        onClick={() => setFilter(shown ? withHidden(filter, tags) : withThem)}
      >
        <Eye open={shown} />
      </button>
    </>
  );
}

function Group({ title, tags, viewFilter }) {
  const [isOpen, setIsOpen] = useState(true);
  if (tags.length === 0) return null;
  return (
    <div role="group" aria-label={title}>
      <div className="run-shown-row run-shown-group">
        <button
          type="button"
          className="run-shown-fold"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" />
          </svg>
          {title}
        </button>
        <ShowButtons
          name={`all ${title.toLowerCase()}`}
          {...{ tags, viewFilter }}
        />
      </div>
      {isOpen && (
        <ul>
          {tags.map((tag) => {
            const name = partOfTag(tag) ?? tag;
            return (
              <li key={tag} className="run-shown-row">
                <span>{name}</span>
                <ShowButtons {...{ name, viewFilter }} tags={[tag]} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Which of the project's parts and tags to show in the model. Nothing without
 * any.
 * @prop {object} viewFilter - From useViewFilter
 */
export default function ShownParts({ viewFilter }) {
  const { list, filter, setFilter } = viewFilter;
  if (list.parts.length + list.tags.length === 0) return null;
  return (
    <section className="run-shown-tags">
      <header>
        <h3>Show in the model</h3>
        <button
          type="button"
          disabled={!filter.only && filter.hidden.size === 0}
          onClick={() => setFilter(SHOW_ALL)}
        >
          Show all
        </button>
      </header>
      <Group title="Parts" tags={list.parts} viewFilter={viewFilter} />
      <Group title="Tags" tags={list.tags} viewFilter={viewFilter} />
    </section>
  );
}
