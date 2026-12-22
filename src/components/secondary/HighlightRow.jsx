import React, { useEffect, useRef, useState } from "react";

const TAPPED = "highlight-row-tapped";

/**
 * A row of a panel. With `onHighlight`, pointing at the row calls it with
 * true, and leaving it with false. On a touch screen a tap on the row does
 * the same, and so does moving to its checkbox with the keyboard. The row is
 * marked while its part is shown.
 */
export default function HighlightRow({
  onHighlight,
  className = "",
  children,
  ...rowProps
}) {
  const isOn = useRef(false);
  const [marked, setMarked] = useState(false);
  const pressedWith = useRef(null);
  const latest = useRef(onHighlight);
  latest.current = onHighlight;

  const set = (on) => {
    if (on === isOn.current) return;
    isOn.current = on;
    setMarked(on);
    latest.current?.(on);
  };

  useEffect(() => {
    const turnOff = () => set(false);
    document.addEventListener(TAPPED, turnOff);
    return () => {
      document.removeEventListener(TAPPED, turnOff);
      turnOff(); // a row that goes away can't be left
    };
  }, []);

  if (!onHighlight)
    return (
      <div {...rowProps} className={className}>
        {children}
      </div>
    );
  return (
    <div
      {...rowProps}
      className={`${className} scp-row--points${marked ? " is-shown" : ""}`}
      onPointerEnter={(e) => e.pointerType === "mouse" && set(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && set(false)}
      // Not every browser says on the click itself what it was made with
      onPointerDown={(e) => (pressedWith.current = e.pointerType)}
      onClick={(e) => {
        const tapped = pressedWith.current && pressedWith.current !== "mouse";
        pressedWith.current = null;
        if (!tapped || e.target.closest("a, label")) return;
        const turnOn = !isOn.current;
        // Only one can be shown, so any other row turns off first
        document.dispatchEvent(new Event(TAPPED));
        set(turnOn);
      }}
      onFocus={(e) => e.target.matches(":focus-visible") && set(true)}
      onBlur={() => set(false)}
    >
      {children}
    </div>
  );
}
