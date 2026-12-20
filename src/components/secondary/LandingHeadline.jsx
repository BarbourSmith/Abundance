import React, { useEffect, useRef, useState } from "react";
import LogoCoin from "./LogoCoin.jsx";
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
  const [step, setStep] = useState(0);
  const coin = useRef(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setStep((step + 1) % STEP_MS.length);
      // Each turn is its own, from the front. An angle that adds up would play
      // every turn missed in a hidden tab at once when it's shown again.
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        coin.current.animate(
          [{ transform: "rotateY(0)" }, { transform: "rotateY(360deg)" }],
          { duration: 1000, easing: "cubic-bezier(0.45, 0, 0.25, 1)" },
        );
      }
    }, STEP_MS[step]);
    return () => clearTimeout(timer);
  }, [step]);

  const shown = (isShown) => (isShown ? "is-shown" : "");
  return (
    <>
      <LogoCoin className="landing-logo" ref={coin} />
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
