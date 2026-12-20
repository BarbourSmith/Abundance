import "../../styles/RenderProgressBar.css";
/** "Rendering" while it runs, "Render Complete!" once it's done. */
function progressLabel(progress, label) {
  if (progress < 100) return label;
  const done =
    label === "Rendering"
      ? "Render"
      : label.startsWith("Building")
        ? "Build"
        : label;
  return `${done} Complete!`;
}

/** The slim version shown in the editor's top bar. */
export function TopBarProgress({ progress, label }) {
  const text = progressLabel(progress, label);
  return (
    <div
      className="top-bar-progress"
      role="progressbar"
      aria-label={text}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress)}
    >
      <span className="top-bar-progress-label">{text}</span>
      <div className="top-bar-progress-track">
        <div style={{ width: `${progress}%` }}></div>
      </div>
    </div>
  );
}

export default function RenderProgressBar({
  progress,
  label = "Rendering...",
  run,
  offsetTop = 0,
}) {
  return (
    <div
      className={!run ? "save-bar" : "save-bar-run"}
      style={
        offsetTop != 0
          ? { top: `calc(${run ? "45%" : "40%"} + ${offsetTop}px)` }
          : {}
      }
    >
      <div className="progress">
        <p className="save-bar-label">
          {progressLabel(progress, label)}
        </p>
        <div
          className="progress-done"
          style={{
            width: `${progress}%`,
            opacity: 1,
          }}
        ></div>
      </div>
    </div>
  );
}
