// Eye icon for button controls
const EyeIcon = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 20 20"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <ellipse
      cx="10"
      cy="10"
      rx="8"
      ry="5"
      stroke="#8ea9ff"
      strokeWidth="2"
      fill="none"
    />
    <circle cx="10" cy="10" r="2.5" fill="#8ea9ff" />
  </svg>
);
import React, {
  useState,
  useEffect,
  useRef,
  forwardRef,
  useImperativeHandle,
  use,
} from "react";
import { useControls } from "../../hooks/useControls";
import ReactMarkdown from "react-markdown";
import TrashCanIcon from "../icons/TrashCanIcon";
import FileRow from "./FileRow.jsx";
import { jogValue, restoreCaret } from "../../utils/caretJog";
import { max } from "mathjs";

// SVG icons (Settings, X, CaretDown)
const SettingsIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none">
    <circle
      cx="10"
      cy="10"
      r="8"
      stroke="var(--control-text-muted)"
      strokeWidth="2"
    />
    <path
      d="M10 7v3l2 2"
      stroke="var(--control-text-muted)"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const XIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none">
    <line x1="6" y1="6" x2="14" y2="14" stroke="#8ea9ff" strokeWidth="2" />
    <line x1="14" y1="6" x2="6" y2="14" stroke="#8ea9ff" strokeWidth="2" />
  </svg>
);

const CaretDownIcon = ({ size = 12, collapsed }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 20 20"
    fill="none"
    style={{
      transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)",
      transition: "transform 0.2s",
    }}
  >
    <polyline
      points="7 9 10 12 13 9"
      fill="none"
      stroke="#c4a3d5"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

// CSS variable-driven styles
const RESIZE_MIN_WIDTH = 200;
const RESIZE_MIN_HEIGHT = 120;

const panelVars = {
  "--panel-background": "var(--abundance-color-background)",
  "--panel-foreground": "#e0e5ef",
  "--panel-border": "#272a31",
  "--panel-separator": "#31343b",
  "--control-background-hover": "#292e3b",
  "--control-text": "#e0e5ef",
  "--control-text-muted": "#c4a3d5",
  "--control-accent": "#c4a3d5",
};

const getPanelStyle = (minWidth) => ({
  position: "absolute",
  background: "var(--panel-background)",
  border: "1px solid var(--panel-border)",
  boxShadow: "0 4px 16px rgba(20,24,31,0.16)",
  borderRadius: 8,
  minWidth,
  padding: 0,
  zIndex: 10,
  fontFamily: "JetBrains Mono, monospace",
  color: "var(--panel-foreground)",
  userSelect: "none",
  transition: "box-shadow 0.2s",
});

const panelTitleStyle = {
  fontWeight: 700,
  fontSize: 15,
  letterSpacing: "0.5px",
  color: "var(--abundance-color-mainPurple)",
  width: "100%",
  overflowX: "hidden",
};

const badgeStyle = {
  flexShrink: 0,
  padding: "1px 6px",
  borderRadius: 3,
  background: "#e0a400",
  color: "black",
  fontSize: 11,
  fontWeight: 700,
  lineHeight: "16px",
  cursor: "default",
};

const collapsedStyle = {
  ...getPanelStyle(380),
  width: 38,
  height: 38,
  minWidth: 0,
  minHeight: 0,
  padding: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 4,
  cursor: "pointer",
};

const headerStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "7px 12px 7px 38px",
  borderBottom: "1px solid var(--panel-separator)",
  background: "var(--panel-background)",
  borderTopLeftRadius: 8,
  borderTopRightRadius: 8,
  height: 24,
};

// Height of the strip at the bottom of the panel that holds the resize handle.
// The control list always ends above it, so the handle never covers a control
// (it used to sit over the list and swallow clicks on the last row's right-hand
// buttons, such as a Gcode file's Send button).
const RESIZE_HANDLE_STRIP = 24;

const getControlListStyle = (maxHeight) => ({
  padding: "12px",
  background: "var(--panel-background)",
  // Count the padding in the max height, so the list ends where expected.
  boxSizing: "border-box",
  // 39px header, 3px slack, then the resize handle's strip.
  maxHeight: `${maxHeight - 42 - RESIZE_HANDLE_STRIP}px`,
  overflowY: "auto",
});

const labelStyle = {
  display: "flex",
  alignItems: "center",
  fontSize: 14,
  fontWeight: 500,
  marginBottom: 8,
  gap: 10,
};

const inputStyle = {
  padding: "4px 8px",
  fontSize: 14,
  borderRadius: 4,
  border: "1px solid #333741",
  background: "#242834",
  color: "#e0e5ef",
  outline: "none",
  transition: "border 0.2s, box-shadow 0.2s",
  flex: "1 1 0",
  width: "100%",
};

const inputDisabledStyle = {
  color: "var(--control-text-muted)",
  background: "#232832",
  cursor: "not-allowed",
  opacity: 0.7,
};

const inputFocusedStyle = {
  border: "2px solid var(--abundance-color-brightPurple)",
  boxShadow: "0 0 0 2px var(--abundance-color-transparentHighlight)",
};

const checkboxStyle = {
  width: 30,
  height: 18,
  accentColor: "white",
  marginLeft: 80,
  marginRight: 0,
  backgroundColor:
    "var(--abundance-color-lightPurple)" /* Background for checked state */,
  borderColor: "#cfa1cfff" /* Border for checked state */,
};

const selectStyle = {
  ...inputStyle,
  minWidth: 70,
};

const colorStyle = {
  width: 32,
  height: 32,
  borderRadius: 6,
  border: "1px solid var(--abundance-color-brightPurple)",
  padding: 0,
  background: "#181c23",
  marginLeft: 6,
  marginRight: 6,
  cursor: "pointer",
};

const footerStyle = {
  padding: "7px 12px",
  borderTop: "1px solid var(--panel-separator)",
  background: "var(--panel-background)",
  fontSize: 12,
  color: "var(--control-text-muted)",
  borderBottomLeftRadius: 8,
  borderBottomRightRadius: 8,
  opacity: 0.7,
};

const arrowButtonStyle = {
  position: "absolute",
  top: 8,
  left: 8,
  width: 22,
  height: 22,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 4,
  background: "var(--panel-background)",
  cursor: "pointer",
  border: "none",
  padding: 0,
  transition: "background 0.2s",
};

const closeButtonStyle = {
  width: 22,
  height: 22,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 4,
  background: "transparent",
  cursor: "pointer",
  border: "none",
  padding: 0,
  transition: "background 0.2s",
};

/**
 * Single-textarea editor for array-type inputs. Each line is one entry.
 *
 * - Newline separates entries; index numbers shown in a non-editable gutter
 *   on the left, kept in sync with the textarea's scroll position.
 * - Enter just inserts a newline naturally → new entry.
 * - Tab moves focus to the next form control (default browser behavior).
 * - Local edits are buffered; the array is committed to the molecule on blur,
 *   with empty trailing entries trimmed.
 */
function ArrayInputControl({
  value,
  label,
  isDisabled,
  elementType,
  onCommit,
  inputStyle,
  inputDisabledStyle,
  inputFocusedStyle,
  labelStyle,
}) {
  const incoming = Array.isArray(value) ? value : [];
  const committedText = incoming.join("\n");

  // Local text buffer while the user is typing. `null` means "show committed".
  const [draft, setDraft] = useState(null);
  const [isFocused, setIsFocused] = useState(false);
  const textareaRef = useRef(null);
  const gutterRef = useRef(null);

  const text = draft !== null ? draft : committedText;
  const lines = text.length === 0 ? [""] : text.split("\n");
  const lineCount = lines.length;
  // Show at least 3 rows, grow up to 10 rows of content.
  const rows = Math.min(10, Math.max(3, lineCount));

  // Coerce a string line to the configured element type.
  // - "number"  → Number(line); empty lines dropped before reaching here.
  // - "boolean" → "true" (case-insensitive) is true; everything else false.
  // - "string" / undefined → keep raw string.
  const coerceLine = (line) => {
    if (elementType === "number") return Number(line);
    if (elementType === "boolean") return line.trim().toLowerCase() === "true";
    return line;
  };

  const handleChange = (e) => {
    setDraft(e.target.value);
  };

  const handleBlur = () => {
    setIsFocused(false);
    // Commit: split on newlines, trim trailing empties only.
    const arr = text.split("\n");
    while (arr.length > 0 && arr[arr.length - 1] === "") arr.pop();
    // For non-string element types, also strip empty lines anywhere — they
    // would coerce to NaN / false, which is rarely what the user wants.
    const filtered =
      elementType === "number" || elementType === "boolean"
        ? arr.filter((s) => s !== "")
        : arr;
    onCommit(filtered.map(coerceLine));
    setDraft(null);
  };

  const handleScroll = () => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const baseInputStyle = isDisabled
    ? { ...inputStyle, ...inputDisabledStyle }
    : isFocused
      ? { ...inputStyle, ...inputFocusedStyle }
      : inputStyle;

  const textareaStyle = {
    ...baseInputStyle,
    width: "100%",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, monospace",
    lineHeight: "20px",
    resize: "vertical",
    whiteSpace: "pre",
    overflow: "auto",
    borderTopLeftRadius: 0,
    borderBottomLeftRadius: 0,
    borderLeft: "none",
  };

  const gutterStyle = {
    boxSizing: "border-box",
    padding: "4px 6px 4px 8px",
    fontSize: inputStyle.fontSize ?? 14,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, monospace",
    lineHeight: "20px",
    color: "var(--control-text-muted)",
    background: "#1e222c",
    border: "1px solid #333741",
    borderRight: "none",
    borderTopLeftRadius: 4,
    borderBottomLeftRadius: 4,
    textAlign: "right",
    userSelect: "none",
    overflow: "hidden",
    minWidth: 26,
    flexShrink: 0,
  };

  return (
    <div
      style={{
        ...labelStyle,
        alignItems: "flex-start",
        flexDirection: "column",
        gap: 4,
      }}
    >
      <span
        style={{
          color: isDisabled
            ? inputDisabledStyle.color
            : "var(--control-text-muted)",
        }}
      >
        {label}:
      </span>
      <div
        style={{
          display: "flex",
          width: "100%",
          alignItems: "stretch",
        }}
      >
        <div ref={gutterRef} style={gutterStyle} aria-hidden="true">
          {lines.map((_, i) => (
            <div key={i}>{i}</div>
          ))}
        </div>
        <textarea
          ref={textareaRef}
          value={text}
          rows={rows}
          disabled={isDisabled}
          onChange={handleChange}
          onFocus={() => setIsFocused(true)}
          onBlur={handleBlur}
          onScroll={handleScroll}
          spellCheck={false}
          style={textareaStyle}
          placeholder="One value per line"
        />
      </div>
    </div>
  );
}

/**
 * @param {{
 *   controls: Record<string, any>,
 *   id?: string,
 *   position?: React.CSSProperties,
 *   panelId?: string
 * }} props
 */
export const SimpleControlPanel = forwardRef(function SimpleControlPanel(
  {
    controls,
    id = "simple-control-panel",
    position = { top: 40, left: 40 },
    panelId,
    title = "CONTROLS",
    initialCollapsed = false,
    minWidth = 280,
    maxHeight = 340, // <-- new prop
    collapsedIcon = SettingsIcon, // new prop, defaults to SettingsIcon
    collapsedOffset = [0, 0], // new prop: [x, y] offset for expanded panel
    contentCollapsed,
    setContentCollapsed,
    closeMenu,
    activeAtom,
    badge, // optional { label, title } shown at the right of the header
  },
  ref,
) {
  // Collapsed panel state
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [activeEye, setActiveEye] = useState({});
  const [groupStates, setGroupStates] = useState({});
  // Resizing state
  const [panelSize, setPanelSize] = useState({
    width: minWidth,
    height: maxHeight,
  });
  const panelRef = React.useRef();
  const contentRef = React.useRef();
  const resizingRef = React.useRef(false);
  const lastMousePos = React.useRef({ x: 0, y: 0 });
  // Stores registered listener references so unmount cleanup removes the right functions
  const resizeListenersRef = React.useRef({});
  // On mount, set initial height to fit content (up to maxHeight)
  React.useEffect(() => {
    if (
      panelRef.current &&
      contentRef.current &&
      !collapsed &&
      !contentCollapsed
    ) {
      // Use scrollHeight to get content height
      const contentHeight = contentRef.current.scrollHeight;
      // Add the header (39px), 3px slack and the resize handle's strip, the
      // same allowance getControlListStyle takes off the list's max height.
      let total = contentHeight + 42 + RESIZE_HANDLE_STRIP;
      // Clamp to maxHeight
      total = Math.min(total, maxHeight);
      setPanelSize((prev) => ({ ...prev, height: total }));
    }
    // Only run on first mount or when controls/content change
    // eslint-disable-next-line
  }, [controls, collapsed, contentCollapsed]);
  // Sync collapsed state with contentCollapsed if initialCollapsed is true
  // Also reset focus when the panel opens so stale focusedIndex doesn't carry over
  useEffect(() => {
    if (initialCollapsed) {
      setCollapsed(contentCollapsed);
      if (!contentCollapsed) {
        setFocusedIndex(-1);
      }
    }
  }, [contentCollapsed, initialCollapsed]);

  useImperativeHandle(ref, () => ({
    triggerPanelKeyDown: (event) => {
      handlePanelKeyDown(event);
    },
    getPanelSize: () => panelSize,
  }));

  // Mouse event handlers for resizing
  const handleResizeMouseDown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    resizingRef.current = true;
    lastMousePos.current = { x: e.clientX, y: e.clientY };
    resizeListenersRef.current.mouseMove = handleResizeMouseMove;
    resizeListenersRef.current.mouseUp = handleResizeMouseUp;
    document.addEventListener("mousemove", handleResizeMouseMove);
    document.addEventListener("mouseup", handleResizeMouseUp);
  };

  const handleResizeMouseMove = (e) => {
    if (!resizingRef.current) return;
    const dx = e.clientX - lastMousePos.current.x;
    const dy = e.clientY - lastMousePos.current.y;
    setPanelSize((prev) => {
      let newWidth = Math.max(RESIZE_MIN_WIDTH, prev.width + dx);
      let newHeight = Math.max(RESIZE_MIN_HEIGHT, prev.height + dy);
      return { width: newWidth, height: newHeight };
    });
    lastMousePos.current = { x: e.clientX, y: e.clientY };
  };

  const handleResizeMouseUp = () => {
    resizingRef.current = false;
    document.removeEventListener("mousemove", handleResizeMouseMove);
    document.removeEventListener("mouseup", handleResizeMouseUp);
  };

  // Touch event handlers for resizing (mobile support)
  const handleResizeTouchStart = (e) => {
    e.preventDefault();
    e.stopPropagation();
    resizingRef.current = true;
    const touch = e.touches[0];
    lastMousePos.current = { x: touch.clientX, y: touch.clientY };
    resizeListenersRef.current.touchMove = handleResizeTouchMove;
    resizeListenersRef.current.touchEnd = handleResizeTouchEnd;
    document.addEventListener("touchmove", handleResizeTouchMove, {
      passive: false,
    });
    document.addEventListener("touchend", handleResizeTouchEnd);
  };

  const handleResizeTouchMove = (e) => {
    if (!resizingRef.current) return;
    e.preventDefault();
    const touch = e.touches[0];
    const dx = touch.clientX - lastMousePos.current.x;
    const dy = touch.clientY - lastMousePos.current.y;
    setPanelSize((prev) => {
      let newWidth = Math.max(RESIZE_MIN_WIDTH, prev.width + dx);
      let newHeight = Math.max(RESIZE_MIN_HEIGHT, prev.height + dy);
      return { width: newWidth, height: newHeight };
    });
    lastMousePos.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleResizeTouchEnd = () => {
    resizingRef.current = false;
    document.removeEventListener("touchmove", handleResizeTouchMove, {
      passive: false,
    });
    document.removeEventListener("touchend", handleResizeTouchEnd);
  };

  // Cleanup resize listeners if the component unmounts during an active resize
  React.useEffect(() => {
    return () => {
      const { mouseMove, mouseUp, touchMove, touchEnd } =
        resizeListenersRef.current;
      if (mouseMove) document.removeEventListener("mousemove", mouseMove);
      if (mouseUp) document.removeEventListener("mouseup", mouseUp);
      if (touchMove)
        document.removeEventListener("touchmove", touchMove, {
          passive: false,
        });
      if (touchEnd) document.removeEventListener("touchend", touchEnd);
    };
  }, []);
  const [controlValues, setControlValue, { controls: registeredControls }] =
    useControls(controls, [controls]);

  // Focus management
  const controlKeys = Object.keys(controls);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [focusedListItem, setFocusedListItem] = useState({});
  const [focusedAxis, setFocusedAxis] = useState({});
  const inputRefs = React.useRef([]);

  // Local state for deferred input updates
  const [localValues, setLocalValues] = React.useState({});

  // Debounce timer for input changes
  const debounceTimeout = React.useRef();

  // Debounced onChange helper
  const handleDebouncedChange = (value, key, onChange) => {
    if (debounceTimeout.current) clearTimeout(debounceTimeout.current);
    debounceTimeout.current = setTimeout(() => {
      onChange(value, key);
    }, 300); // 300ms delay
  };

  // Handle immediate local updates for display
  const handleLocalChange = (key, value) => {
    setLocalValues((prev) => ({ ...prev, [key]: value }));
  };

  // Commit changes to actual control values
  const commitChange = (key, value, config) => {
    // For number types, validate that the value is not NaN
    if (
      config.type === "number" ||
      config.type === "range" ||
      config.type === "rangeSlider"
    ) {
      if (isNaN(value) || value === null || value === undefined) {
        // Invalid number - revert to previous valid value
        setLocalValues((prev) => {
          const next = { ...prev };
          delete next[key]; // Remove from local state to show committed value
          return next;
        });
        return; // Don't commit invalid values
      }
    }

    // For point types, validate all array elements
    if (config.type === "point") {
      if (Array.isArray(value)) {
        const hasInvalidValue = value.some((v) => {
          // Handle intermediate typing states
          if (typeof v === "string" && (v === "" || v === "-")) {
            return false; // Allow intermediate states during typing
          }
          const numValue = Number(v);
          return isNaN(numValue);
        });
        if (hasInvalidValue) {
          // Invalid point - revert to previous valid value
          setLocalValues((prev) => {
            const next = { ...prev };
            delete next[key]; // Remove from local state to show committed value
            return next;
          });
          return; // Don't commit invalid values
        }
      }
    }

    setControlValue(key, value);
    setLocalValues((prev) => {
      const next = { ...prev };
      delete next[key]; // Remove from local state once committed
      return next;
    });

    // Call the onChange callback if it exists
    if (typeof config.onChange === "function") {
      config.onChange(value, key);
    }
  };

  // Only reset focus if the keys of controls change
  const prevControlKeys = React.useRef(Object.keys(controls));
  React.useEffect(() => {
    const newKeys = Object.keys(controls);
    if (
      newKeys.length !== prevControlKeys.current.length ||
      newKeys.some((k, i) => k !== prevControlKeys.current[i])
    ) {
      setFocusedIndex(-1);
      prevControlKeys.current = newKeys;
    }
    setLocalValues({});
    setGroupStates({});
  }, [controls]);
  // Only focus input on keyboard event, not on mount/controls change
  const [shouldFocus, setShouldFocus] = React.useState(false);

  // Focus the current control when focusedIndex changes and shouldFocus is true
  React.useEffect(() => {
    if (shouldFocus && inputRefs.current[focusedIndex]) {
      const key = controlKeys[focusedIndex];
      const config = controls[key];
      if (
        config &&
        config.type === "point" &&
        Array.isArray(inputRefs.current[focusedIndex])
      ) {
        if (typeof focusedAxis[key] === "number") {
          inputRefs.current[focusedIndex][focusedAxis[key]]?.focus();
        }
      } else if (inputRefs.current[focusedIndex]?.focus) {
        inputRefs.current[focusedIndex].focus();
      }
      setShouldFocus(false);
    }
  }, [focusedIndex, controlKeys.length, shouldFocus, focusedAxis]);

  // A list can have its highlighted item chosen for it (config.activeIndex),
  // as the molecule search does from the arrow keys in its text box. Keep
  // that item in view as it moves.
  const activeListItems = controlKeys
    .map((key) =>
      controls[key]?.type === "list" ? (controls[key].activeIndex ?? -1) : "",
    )
    .join(",");
  React.useEffect(() => {
    const box = contentRef.current;
    const item = box?.querySelector('li[data-active="true"]');
    if (!item) return;
    const visible = box.getBoundingClientRect();
    const row = item.getBoundingClientRect();
    // 3px of room for the item's outline
    if (row.top - 3 < visible.top) {
      box.scrollTop -= visible.top - row.top + 3;
    } else if (row.bottom + 3 > visible.bottom) {
      box.scrollTop += row.bottom - visible.bottom + 3;
    }
  }, [activeListItems]);

  // Listen for keyboard events on the panel to trigger focus
  const handlePanelKeyDown = (e) => {
    // If the user is already typing inside a form control (input, textarea,
    // select, or any contenteditable element), don't steal focus to the
    // first registered input. This prevents the array textarea (and any
    // other unregistered inputs) from losing focus mid-keystroke.
    const target = e.target;
    if (target) {
      const tag = target.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable
      ) {
        return;
      }
    }
    // Just pass through to handleKeyDown - it will set shouldFocus as needed
    handleKeyDown(e);
  };

  // Keyboard navigation (skip disabled inputs)
  const handleKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      let next = focusedIndex + 1;
      while (
        next < controlKeys.length &&
        (controls[controlKeys[next]]?.disabled || !inputRefs.current[next])
      ) {
        next++;
      }
      if (next < controlKeys.length) {
        setFocusedIndex(next);
        setShouldFocus(true);
      }
      e.preventDefault();
    } else if (e.key === "ArrowUp") {
      let prev = focusedIndex - 1;
      while (
        prev >= 0 &&
        (controls[controlKeys[prev]]?.disabled || !inputRefs.current[prev])
      ) {
        prev--;
      }
      if (prev >= 0) {
        setFocusedIndex(prev);
        setShouldFocus(true); // Ensure focus is applied
      }
      e.preventDefault();
    } else {
      //only focus if focus is not already on an input to avoid interfering with typing
      if (focusedIndex === -1) {
        setFocusedIndex(0);
        setShouldFocus(true);
      }

      setShouldFocus(true);
    }
  };

  return (
    <div
      id={id}
      ref={panelRef}
      style={{
        ...panelVars,
        ...(collapsed
          ? { ...collapsedStyle, ...position }
          : {
              ...getPanelStyle(minWidth),
              ...position,
              width: panelSize.width,
              height: panelSize.height,
              maxHeight: panelSize.height,
              maxWidth: panelSize.width,
              overflowY: panelSize.height ? "clip" : undefined,
              top:
                (typeof position.top === "number"
                  ? position.top
                  : parseInt(position.top || 0, 10)) + collapsedOffset[1],
              left:
                (typeof position.left === "number"
                  ? position.left
                  : parseInt(position.left || 0, 10)) + collapsedOffset[0],
            }),
      }}
      tabIndex={-1}
    >
      {/* Collapsed panel */}
      {collapsed && (
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
          onClick={() => (setCollapsed(false), setContentCollapsed())}
          title={`Open ${title}`}
        >
          {React.createElement(collapsedIcon, { size: 18 })}
        </div>
      )}
      {/* Expanded panel */}
      {!collapsed && (
        <>
          {/* Collapse/expand arrow */}
          <button
            style={arrowButtonStyle}
            onClick={() => {
              setCollapsed((c) => !c);
            }}
            title="Collapse Panel"
          >
            <SettingsIcon size={15} />
          </button>
          {/* Panel header */}
          <div style={headerStyle}>
            <div style={panelTitleStyle}>{title}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              {badge && (
                <span style={badgeStyle} title={badge.title}>
                  {badge.label}
                </span>
              )}
              <button
                style={arrowButtonStyle}
                onClick={() => {
                  if (contentCollapsed) {
                    setContentCollapsed();
                    if (initialCollapsed) setCollapsed(false);
                  } else if (initialCollapsed) {
                    // Allow collapsing to icon only for panels that start collapsed
                    setCollapsed(true);
                  } else {
                    closeMenu();
                  }
                }}
                title={
                  contentCollapsed
                    ? "Open controls"
                    : initialCollapsed
                      ? "Collapse panel"
                      : "Active"
                }
              >
                <CaretDownIcon size={14} collapsed={contentCollapsed} />
              </button>
            </div>
          </div>
          {/* Controls */}
          {!contentCollapsed && (
            <div ref={contentRef} style={getControlListStyle(panelSize.height)}>
              {controlKeys.map((key, idx) => {
                const config = controls[key];

                // Skip controls that are children of groups
                if (config.type !== "group") {
                  const isGroupChild = controlKeys.some((groupKey) => {
                    const groupConfig = controls[groupKey];
                    return (
                      groupConfig?.type === "group" &&
                      Array.isArray(groupConfig.children) &&
                      groupConfig.children.includes(key)
                    );
                  });
                  if (isGroupChild) return null;
                }

                const label = config.label;
                const inputFullWidth = !label;
                const handleChange = (value) => {
                  // For types that should be deferred, only update local state
                  if (
                    config.type === "string" ||
                    config.type === "number" ||
                    config.type === "range" ||
                    config.type === "point"
                  ) {
                    handleLocalChange(key, value);
                  } else {
                    // For other types (boolean, select, color, etc.), commit immediately
                    setControlValue(key, value);
                    if (typeof config.onChange === "function") {
                      config.onChange(value, key);
                    }
                  }
                };

                // Get the current value - use local value if editing, otherwise committed value
                const currentValue = localValues.hasOwnProperty(key)
                  ? localValues[key]
                  : (controlValues[key] ?? config.value);
                const isFocused = focusedIndex === idx && !config.disabled;
                const isDisabled = config.disabled;
                const commonProps = {
                  ref: (el) => (inputRefs.current[idx] = el),
                  tabIndex: isDisabled ? -1 : 0,
                  onFocus: isDisabled
                    ? undefined
                    : (e) => {
                        setFocusedIndex(idx);
                        if (typeof e.target.select === "function") {
                          e.target.select(); // Only call for inputs/textareas
                        }
                      },
                  onBlur: () => {
                    commitChange(key, currentValue, config);
                  },
                  style: isDisabled
                    ? { ...inputStyle, ...inputDisabledStyle }
                    : isFocused
                      ? { ...inputStyle, ...inputFocusedStyle }
                      : inputStyle,
                  disabled: isDisabled,
                };
                switch (config.type) {
                  case "spacer":
                    return (
                      <div
                        key={key}
                        style={{
                          width: "100%",
                          minHeight: 1,
                          margin: "12px 0",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "stretch",
                        }}
                      >
                        <hr
                          style={{
                            border: 0,
                            borderTop: `1px solid ${
                              config.color || "var(--panel-separator)"
                            }`,
                            margin: 0,
                            width: "100%",
                          }}
                        />
                        <div style={{ height: config.height ?? 12 }} />
                      </div>
                    );
                  case "point":
                    return (
                      <div key={key} style={labelStyle}>
                        <span
                          style={{
                            width: 90,
                            color: isDisabled
                              ? inputDisabledStyle.color
                              : undefined,
                          }}
                        >
                          {label}:
                        </span>
                        {["X", "Y", "Z"].map((axis, axisIdx) => {
                          const currentArrayValue = localValues.hasOwnProperty(
                            key,
                          )
                            ? localValues[key]
                            : Array.isArray(controlValues[key])
                              ? controlValues[key]
                              : [0, 0, 0];

                          return (
                            <input
                              key={axis}
                              type="number"
                              value={currentArrayValue[axisIdx] ?? 0}
                              onChange={(e) => {
                                if (!isDisabled) {
                                  const val = Number(e.target.value);
                                  // Allow intermediate typing states
                                  if (
                                    e.target.value === "" ||
                                    e.target.value === "-"
                                  ) {
                                    const arr = [...currentArrayValue];
                                    arr[axisIdx] = e.target.value;
                                    handleLocalChange(key, arr);
                                  } else {
                                    const arr = [...currentArrayValue];
                                    arr[axisIdx] = val;
                                    handleLocalChange(key, arr);
                                  }
                                }
                              }}
                              onBlur={() => {
                                // Commit changes when leaving the input
                                const arr = [...currentArrayValue];
                                // Ensure all values are valid numbers
                                for (let i = 0; i < arr.length; i++) {
                                  const numValue = Number(arr[i]);
                                  // Only set to number if it's valid, otherwise use fallback
                                  if (!isNaN(numValue)) {
                                    arr[i] = numValue;
                                  } else {
                                    // Get the committed value from controlValues as fallback
                                    const committedValue = Array.isArray(
                                      controlValues[key],
                                    )
                                      ? controlValues[key][i]
                                      : 0;
                                    arr[i] = committedValue;
                                  }
                                }
                                commitChange(key, arr, config);

                                setFocusedAxis((fa) => ({
                                  ...fa,
                                  [key]: undefined,
                                }));
                              }}
                              onFocus={() => {
                                setFocusedAxis((fa) => ({
                                  ...fa,
                                  [key]: axisIdx, // Set to the axis you clicked
                                }));
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && !isDisabled) {
                                  const val = Number(e.target.value);
                                  const arr = [...currentArrayValue];
                                  arr[axisIdx] = val;
                                  commitChange(key, arr, config);
                                  e.preventDefault();
                                }
                              }}
                              {...commonProps}
                              style={
                                isDisabled
                                  ? {
                                      ...inputStyle,
                                      ...inputDisabledStyle,
                                      width: 50,
                                      marginRight: 4,
                                    }
                                  : focusedAxis[key] === axisIdx && isFocused
                                    ? {
                                        ...inputStyle,
                                        ...inputFocusedStyle,
                                        width: 50,
                                        marginRight: 4,
                                      }
                                    : {
                                        ...inputStyle,
                                        width: 50,
                                        marginRight: 4,
                                      }
                              }
                              ref={(el) => {
                                if (!inputRefs.current[idx])
                                  inputRefs.current[idx] = [];
                                inputRefs.current[idx][axisIdx] = el;
                              }}
                              tabIndex={isDisabled ? -1 : 0}
                              disabled={isDisabled}
                              aria-label={axis}
                            />
                          );
                        })}
                      </div>
                    );
                  case "number":
                    return (
                      <div key={key} style={{ ...labelStyle }}>
                        <span
                          style={{
                            width: inputFullWidth ? 0 : 90,
                            color: isDisabled
                              ? inputDisabledStyle.color
                              : undefined,
                          }}
                        >
                          {label}
                          {label ? ":" : ""}
                        </span>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            width: "100%",
                          }}
                        >
                          {/* type="text" rather than "number" so the caret
                              position is readable for the ▲/▼ jog step */}
                          <input
                            type="text"
                            inputMode="decimal"
                            value={currentValue ?? 0}
                            onChange={(e) => {
                              const raw = e.target.value;
                              const numValue = Number(raw);
                              // Keep the raw text for intermediate states while
                              // typing ("", "-", "1.", "1.50") so it isn't reformatted
                              handleLocalChange(
                                key,
                                raw.trim() !== "" && String(numValue) === raw
                                  ? numValue
                                  : raw,
                              );
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                const numValue = Number(e.target.value);
                                commitChange(key, numValue, config);
                                e.preventDefault();
                              }
                            }}
                            {...commonProps}
                            onBlur={(e) => {
                              const numValue = Number(e.target.value);
                              commitChange(key, numValue, config);
                            }}
                            style={{
                              ...inputStyle,
                              width: 70,
                              marginRight: 4,
                              ...(isDisabled ? inputDisabledStyle : {}),
                            }}
                          />
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: 2,
                            }}
                          >
                            <button
                              type="button"
                              style={{
                                width: 18,
                                height: 18,
                                padding: 0,
                                border: "none",
                                background: "#232832",
                                color: "#c4a3d5",
                                borderRadius: 2,
                                cursor: isDisabled ? "not-allowed" : "pointer",
                                opacity: isDisabled ? 0.5 : 1,
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                              disabled={isDisabled}
                              tabIndex={isDisabled ? -1 : 0}
                              aria-label="Increment"
                              // Keep focus (and the caret) in the input
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                if (isDisabled) return;
                                const input = inputRefs.current[idx];
                                const { value: newVal, placesFromPoint } =
                                  jogValue(
                                    input,
                                    currentValue,
                                    1,
                                    config.step ?? 1,
                                  );
                                handleLocalChange(key, newVal);
                                commitChange(key, newVal, config);
                                restoreCaret(input, placesFromPoint);
                              }}
                            >
                              ▲
                            </button>
                            <button
                              type="button"
                              style={{
                                width: 18,
                                height: 18,
                                padding: 0,
                                border: "none",
                                background: "#232832",
                                color: "#c4a3d5",
                                borderRadius: 2,
                                cursor: isDisabled ? "not-allowed" : "pointer",
                                opacity: isDisabled ? 0.5 : 1,
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                              disabled={isDisabled}
                              tabIndex={isDisabled ? -1 : 0}
                              aria-label="Decrement"
                              // Keep focus (and the caret) in the input
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                if (isDisabled) return;
                                const input = inputRefs.current[idx];
                                const { value: newVal, placesFromPoint } =
                                  jogValue(
                                    input,
                                    currentValue,
                                    -1,
                                    config.step ?? 1,
                                  );
                                handleLocalChange(key, newVal);
                                commitChange(key, newVal, config);
                                restoreCaret(input, placesFromPoint);
                              }}
                            >
                              ▼
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  case "list":
                    return (
                      <div
                        key={key}
                        style={{
                          ...labelStyle,
                          flexDirection: "column",
                          alignItems: "flex-start",
                        }}
                        tabIndex={0}
                        ref={(el) => (inputRefs.current[idx] = el)}
                        onFocus={() => setFocusedIndex(idx)}
                        onBlur={() =>
                          setFocusedListItem({
                            ...focusedListItem,
                            [key]: -1,
                          })
                        }
                        onKeyDown={(e) => {
                          // If a list item is focused, handle Arrow keys for items
                          const itemCount = config.value.length;
                          const itemIdx = focusedListItem[key];

                          if (itemIdx !== undefined && itemIdx !== -1) {
                            if (e.key === "ArrowDown") {
                              if (itemIdx < itemCount - 1) {
                                setFocusedListItem({
                                  ...focusedListItem,
                                  [key]: itemIdx + 1,
                                });
                                e.preventDefault();
                              } else {
                                // At last item, move to next input
                                setFocusedListItem({
                                  ...focusedListItem,
                                  [key]: -1,
                                });
                                if (idx < controlKeys.length - 1) {
                                  setFocusedIndex(idx + 1);
                                  inputRefs.current[idx + 1]?.focus();
                                }
                                e.preventDefault();
                              }
                            } else if (e.key === "ArrowUp") {
                              if (itemIdx > 0) {
                                setFocusedListItem({
                                  ...focusedListItem,
                                  [key]: itemIdx - 1,
                                });
                                e.preventDefault();
                              } else {
                                // At first item, move to previous input
                                setFocusedListItem({
                                  ...focusedListItem,
                                  [key]: -1,
                                });
                                if (idx > 0) {
                                  setFocusedIndex(idx - 1);
                                  inputRefs.current[idx - 1]?.focus();
                                }
                                e.preventDefault();
                              }
                            } else if (e.key === "Escape") {
                              setFocusedListItem({
                                ...focusedListItem,
                                [key]: -1,
                              });
                              inputRefs.current[idx]?.focus();
                              e.preventDefault();
                            } else if (e.key === "Enter") {
                              if (config.onItemClick && itemIdx !== -1) {
                                const item = config.value[itemIdx];
                                config.onItemClick(item, itemIdx, e);
                              }
                            }
                          } else {
                            // If no item is focused, ArrowDown moves to first item
                            if (e.key === "ArrowDown" && itemCount > 0) {
                              setFocusedListItem({
                                ...focusedListItem,
                                [key]: 0,
                              });
                              e.preventDefault();
                            } else if (e.key === "ArrowUp") {
                              // ArrowUp from input moves to previous input
                              if (idx > 0) {
                                setFocusedIndex(idx - 1);
                                inputRefs.current[idx - 1]?.focus();
                              }
                              e.preventDefault();
                            }
                          }
                        }}
                      >
                        <span
                          style={{
                            width: inputFullWidth ? 0 : 90,
                            color: isDisabled
                              ? inputDisabledStyle.color
                              : undefined,
                          }}
                        >
                          {label}
                          {label ? ":" : ""}
                        </span>
                        <ul
                          style={{
                            width: "100%",
                            padding: 0,
                            margin: 0,
                            listStyle: "none",
                          }}
                        >
                          {Array.isArray(config.value)
                            ? config.value.map((item, itemIdx) => (
                                <li
                                  key={itemIdx}
                                  tabIndex={-1}
                                  data-active={
                                    config.activeIndex === itemIdx
                                      ? "true"
                                      : undefined
                                  }
                                  style={{
                                    // An item the list's owner has picked
                                    // out (activeIndex) is the only one
                                    // highlighted: the one under the pointer
                                    // may just have scrolled there.
                                    background:
                                      (config.activeIndex >= 0
                                        ? config.activeIndex
                                        : focusedListItem[key]) === itemIdx
                                        ? "#292e3b"
                                        : undefined,
                                    outline:
                                      (config.activeIndex >= 0
                                        ? config.activeIndex
                                        : focusedListItem[key]) === itemIdx
                                        ? "2px solid var(--abundance-color-brightPurple)"
                                        : undefined,
                                    padding: "6px 10px",
                                    cursor: config.onItemClick
                                      ? "pointer"
                                      : "default",
                                  }}
                                  onClick={(e) => {
                                    if (config.onItemClick)
                                      config.onItemClick(item, itemIdx, e);
                                    setFocusedListItem({
                                      ...focusedListItem,
                                      [key]: -1,
                                    });
                                  }}
                                  onFocus={() =>
                                    setFocusedListItem({
                                      ...focusedListItem,
                                      [key]: itemIdx,
                                    })
                                  }
                                  onMouseOver={() => {
                                    if (config.onItemMouseOver)
                                      config.onItemMouseOver(item, itemIdx);
                                    setFocusedListItem({
                                      ...focusedListItem,
                                      [key]: itemIdx,
                                    });
                                  }}
                                  onMouseOut={() => {
                                    if (config.onItemMouseOut)
                                      config.onItemMouseOut(item, itemIdx);
                                    setFocusedListItem({
                                      ...focusedListItem,
                                      [key]: -1,
                                    });
                                  }}
                                  onKeyDown={(e) => {
                                    if (config.onItemKeyDown)
                                      config.onItemKeyDown(item, itemIdx, e);
                                  }}
                                  onBlur={() =>
                                    setFocusedListItem({
                                      ...focusedListItem,
                                      [key]: -1,
                                    })
                                  }
                                >
                                  {config.itemRenderer
                                    ? config.itemRenderer(item, itemIdx, {
                                        /* handlers */
                                      })
                                    : String(item)}
                                </li>
                              ))
                            : null}
                        </ul>
                      </div>
                    );

                  case "range":
                    return (
                      <div key={key} style={labelStyle}>
                        <span
                          style={{
                            width: 90,
                            color: isDisabled
                              ? inputDisabledStyle.color
                              : undefined,
                          }}
                        >
                          {label}:
                        </span>
                        <input
                          type="number"
                          value={currentValue ?? 0}
                          min={config.min}
                          max={config.max}
                          step={config.step}
                          onChange={(e) => {
                            const numValue = Number(e.target.value);
                            // Allow empty string for intermediate state while typing
                            if (
                              e.target.value === "" ||
                              e.target.value === "-"
                            ) {
                              handleLocalChange(key, e.target.value);
                            } else {
                              handleLocalChange(key, numValue);
                            }
                          }}
                          onBlur={(e) => {
                            let value = currentValue;
                            if (typeof value === "string") {
                              // If user left an empty string or dash, revert to last committed value
                              value = controlValues[key] ?? config.value ?? 0;
                            }
                            commitChange(key, value, config);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              let value = currentValue;
                              if (typeof value === "string") {
                                value = controlValues[key] ?? config.value ?? 0;
                              }
                              commitChange(key, value, config);
                              e.preventDefault();
                            }
                          }}
                          {...commonProps}
                        />
                      </div>
                    );
                  case "rangeSlider":
                    return (
                      <div key={key} style={labelStyle}>
                        <span
                          style={{
                            width: inputFullWidth ? 0 : "100px",
                            color: isDisabled
                              ? inputDisabledStyle.color
                              : undefined,
                            overflow: "clip",
                          }}
                          title={label}
                        >
                          {label}:
                        </span>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            width: "90%",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              flex: 1,
                              gap: 4,
                              width: "90%",
                            }}
                          >
                            <input
                              type="range"
                              value={currentValue ?? config.min ?? 0}
                              min={config.min ?? 0}
                              max={config.max ?? 100}
                              step={config.step ?? 1}
                              onChange={(e) => {
                                const numValue = Number(e.target.value);
                                handleChange(numValue);
                              }}
                              onMouseUp={(e) => {
                                const numValue = Number(e.target.value);
                                commitChange(key, numValue, config);
                              }}
                              onTouchEnd={(e) => {
                                const numValue = Number(e.target.value);
                                commitChange(key, numValue, config);
                              }}
                              disabled={isDisabled}
                              {...commonProps}
                              style={{
                                width: "95%",
                                cursor: isDisabled ? "not-allowed" : "pointer",
                                //accentColor: "var(--control-accent)",
                              }}
                            />
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                fontSize: 11,
                                color: "var(--control-text-muted)",
                              }}
                            >
                              <span>{config.min ?? 0}</span>
                              <span style={{ fontWeight: 600 }}>
                                {currentValue ?? config.min ?? 0}
                              </span>
                              <span>{config.max ?? 100}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  case "boolean":
                    return (
                      <div key={key} style={labelStyle}>
                        <span
                          style={{
                            width: 90,
                            // Shifts the label only, so checkboxes stay lined up
                            marginLeft: (config.indent ?? 0) * 16,
                            marginRight: (config.indent ?? 0) * -16,
                            color: isDisabled
                              ? inputDisabledStyle.color
                              : undefined,
                          }}
                        >
                          {label}:
                        </span>
                        <label
                          style={{
                            display: "flex",
                            alignItems: "center",
                            cursor: isDisabled ? "not-allowed" : "pointer",
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={!!controlValues[key]}
                            onChange={(e) => handleChange(e.target.checked)}
                            disabled={isDisabled}
                            style={{
                              position: "absolute",
                              opacity: 0,
                              width: 1,
                              height: 1,
                              pointerEvents: "none",
                            }}
                            ref={(el) => (inputRefs.current[idx] = el)}
                            tabIndex={isDisabled ? -1 : 0}
                          />
                          <span
                            style={{
                              width: checkboxStyle.width,
                              height: checkboxStyle.height,
                              marginLeft: checkboxStyle.marginLeft,
                              marginRight: checkboxStyle.marginRight,
                              borderRadius: 5,
                              border: `1px solid ${
                                !!controlValues[key]
                                  ? checkboxStyle.borderColor
                                  : "#888"
                              }`,
                              background: !!controlValues[key]
                                ? checkboxStyle.backgroundColor
                                : "#e4d3e7ff",
                              display: "inline-block",
                              position: "relative",
                              transition: "border 0.2s, background 0.2s",
                              boxSizing: "border-box",
                              opacity: isDisabled ? 0.7 : 1,
                            }}
                          >
                            {!!controlValues[key] && (
                              <svg
                                width={checkboxStyle.width}
                                height={checkboxStyle.height}
                                viewBox="0 0 18 18"
                                style={{
                                  position: "absolute",
                                  top: 0,
                                  left: 0,
                                }}
                              >
                                <polyline
                                  points="4,9 8,13 14,5"
                                  fill="none"
                                  stroke={checkboxStyle.accentColor}
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            )}
                          </span>
                        </label>
                      </div>
                    );
                  case "string":
                    return (
                      <div
                        key={key}
                        style={{
                          ...labelStyle,
                        }}
                      >
                        <span
                          style={{
                            width: inputFullWidth
                              ? 0
                              : panelRef.current
                                ? panelRef.current.offsetWidth * 0.4
                                : 90,
                            color: isDisabled
                              ? inputDisabledStyle.color
                              : undefined,
                            overflow: "clip",
                          }}
                          title={label}
                        >
                          {label}
                          {label ? ":" : ""}
                        </span>
                        {config.multiline ? (
                          <textarea
                            value={currentValue ?? ""}
                            onChange={(e) => handleChange(e.target.value)}
                            onBlur={(e) =>
                              commitChange(key, e.target.value, config)
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                commitChange(key, e.target.value, config);
                                e.preventDefault();
                              }
                            }}
                            rows={config.rows || 3}
                            style={{
                              ...inputStyle,
                              minHeight: 60,
                              resize: "vertical",
                              ...(isDisabled ? inputDisabledStyle : {}),
                              ...(isFocused ? inputFocusedStyle : {}),
                            }}
                            ref={(el) => (inputRefs.current[idx] = el)}
                            tabIndex={isDisabled ? -1 : 0}
                            disabled={isDisabled}
                          />
                        ) : (
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              width: "100%",
                            }}
                          >
                            <input
                              type="text"
                              value={currentValue ?? ""}
                              placeholder={config.placeholder}
                              onChange={(e) => {
                                handleChange(e.target.value);
                                // onChange waits for Enter or for focus to
                                // leave. A control that needs every
                                // keystroke, as a search box does, gives
                                // onInput as well.
                                if (typeof config.onInput === "function") {
                                  config.onInput(e.target.value, key);
                                }
                              }}
                              onBlur={(e) =>
                                commitChange(key, e.target.value, config)
                              }
                              onKeyDown={(e) => {
                                // A control can take keys for itself first,
                                // as the search box does to pick from its
                                // results, by calling preventDefault.
                                if (typeof config.onKeyDown === "function") {
                                  config.onKeyDown(e, key);
                                  if (e.defaultPrevented) return;
                                }
                                if (e.key === "Enter") {
                                  commitChange(key, e.target.value, config);
                                  e.preventDefault();
                                }
                              }}
                              {...commonProps}
                              style={{
                                ...inputStyle,
                                width:
                                  typeof config.onRemove === "function"
                                    ? 50
                                    : 70,
                                marginRight: 4,
                                ...(isDisabled ? inputDisabledStyle : {}),
                              }}
                            />
                            {!isNaN(Number(currentValue)) &&
                              currentValue !== "" && (
                                <div
                                  style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: 2,
                                  }}
                                >
                                  <button
                                    type="button"
                                    style={{
                                      width: 18,
                                      height: 9,
                                      padding: 0,
                                      border: "none",
                                      background: "#232832",
                                      color: "#c4a3d5",
                                      borderRadius: 2,
                                      cursor: isDisabled
                                        ? "not-allowed"
                                        : "pointer",
                                      opacity: isDisabled ? 0.5 : 1,
                                      display: "flex",
                                      alignItems: "center",
                                      justifyContent: "center",
                                    }}
                                    disabled={isDisabled}
                                    tabIndex={isDisabled ? -1 : 0}
                                    aria-label="Increment"
                                    // Keep focus (and the caret) in the input
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => {
                                      if (isDisabled) return;
                                      const input = inputRefs.current[idx];
                                      const { text: newText, placesFromPoint } =
                                        jogValue(input, currentValue, 1);
                                      handleChange(newText);
                                      commitChange(key, newText, config);
                                      restoreCaret(input, placesFromPoint);
                                    }}
                                  >
                                    ▲
                                  </button>
                                  <button
                                    type="button"
                                    style={{
                                      width: 18,
                                      height: 18,
                                      padding: 0,
                                      border: "none",
                                      background: "#232832",
                                      color: "#c4a3d5",
                                      borderRadius: 2,
                                      cursor: isDisabled
                                        ? "not-allowed"
                                        : "pointer",
                                      opacity: isDisabled ? 0.5 : 1,
                                      display: "flex",
                                      alignItems: "center",
                                      justifyContent: "center",
                                    }}
                                    disabled={isDisabled}
                                    tabIndex={isDisabled ? -1 : 0}
                                    aria-label="Decrement"
                                    // Keep focus (and the caret) in the input
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => {
                                      if (isDisabled) return;
                                      const input = inputRefs.current[idx];
                                      const { text: newText, placesFromPoint } =
                                        jogValue(input, currentValue, -1);
                                      handleChange(newText);
                                      commitChange(key, newText, config);
                                      restoreCaret(input, placesFromPoint);
                                    }}
                                  >
                                    ▼
                                  </button>
                                </div>
                              )}
                            {/* Trash can button appended to the right (optional) */}
                            {typeof config.onRemove === "function" && (
                              <button
                                type="button"
                                style={{
                                  width: 24,
                                  height: 24,
                                  marginLeft: 6,
                                  padding: 0,
                                  border: "none",
                                  background: "transparent",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  //cursor: isDisabled
                                  //</div>  ? "not-allowed"
                                  //  : "pointer",
                                  //opacity: isDisabled ? 0.5 : 1,
                                }}
                                disabled={false}
                                tabIndex={isDisabled ? -1 : 0}
                                aria-label="Remove"
                                onClick={() => {
                                  config.onRemove(key);
                                }}
                              >
                                <TrashCanIcon size={16} />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  case "color":
                    return (
                      <div key={key} style={labelStyle}>
                        <span
                          style={{
                            width: 90,
                            color: isDisabled
                              ? inputDisabledStyle.color
                              : undefined,
                          }}
                        >
                          {label}:
                        </span>
                        <input
                          type="color"
                          value={controlValues[key] ?? "#000000"}
                          onChange={(e) => handleChange(e.target.value)}
                          style={
                            isDisabled
                              ? { ...colorStyle, ...inputDisabledStyle }
                              : isFocused
                                ? { ...colorStyle, ...inputFocusedStyle }
                                : colorStyle
                          }
                          ref={(el) => (inputRefs.current[idx] = el)}
                          tabIndex={isDisabled ? -1 : 0}
                          onFocus={
                            isDisabled ? undefined : () => setFocusedIndex(idx)
                          }
                          onBlur={() => {}}
                          disabled={isDisabled}
                        />
                      </div>
                    );
                  case "label":
                    return (
                      <div key={key} style={labelStyle}>
                        <span
                          style={
                            config.bomItem
                              ? {
                                  // Bill of materials rows: the item name
                                  // takes the free space, the quantity and
                                  // link only what they need.
                                  flex: "1 1 auto",
                                  minWidth: 0,
                                  overflowWrap: "anywhere",
                                  color: "var(--control-text-muted)",
                                }
                              : {
                                  width: inputFullWidth ? 0 : 70,
                                  color: "var(--control-text-muted)",
                                  overflow: "clip",
                                }
                          }
                        >
                          {config.bomItem ? label : `${label}:`}
                        </span>
                        <span
                          style={{
                            fontSize: 14,
                            color: "var(--control-text-muted)",
                            ...(config.bomItem
                              ? {
                                  flex: "0 0 auto",
                                  minWidth: "3ch",
                                  textAlign: "right",
                                }
                              : { flex: "1 1 0" }),
                          }}
                        >
                          {currentValue ?? config.value ?? ""}
                        </span>
                        {(config.sourceLink || config.bomItem) && (
                          <button
                            type="button"
                            disabled={!config.sourceLink}
                            aria-hidden={!config.sourceLink || undefined}
                            tabIndex={config.sourceLink ? undefined : -1}
                            style={{
                              // A bill of materials row without a link keeps
                              // the button's space so quantities line up.
                              visibility: config.sourceLink
                                ? "visible"
                                : "hidden",
                              fontWeight: 600,
                              background: "#3e7aff",
                              color: "#fff",
                              border: "none",
                              borderRadius: 4,
                              padding: "4px 12px",
                              fontSize: 14,
                              cursor: "pointer",
                              flex: "0 0 auto",
                            }}
                            title={`Link to ${label}`}
                            onClick={() => {
                              if (typeof window !== "undefined") {
                                window.open(
                                  config.sourceLink,
                                  "_blank",
                                  "noopener,noreferrer",
                                );
                              }
                            }}
                          >
                            Link
                          </button>
                        )}
                      </div>
                    );
                  case "select":
                    return (
                      <div key={key} style={labelStyle}>
                        <span
                          style={{
                            width: inputFullWidth ? 0 : 70,
                            color: isDisabled
                              ? inputDisabledStyle.color
                              : undefined,
                            overflow: "clip",
                          }}
                        >
                          {label}:
                        </span>
                        <select
                          value={
                            controlValues[key] ??
                            (Array.isArray(config.options)
                              ? config.options[0]
                              : Object.keys(config.options)[0])
                          }
                          onChange={(e) => {
                            // Fallback to previous value if value is empty/null/undefined
                            let value = e.target.value;
                            if (!value) {
                              value =
                                controlValues[key] ??
                                (Array.isArray(config.options)
                                  ? config.options[0]
                                  : Object.keys(config.options)[0]) ??
                                "";
                            }
                            handleChange(value);
                          }}
                          onKeyDown={(e) => {}}
                          onBlur={() => {}}
                          {...commonProps}
                        >
                          {Array.isArray(config.options)
                            ? config.options.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))
                            : Object.entries(config.options).map(
                                ([val, label]) => (
                                  <option key={val} value={val}>
                                    {label}
                                  </option>
                                ),
                              )}
                        </select>
                      </div>
                    );
                  case "array":
                    return (
                      <ArrayInputControl
                        key={key}
                        value={Array.isArray(currentValue) ? currentValue : []}
                        label={label}
                        isDisabled={isDisabled}
                        elementType={config.elementType}
                        onCommit={(newArr) => commitChange(key, newArr, config)}
                        inputStyle={inputStyle}
                        inputDisabledStyle={inputDisabledStyle}
                        inputFocusedStyle={inputFocusedStyle}
                        labelStyle={labelStyle}
                      />
                    );
                  case "button":
                    return (
                      <div key={key} style={labelStyle}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            width: "100%",
                          }}
                        >
                          <button
                            style={{
                              ...(isDisabled
                                ? {
                                    ...inputStyle,
                                    ...inputDisabledStyle,
                                    cursor: "not-allowed",
                                    fontWeight: 600,
                                    background: "#3e7aff",
                                    color: "#fff",
                                    border: "none",
                                    padding: "6px 16px",
                                  }
                                : isFocused
                                  ? {
                                      ...inputStyle,
                                      ...inputFocusedStyle,
                                      cursor: "pointer",
                                      fontWeight: 600,
                                      background: "#3e7aff",
                                      color: "#fff",
                                      padding: "6px 16px",
                                    }
                                  : {
                                      ...inputStyle,
                                      cursor: "pointer",
                                      fontWeight: 600,
                                      background: "#3e7aff",
                                      color: "#fff",
                                      border: "none",
                                      padding: "6px 16px",
                                    }),
                              ...(config.lowOpacity ? { opacity: 0.5 } : {}),
                            }}
                            title={
                              config.title ||
                              label ||
                              (typeof config.label === "string"
                                ? config.label
                                : undefined) ||
                              "Button"
                            }
                            onClick={() => {
                              if (typeof config.onClick === "function") {
                                config.onClick(key);
                              }
                            }}
                            ref={(el) => (inputRefs.current[idx] = el)}
                            tabIndex={isDisabled ? -1 : 0}
                            onFocus={
                              isDisabled
                                ? undefined
                                : () => setFocusedIndex(idx)
                            }
                            onBlur={() => {}}
                            disabled={isDisabled}
                          >
                            {config.icon ? config.icon : label || "Button"}
                          </button>
                          {/* Eye icon appended to the right (optional) */}
                          {config.eyeIcon && (
                            <button
                              type="button"
                              style={{
                                width: 24,
                                height: 24,
                                marginLeft: 6,
                                padding: 0,
                                border: `2px solid ${
                                  activeEye[key] ? "#1850bef1" : "transparent"
                                }`,

                                background: activeEye[key]
                                  ? "#e0e5ef"
                                  : "transparent", // Example: highlight when active
                                borderRadius: "20%",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: isDisabled ? "not-allowed" : "pointer",
                                opacity: isDisabled ? 0.5 : 1,
                              }}
                              disabled={isDisabled}
                              tabIndex={isDisabled ? -1 : 0}
                              aria-label="Preview"
                              onClick={() => {
                                // Only one part can be previewed at a time, so
                                // selecting an eye clears any other selected eye.
                                setActiveEye((prev) =>
                                  prev[key] ? {} : { [key]: true },
                                );
                                if (typeof config.eyeIcon === "function") {
                                  config.eyeIcon(key);
                                }
                              }}
                              title={`Preview ${label}`}
                            >
                              <EyeIcon size={16} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  case "fileRow":
                    return (
                      <div key={key} style={labelStyle}>
                        <FileRow
                          config={{
                            ...config,
                            disabled: isDisabled,
                            eyeActive: Boolean(activeEye[key]),
                            onEye: () => {
                              // Only one part can be previewed at a time.
                              setActiveEye((prev) =>
                                prev[key] ? {} : { [key]: true },
                              );
                              if (typeof config.eyeIcon === "function") {
                                config.eyeIcon(key);
                              }
                            },
                          }}
                        />
                      </div>
                    );
                  case "buttongroup":
                    return (
                      <div
                        key={key}
                        style={label ? { ...labelStyle, gap: 6 } : labelStyle}
                        role={label ? "group" : undefined}
                        aria-label={label || undefined}
                      >
                        {/* Optional row label, for side-by-side choices */}
                        {label ? (
                          <span style={{ flex: "none", width: 62 }}>
                            {label}:
                          </span>
                        ) : null}
                        {config.buttons.map((btn, i) => {
                          const btnDisabled = isDisabled || btn.disabled;
                          return (
                            <button
                              key={btn.key || i}
                              style={{
                                cursor: btnDisabled ? "not-allowed" : "pointer",
                                fontWeight: 600,
                                background: "#3e7aff",
                                color: "#c4c4c4ff",
                                border: "none",
                                padding: "6px 16px",
                                borderRadius: 4,
                                ...inputStyle,
                                ...(btnDisabled ? inputDisabledStyle : {}),
                                // A choice that doesn't apply is hatched
                                ...(btn.disabled
                                  ? {
                                      backgroundImage:
                                        "repeating-linear-gradient(135deg, transparent 0 5px, rgba(255, 255, 255, 0.07) 5px 10px)",
                                    }
                                  : {}),
                                ...(btn.selected
                                  ? {
                                      border:
                                        "1px solid var(--abundance-color-lightPurple)",
                                      background:
                                        "var(--abundance-color-transparentHighlight)",
                                      color: "#ffffff",
                                    }
                                  : {}),
                                ...(btn.ghostStyle
                                  ? { background: "#d3d3d3ff" }
                                  : {}),
                                ...(btn.lowOpacity ? { opacity: 0.5 } : {}),
                              }}
                              title={
                                btn.title ||
                                (typeof btn.label === "string"
                                  ? btn.label
                                  : undefined) ||
                                "Button"
                              }
                              aria-pressed={
                                btn.selected === undefined
                                  ? undefined
                                  : Boolean(btn.selected)
                              }
                              onClick={() => {
                                if (
                                  !btnDisabled &&
                                  typeof btn.onClick === "function"
                                ) {
                                  btn.onClick(btn.key || i);
                                }
                              }}
                              disabled={btnDisabled}
                              tabIndex={btnDisabled ? -1 : 0}
                            >
                              {btn.icon ? btn.icon : btn.label || "Button"}
                            </button>
                          );
                        })}
                      </div>
                    );
                  case "note":
                    return (
                      <div
                        key={key}
                        style={{
                          ...labelStyle,
                          fontSize: 12,
                          fontWeight: 400,
                          color: "var(--control-text-muted)",
                        }}
                      >
                        {config.value}
                      </div>
                    );
                  case "markdown":
                    return (
                      <div
                        key={key}
                        style={{
                          ...labelStyle,
                          flexDirection: "column",
                          alignItems: "flex-start",
                        }}
                      >
                        <div
                          style={{
                            width: "90%",
                            padding: "8px 12px",
                            fontSize: 14,
                            borderRadius: 4,
                            border: "1px solid #333741",
                            background: "#242834",
                            color: "#e0e5ef",
                            maxHeight: config.maxHeight || "300px",
                            overflowY: "auto",
                            lineHeight: "1.6",
                          }}
                        >
                          <ReactMarkdown
                            components={{
                              h1: ({ ...props }) => (
                                <h1
                                  style={{
                                    fontSize: "1.5em",
                                    fontWeight: 600,
                                    marginTop: "16px",
                                    marginBottom: "8px",
                                    color: "#c4a3d5",
                                  }}
                                  {...props}
                                />
                              ),
                              h2: ({ ...props }) => (
                                <h2
                                  style={{
                                    fontSize: "1.3em",
                                    fontWeight: 600,
                                    marginTop: "14px",
                                    marginBottom: "8px",
                                    color: "#dec9e0",
                                  }}
                                  {...props}
                                />
                              ),
                              h3: ({ ...props }) => (
                                <h3
                                  style={{
                                    fontSize: "1.15em",
                                    fontWeight: 600,
                                    marginTop: "12px",
                                    marginBottom: "6px",
                                    color: "#dec9e0",
                                  }}
                                  {...props}
                                />
                              ),
                              p: ({ ...props }) => (
                                <p
                                  style={{ marginTop: 0, marginBottom: "12px" }}
                                  {...props}
                                />
                              ),
                              ul: ({ ...props }) => (
                                <ul
                                  style={{
                                    paddingLeft: "1.5em",
                                    marginTop: 0,
                                    marginBottom: "12px",
                                  }}
                                  {...props}
                                />
                              ),
                              ol: ({ ...props }) => (
                                <ol
                                  style={{
                                    paddingLeft: "1.5em",
                                    marginTop: 0,
                                    marginBottom: "12px",
                                  }}
                                  {...props}
                                />
                              ),
                              li: ({ ...props }) => (
                                <li
                                  style={{ marginTop: "0.25em" }}
                                  {...props}
                                />
                              ),
                              code: ({ inline, ...props }) =>
                                inline ? (
                                  <code
                                    style={{
                                      padding: "0.2em 0.4em",
                                      fontSize: "85%",
                                      backgroundColor:
                                        "rgba(196, 163, 213, 0.2)",
                                      borderRadius: "3px",
                                      color: "#c4a3d5",
                                    }}
                                    {...props}
                                  />
                                ) : (
                                  <code
                                    style={{
                                      display: "block",
                                      padding: "12px",
                                      fontSize: "85%",
                                      backgroundColor: "#3f4243",
                                      borderRadius: "4px",
                                      marginBottom: "12px",
                                      color: "#e0e5ef",
                                      overflowX: "auto",
                                    }}
                                    {...props}
                                  />
                                ),
                              strong: ({ ...props }) => (
                                <strong
                                  style={{ fontWeight: 600, color: "#c4a3d5" }}
                                  {...props}
                                />
                              ),
                              em: ({ ...props }) => (
                                <em
                                  style={{
                                    fontStyle: "italic",
                                    color: "#dec9e0",
                                  }}
                                  {...props}
                                />
                              ),
                              a: ({ ...props }) => (
                                <a
                                  style={{
                                    color: "#be3fe5",
                                    textDecoration: "none",
                                  }}
                                  {...props}
                                />
                              ),
                            }}
                          >
                            {currentValue || ""}
                          </ReactMarkdown>
                        </div>
                      </div>
                    );
                  case "group":
                    const groupCollapsed =
                      groupStates?.[key] ?? config.defaultCollapsed ?? false;
                    const toggleGroup = () => {
                      setGroupStates((prev) => ({
                        ...prev,
                        [key]: !(
                          prev?.[key] ??
                          config.defaultCollapsed ??
                          false
                        ),
                      }));
                    };
                    return (
                      <div key={key} style={{ margin: "8px 0" }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            padding: "6px 8px",
                            backgroundColor: "#292e3b",
                            border: "1px solid var(--panel-separator)",
                            borderRadius: "4px",
                            cursor: "pointer",
                            userSelect: "none",
                          }}
                          onClick={toggleGroup}
                        >
                          <CaretDownIcon size={12} collapsed={groupCollapsed} />
                          <span
                            style={{
                              marginLeft: "6px",
                              fontWeight: 600,
                              fontSize: "13px",
                              color: "var(--control-text)",
                            }}
                          >
                            {config.label || "Group"}
                          </span>
                        </div>
                        {!groupCollapsed && config.children && (
                          <div
                            style={{
                              marginLeft: "12px",
                              marginTop: "6px",
                              borderLeft: "2px solid var(--panel-separator)",
                              paddingLeft: "8px",
                            }}
                          >
                            {config.children.map((childKey) => {
                              const childConfig = controls[childKey];
                              if (!childConfig) return null;

                              // Render child controls using the same logic as main controls
                              const childLabel = childConfig.label;
                              const childInputFullWidth = !childLabel;
                              const childHandleChange = (value) => {
                                if (
                                  childConfig.type === "string" ||
                                  childConfig.type === "number" ||
                                  childConfig.type === "range" ||
                                  childConfig.type === "point"
                                ) {
                                  handleLocalChange(childKey, value);
                                } else {
                                  setControlValue(childKey, value);
                                  if (
                                    typeof childConfig.onChange === "function"
                                  ) {
                                    childConfig.onChange(value, childKey);
                                  }
                                }
                              };

                              const childCurrentValue =
                                localValues.hasOwnProperty(childKey)
                                  ? localValues[childKey]
                                  : (controlValues[childKey] ??
                                    childConfig.value);
                              const childIsDisabled = childConfig.disabled;

                              return (
                                <div
                                  key={childKey}
                                  style={{
                                    ...labelStyle,
                                    marginTop: "6px",
                                  }}
                                >
                                  {childConfig.type === "spacer" ? (
                                    <hr
                                      style={{
                                        border: 0,
                                        borderTop:
                                          "1px solid var(--panel-separator)",
                                        margin: "6px 0",
                                        width: "100%",
                                      }}
                                    />
                                  ) : (
                                    <>
                                      <span
                                        style={{
                                          width: childInputFullWidth ? 0 : 80,
                                          color: childIsDisabled
                                            ? inputDisabledStyle.color
                                            : undefined,
                                        }}
                                      >
                                        {childLabel}
                                        {childLabel ? ":" : ""}
                                      </span>
                                      {childConfig.type === "string" && (
                                        <input
                                          type="text"
                                          value={childCurrentValue ?? ""}
                                          onChange={(e) =>
                                            childHandleChange(e.target.value)
                                          }
                                          onBlur={() =>
                                            commitChange(
                                              childKey,
                                              childCurrentValue,
                                              childConfig,
                                            )
                                          }
                                          style={{
                                            ...inputStyle,
                                            ...(childIsDisabled
                                              ? inputDisabledStyle
                                              : {}),
                                          }}
                                          disabled={childIsDisabled}
                                        />
                                      )}
                                      {childConfig.type === "number" && (
                                        <input
                                          type="number"
                                          value={childCurrentValue ?? 0}
                                          onChange={(e) =>
                                            childHandleChange(
                                              e.target.value === ""
                                                ? ""
                                                : Number(e.target.value),
                                            )
                                          }
                                          onBlur={() =>
                                            commitChange(
                                              childKey,
                                              childCurrentValue,
                                              childConfig,
                                            )
                                          }
                                          style={{
                                            ...inputStyle,
                                            ...(childIsDisabled
                                              ? inputDisabledStyle
                                              : {}),
                                          }}
                                          disabled={childIsDisabled}
                                        />
                                      )}
                                      {childConfig.type === "boolean" && (
                                        <input
                                          type="checkbox"
                                          checked={childCurrentValue ?? false}
                                          onChange={(e) =>
                                            childHandleChange(e.target.checked)
                                          }
                                          style={{
                                            ...inputStyle,
                                            width: "auto",
                                          }}
                                          disabled={childIsDisabled}
                                        />
                                      )}
                                      {childConfig.type === "select" && (
                                        <select
                                          value={childCurrentValue ?? ""}
                                          onChange={(e) =>
                                            childHandleChange(e.target.value)
                                          }
                                          style={{
                                            ...selectStyle,
                                            ...(childIsDisabled
                                              ? inputDisabledStyle
                                              : {}),
                                          }}
                                          disabled={childIsDisabled}
                                        >
                                          {childConfig.options?.map((opt) => (
                                            <option key={opt} value={opt}>
                                              {opt}
                                            </option>
                                          ))}
                                        </select>
                                      )}
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  default:
                    return null;
                }
              })}
              {/* Debug values 
              <div
                style={{
                  marginTop: 18,
                  background: "#202428",
                  padding: "10px 8px",
                  borderRadius: 6,
                  fontSize: 13,
                  color: "#b8bfd1",
                  wordBreak: "break-all",
                  opacity: 0.8,
                }}
              >
                <strong style={{ color: "#6c8cff", fontWeight: 600 }}>
                  Values:
                </strong>
                <pre
                  style={{
                    fontFamily: "Fira Mono, Menlo, monospace",
                    margin: 0,
                  }}
                >
                  {JSON.stringify(filteredControlValues, null, 2)}
                </pre>
              </div>*/}
            </div>
          )}
        </>
      )}
      {/* Resize handle: bottom-right corner, inside the strip below the list */}
      {!collapsed && (
        <div
          style={{
            position: "absolute",
            right: 0,
            bottom: 0,
            width: 44,
            height: RESIZE_HANDLE_STRIP,
            cursor: "nwse-resize",
            zIndex: 20,
            background: "transparent",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "flex-end",
            userSelect: "none",
            touchAction: "none",
          }}
          onMouseDown={handleResizeMouseDown}
          onTouchStart={handleResizeTouchStart}
        >
          <svg width="18" height="18" style={{ pointerEvents: "none" }}>
            <path
              d="M4,15 Q15,15 15,4"
              fill="none"
              stroke="#626163"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </svg>
        </div>
      )}
    </div>
  );
});
