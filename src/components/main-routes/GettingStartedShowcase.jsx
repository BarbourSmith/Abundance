import React, { useEffect, useRef, useState } from "react";
import "../../styles/featured.css";

// Below this width the editor, and so the tutorials, aren't usable
const SMALL_SCREEN_QUERY = "(max-width: 768px)";

// How long the pointer has to rest on an item before it's shown, so that
// crossing the list on the way to the Start button doesn't change it
const REST_MS = 120;

function useSmallScreen() {
  const [small, setSmall] = useState(
    () => window.matchMedia(SMALL_SCREEN_QUERY).matches,
  );
  useEffect(() => {
    const query = window.matchMedia(SMALL_SCREEN_QUERY);
    const onChange = () => setSmall(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return small;
}

/** What opening an item does: open its link, or run its onClick. */
const openItem = (item) =>
  item.url ? window.open(item.url, "_blank") : item.onClick?.();

/**
 * A list of things to start with, and a large clip or picture of the one
 * pointed at, with the button that starts it.
 */
function StartHere({ items }) {
  const [shown, setShown] = useState(items[0]);
  const timer = useRef(null);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  // The shown item may have left the list when the window got smaller
  const item = items.includes(shown)
    ? shown
    : items.find(({ label }) => label === shown.label) || items[0];

  return (
    <section className="start-here" aria-label="Start here">
      <div className="start-here-list">
        <h2>New to Abundance®?</h2>
        {items.length > 1 ? (
          <ul>
            {items.map((option) => (
              <li key={option.label}>
                <button
                  type="button"
                  aria-pressed={option === item}
                  onClick={() => {
                    cancel();
                    setShown(option);
                  }}
                  onMouseMove={() => {
                    cancel();
                    timer.current = setTimeout(() => setShown(option), REST_MS);
                  }}
                  onMouseLeave={cancel}
                >
                  <span>{option.label}</span>
                  <small>{option.detail}</small>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>
            Abundance works best on a computer, where you'll also find guided
            tutorials. Here's what you can do with it.
          </p>
        )}
      </div>
      <div className="start-here-stage">
        {item.clip ? (
          <video
            key={item.label}
            src={item.clip.src}
            aria-label={item.clip.alt}
            autoPlay
            muted
            loop
            playsInline
          />
        ) : (
          <img key={item.label} src={item.thumbnail} alt="" />
        )}
        <div className="start-here-info" aria-live="polite">
          <div>
            <h3>{item.label}</h3>
            <p>{item.about}</p>
          </div>
          <button
            type="button"
            className="featured-button featured-button-primary"
            onClick={() => openItem(item)}
          >
            {item.action}
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * The Getting started tab: things to start with, then videos, then help.
 *
 * @param {object[]} start - Items with a label, detail, about, action (the
 *   button's text), a clip or thumbnail, and a url or onClick. Those marked
 *   desktopOnly are left out on small screens, where the editor isn't usable.
 * @param {object[]} videos - Items with a label, thumbnail and url; the first
 *   is shown larger
 * @param {object[]} help - Items with a label, about, and a url or onClick
 */
export default function GettingStartedShowcase({ start, videos, help }) {
  const small = useSmallScreen();

  return (
    <div className="featured-showcase">
      <StartHere items={start.filter((item) => !small || !item.desktopOnly)} />

      <section aria-labelledby="start-videos-title">
        <h3 id="start-videos-title" className="start-title">
          Watch someone build
        </h3>
        <ul className="start-videos">
          {videos.map((video) => (
            <li key={video.label}>
              <a
                className="start-card"
                href={video.url}
                target="_blank"
                rel="noreferrer"
                title={video.label}
              >
                <span className="start-video-picture">
                  <img src={video.thumbnail} alt="" />
                </span>
                <strong>{video.label}</strong>
              </a>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="start-help-title">
        <h3 id="start-help-title" className="start-title">
          Need help?
        </h3>
        <ul className="start-help">
          {help.map((item) => (
            <li key={item.label}>
              <button
                type="button"
                className="start-card"
                onClick={() => openItem(item)}
              >
                <strong>{item.label}</strong>
                <span>{item.about}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
