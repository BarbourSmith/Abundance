import React, { useEffect, useState } from "react";
import RegisteredMark from "./RegisteredMark.jsx";

const PHRASES = ["Design it.", "Share it.", "Make it."];
const PROMISE = "Free CAD for things you will actually build.";
/** How long each step stays: the name, the phrases, then the promise. */
const STEP_MS = [3000, 3600, 4800];

/**
 * The landing page's headline: the logo, which turns once each time the words
 * to its right change. Screen readers get all the words once, as the heading.
 */
export default function LandingHeadline() {
  // Counts up for good, so the logo always turns the same way
  const [count, setCount] = useState(0);
  const step = count % STEP_MS.length;

  useEffect(() => {
    const timer = setTimeout(() => setCount((c) => c + 1), STEP_MS[step]);
    return () => clearTimeout(timer);
  }, [count, step]);

  const shown = (isShown) => (isShown ? "is-shown" : "");
  const logo =
    import.meta.env.VITE_APP_PATH_FOR_PICS + "/imgs/abundance_logo.png";

  return (
    <>
      <div className="landing-logo" aria-hidden="true">
        <div style={{ transform: `rotateY(${count * 360}deg)` }}>
          <img src={logo} alt="" />
          {/* The back, so the logo never reads backwards */}
          <img src={logo} alt="" />
        </div>
      </div>
      <h1 className="landing-title">
        <span className="landing-sr-only">
          Abundance. {PHRASES.join(" ")} {PROMISE}
        </span>
        <span className="landing-words" aria-hidden="true">
          <span className={`landing-name ${shown(step === 0)}`}>
            Abundance
            <RegisteredMark />
          </span>
          <span className={shown(step === 1)}>
            {PHRASES.map((phrase) => (
              <React.Fragment key={phrase}>
                <span className="landing-phrase">{phrase}</span>{" "}
              </React.Fragment>
            ))}
          </span>
          <span className={shown(step === 2)}>{PROMISE}</span>
        </span>
      </h1>
    </>
  );
}
