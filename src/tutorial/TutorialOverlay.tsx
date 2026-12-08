import React from "react";
import { useTutorial } from "./TutorialManager";
import { createPortal } from "react-dom";
import GlobalVariables from "../js/globalvariables";
import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import "../styles/TutorialOverlay.css";
export const TutorialOverlay: React.FC = () => {
  const { currentStep, isActive, next, back, complete } = useTutorial();

  if (!isActive || !currentStep) return null;
  // Calculate highlight rectangle and overlay positions
  // Support offset from step (e.g. {top, left, width, height})
  let highlightRect = null;

  const offset = currentStep.offset || {};
  if (currentStep.target === "userClick" && GlobalVariables.lastClick) {
    // Create a 100x100px rect centered on the click
    const size = 100;
    highlightRect = {
      top: GlobalVariables.lastClick.y - size / 2 + (offset.top || 0),
      left: GlobalVariables.lastClick.x - size / 2 + (offset.left || 0),
      width: offset.width || size,
      height: offset.height || size,
      borderRadius: 8,
    };
  } else if (currentStep.target === "customHighlight1") {
    //custom output atom highlight
    const size = 100;
    highlightRect = {
      top: window.innerHeight / 7,
      left: window.innerWidth - 100,
      width: offset.width || size,
      height: offset.height || size,
      borderRadius: 8,
    };
  } else if (currentStep.target === "customHighlight2") {
    //custom input atom
    const size = 300;
    highlightRect = {
      top: 10,
      left: 0,
      width: window.innerHeight / 2,
      height: offset.height || size,
      borderRadius: 8,
    };
  } else if (currentStep.target === "customHighlight3") {
    //custom run mode canvas
    highlightRect = {
      top: 0,
      left: 0,
      width: window.innerWidth,
      height: window.innerHeight,
      borderRadius: 8,
    };
  } else if (currentStep.target === "orbitControls") {
    //custom input atom
    const size = 400;
    highlightRect = {
      top: window.innerHeight - size / 2 - 50,
      left: window.innerWidth - size / 2 - 50,
      width: window.innerHeight / 2,
      height: offset.height || size,
      borderRadius: 8,
    };
  } else if (currentStep.target === "gitpanel") {
    //custom input atom
    const size = 400;
    highlightRect = {
      top: window.innerHeight / 2 - 10,
      left: 10,
      width: offset.width || size,
      height: offset.height || size,
      borderRadius: 8,
    };
  } else if (currentStep.target === "other-params-panels") {
    //custom other parameters panels highlight
    const size = 100;
    highlightRect = {
      top: window.innerHeight / 2 - 10,
      left: 10,
      width: offset.width || size,
      height: offset.height || size,
      borderRadius: 8,
    };
  } else if (currentStep.target) {
    const el = document.querySelector(currentStep.target);
    if (el) {
      const rect = el.getBoundingClientRect();
      highlightRect = {
        top: rect.top + (offset.top || 0),
        left: rect.left + (offset.left || 0),
        width: rect.width + (offset.width || 0),
        height: rect.height + (offset.height || 0),
        borderRadius: 8,
      };
    }
  }

  // Ensure overlay-root exists (should always be true if you added it to index.html)
  const portalRoot = document.getElementById("overlay-root");
  if (!portalRoot) return null;

  // Fallback: only if no highlightRect and overlay !== 'full'
  const showFallback = !highlightRect && currentStep.overlay !== "full";

  const overlayContent = (
    <div>
      {showFallback ? (
        <div className="tutorial-shade tutorial-shade--full">
          <div className="tutorial-card tutorial-card--fallback">
            <div className="tutorial-fallback-title">
              Oops! Something went wrong.
            </div>
            <div className="tutorial-fallback-text">
              The tutorial step could not be displayed.
              <br />
              You can go back to the previous step or exit the tutorial.
            </div>
            <div className="tutorial-fallback-actions">
              {/* Back arrow */}
              <button
                onClick={back}
                className="tutorial-nav tutorial-nav--large"
                aria-label="Previous step"
              >
                <svg
                  width="28"
                  height="28"
                  viewBox="0 0 18 18"
                  xmlns="http://www.w3.org/2000/svg"
                  className="tutorial-chevron"
                >
                  <polyline
                    points="5,7 9,13 13,7"
                    fill="none"
                    stroke="#c4a3d5"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              {/* Exit (X) button */}
              <button
                onClick={complete}
                className="tutorial-exit-x"
                aria-label="Exit tutorial"
                title="Exit tutorial"
              >
                ×
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Four overlay divs to create a window effect */}
          {highlightRect && (
            <>
              {/* Top overlay */}
              <div
                className={`tutorial-shade${currentStep.action === "none" ? " is-blocking" : ""}`}
                style={{
                  top: 0,
                  left: 0,
                  width: "100vw",
                  height: highlightRect.top,
                }}
                onClick={currentStep.action === "click" ? next : undefined}
              />
              {/* Left overlay */}
              <div
                className={`tutorial-shade${currentStep.action === "none" ? " is-blocking" : ""}`}
                style={{
                  top: highlightRect.top,
                  left: 0,
                  width: highlightRect.left,
                  height: highlightRect.height,
                }}
                onClick={currentStep.action === "click" ? next : undefined}
              />
              {/* Right overlay */}
              <div
                className={`tutorial-shade${currentStep.action === "none" ? " is-blocking" : ""}`}
                style={{
                  top: highlightRect.top,
                  left: highlightRect.left + highlightRect.width,
                  width: `calc(100vw - ${
                    highlightRect.left + highlightRect.width
                  }px)`,
                  height: highlightRect.height,
                }}
                onClick={currentStep.action === "click" ? next : undefined}
              />
              {/* Bottom overlay */}
              <div
                className={`tutorial-shade${currentStep.action === "none" ? " is-blocking" : ""}`}
                style={{
                  top: highlightRect.top + highlightRect.height,
                  left: 0,
                  width: "100vw",
                  height: `calc(100vh - ${
                    highlightRect.top + highlightRect.height
                  }px)`,
                }}
                onClick={currentStep.action === "click" ? next : undefined}
              />
              {/* Highlight border */}
              <div
                className="tutorial-highlight"
                style={{
                  top: highlightRect.top,
                  left: highlightRect.left,
                  width: highlightRect.width,
                  height: highlightRect.height,
                  borderRadius: highlightRect.borderRadius,
                }}
              />
            </>
          )}
          {/* ...existing message block code... */}
        </>
      )}
      {/* Message */}
      <div
        className="tutorial-card"
        style={{
          height: currentStep.messagePosition?.height ?? "auto",
          // Position relative to highlight rect if overlay is highlight
          ...(currentStep.overlay === "highlight" && highlightRect
            ? {
                top:
                  highlightRect.top +
                  highlightRect.height +
                  16 +
                  (currentStep.messagePosition?.top ?? 0),
                left:
                  highlightRect.left +
                  highlightRect.width / 2 +
                  (currentStep.messagePosition?.left ?? 0),
                transform: "translateX(-50%)",
              }
            : {}),
          // Center for full overlay
          ...(currentStep.overlay === "full"
            ? {
                top: `calc(50% + ${currentStep.messagePosition?.top ?? 0}px)`,
                left: `calc(50% + ${currentStep.messagePosition?.left ?? 0}px)`,
                transform: "translate(-50%, -50%)",
              }
            : {}),
        }}
      >
        {/* Tooltip arrow */}
        {currentStep.messageArrow && (
          <div
            className={`tutorial-pointer tutorial-pointer--${currentStep.messageArrow}`}
          />
        )}
        {/* Left arrow button for back */}
        <button
          onClick={back}
          className="tutorial-nav tutorial-nav--back"
          aria-label="Previous step"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            xmlns="http://www.w3.org/2000/svg"
            className="tutorial-chevron"
          >
            <polyline
              points="5,7 9,13 13,7"
              fill="none"
              stroke="#c4a3d5"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div
          className={`tutorial-body${currentStep.svgDiagram ? " tutorial-body--with-diagram" : ""}`}
        >
          <div className="tutorial-message">
            <ReactMarkdown rehypePlugins={[rehypeRaw]}>
              {currentStep.message}
            </ReactMarkdown>
          </div>

          <button onClick={complete} className="exit-tutorial-button">
            Exit Tutorial
          </button>
        </div>
        {currentStep.svgDiagram && (
          <div className="tutorial-diagram">
            <img
              src={`/diagrams/${currentStep.svgDiagram}`}
              alt="Tutorial diagram"
            />
          </div>
        )}

        <button
          onClick={next}
          className="tutorial-nav tutorial-nav--next"
          aria-label="Next step"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            xmlns="http://www.w3.org/2000/svg"
            className="tutorial-chevron tutorial-chevron--next"
          >
            <polyline
              points="5,7 9,13 13,7"
              fill="none"
              stroke="#c4a3d5"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
    </div>
  );
  return createPortal(overlayContent, portalRoot);
};
