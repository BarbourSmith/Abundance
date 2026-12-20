import "../../styles/CanvasSwitch.css";

const CHOICES = [
  ["change", "Change it"],
  ["make", "Make it"],
];

/**
 * Switches run mode between changing the project's parameters and making it.
 * @prop {"change"|"make"} view
 * @prop {function} onChange - Called with the other one
 */
export default function RunSwitch({ view, onChange }) {
  return (
    <div
      className="canvas-switch run-switch"
      role="group"
      aria-label="What to do with this project"
    >
      {CHOICES.map(([choice, label]) => (
        <button
          key={choice}
          type="button"
          aria-pressed={view === choice}
          onClick={() => onChange(choice)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
