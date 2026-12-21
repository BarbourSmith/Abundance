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
  createContext,
  useContext,
  use,
} from "react";
import { useControls } from "../../hooks/useControls";
import ReactMarkdown from "react-markdown";
import TrashCanIcon from "../icons/TrashCanIcon";
import FileRow from "./FileRow.jsx";
import HighlightRow from "./HighlightRow.jsx";
import ForkStatusRow from "./ForkStatusRow.jsx";
import { jogValue, restoreCaret } from "../../utils/caretJog";
import {
  sliderPosition,
  sliderTrack,
  sliderValue,
} from "../../js/rangeSlider.js";
import { max } from "mathjs";
import useMoreBelow from "../../hooks/useMoreBelow.js";
import GlobalVariables from "../../js/globalvariables.js";
import "../../styles/SimpleControlPanel.css";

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

export const CaretDownIcon = ({ size = 12, collapsed }) => (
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

// Height of the strip at the bottom of the panel that holds the resize handle.
// The control list always ends above it, so the handle never covers a control
// (it used to sit over the list and swallow clicks on the last row's right-hand
// buttons, such as a Gcode file's Send button).
const RESIZE_HANDLE_STRIP = 24;

// The list's padding counts in its max height (box-sizing: border-box):
// 39px header, 3px slack, then the resize handle's strip.
const getControlListMaxHeight = (panelHeight) =>
  `${panelHeight - 42 - RESIZE_HANDLE_STRIP}px`;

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
}) {
  const incoming = Array.isArray(value) ? value : [];
  const committedText = incoming.join("\n");

  // Local text buffer while the user is typing. `null` means "show committed".
  const [draft, setDraft] = useState(null);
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

  return (
    <div className="scp-row scp-row--array">
      <span className="scp-label--muted">{label}:</span>
      <div className="scp-array">
        <div ref={gutterRef} className="scp-array-gutter" aria-hidden="true">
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
          onBlur={handleBlur}
          onScroll={handleScroll}
          spellCheck={false}
          className="scp-input scp-array-text"
          placeholder="One value per line"
        />
      </div>
    </div>
  );
}

/** The nearest number a number control allows. */
function withinLimits(value, { min = -Infinity, max = Infinity, whole }) {
  return Math.min(max, Math.max(min, whole ? Math.round(value) : value));
}

/**
 * Draws each control, with a heading and the rows that belong to it together
 * in a card.
 */
function inSections(keys, controls, draw) {
  const drawn = [];
  let section = null;
  keys.forEach((key, idx) => {
    const { type, inSection } = controls[key];
    if (type === "heading") {
      section = { key, rows: [] };
      drawn.push(section);
    } else if (type !== "part" && !inSection) {
      section = null;
    }
    (section?.rows ?? drawn).push(draw(key, idx));
  });
  return drawn.map((item) =>
    item?.rows ? (
      <section key={item.key} className="scp-section">
        {item.rows}
      </section>
    ) : (
      item
    ),
  );
}

/** Whether panels stack in a PanelDock instead of floating. */
export const PanelDockContext = createContext(false);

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
    embedded = false, // only the controls: what it's in has the title
    badge, // optional { label, title } shown at the right of the header
  },
  ref,
) {
  const docked = useContext(PanelDockContext) || embedded;
  // Collapsed panel state
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [activeEye, setActiveEye] = useState({});
  // The 3D view can also go back to the model from outside this panel
  useEffect(() => {
    const onChange = () => {
      if (!GlobalVariables.topLevelMolecule?.previewedFile?.()) {
        setActiveEye({});
      }
    };
    window.addEventListener("file-preview-changed", onChange);
    return () => window.removeEventListener("file-preview-changed", onChange);
  }, []);
  const [groupStates, setGroupStates] = useState({});
  // Resizing state
  const [panelSize, setPanelSize] = useState({
    width: minWidth,
    height: maxHeight,
  });
  const panelRef = React.useRef();
  const contentRef = React.useRef();
  const [moreBelow, scrollDown] = useMoreBelow(contentRef);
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
    // Only run on first mount, when controls/content change, or when the window
    // (a phone being turned) leaves a different amount of room
    // eslint-disable-next-line
  }, [controls, collapsed, contentCollapsed, maxHeight, docked]);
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

  // Docked panels scroll together: bring the top of a newly opened one, or of
  // the atom just selected, into view
  useEffect(() => {
    if (docked && !collapsed) {
      const list = panelRef.current.closest(".panel-dock-list");
      if (list) {
        list.scrollTop +=
          panelRef.current.getBoundingClientRect().top -
          list.getBoundingClientRect().top;
      }
    }
  }, [docked, collapsed, title]);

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
    if (config.type === "number") {
      const allowed = withinLimits(value, config);
      if (allowed !== value) {
        value = allowed;
        handleLocalChange(key, value); // show what was taken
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
      className={
        embedded
          ? "scp scp--embedded"
          : docked
            ? "scp scp--docked"
            : collapsed
              ? "scp scp--collapsed"
              : "scp"
      }
      style={{
        ...(docked
          ? {}
          : collapsed
            ? position
            : {
                minWidth,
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
      {docked && !embedded && (
        <button
          type="button"
          className="scp-docked-header"
          aria-expanded={!collapsed}
          onClick={() => (collapsed ? setContentCollapsed() : closeMenu())}
        >
          {React.createElement(collapsedIcon, { size: 18 })}
          <span className="scp-title">{title}</span>
          {badge && (
            <span className="scp-badge" title={badge.title}>
              {badge.label}
            </span>
          )}
          <CaretDownIcon size={18} collapsed={collapsed} />
        </button>
      )}
      {/* Collapsed panel */}
      {collapsed && !docked && (
        <div
          className="scp-collapsed-target"
          onClick={() => (setCollapsed(false), setContentCollapsed())}
          title={`Open ${title}`}
        >
          {React.createElement(collapsedIcon, { size: 18 })}
        </div>
      )}
      {/* Expanded panel */}
      {!collapsed && (
        <>
          {!docked && (
            <>
              {/* Collapse/expand arrow */}
              <button
                className="scp-corner-button"
                onClick={() => {
                  setCollapsed((c) => !c);
                }}
                title="Collapse Panel"
              >
                <SettingsIcon size={15} />
              </button>
              {/* Panel header */}
              <div className="scp-header">
                <div className="scp-title">{title}</div>
                <div className="scp-header-actions">
                  {badge && (
                    <span className="scp-badge" title={badge.title}>
                      {badge.label}
                    </span>
                  )}
                  <button
                    className="scp-corner-button"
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
            </>
          )}
          {/* Controls */}
          {!contentCollapsed && (
            <div
              ref={contentRef}
              className="scp-list"
              style={{
                maxHeight: docked
                  ? undefined
                  : getControlListMaxHeight(panelSize.height),
              }}
            >
              {inSections(controlKeys, controls, (key, idx) => {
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
                  className: "scp-input",
                  disabled: isDisabled,
                };
                switch (config.type) {
                  case "spacer":
                    return (
                      <div key={key} className="scp-spacer">
                        <hr
                          style={
                            config.color
                              ? { borderTopColor: config.color }
                              : undefined
                          }
                        />
                        <div style={{ height: config.height ?? 12 }} />
                      </div>
                    );
                  case "point":
                    return (
                      <div key={key} className="scp-row">
                        <span
                          className={`scp-label${isDisabled ? " is-disabled" : ""}`}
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
                              className="scp-input scp-input--axis"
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
                      <div key={key} className="scp-row">
                        <span
                          className={`scp-label${inputFullWidth ? " scp-label--none" : ""}${isDisabled ? " is-disabled" : ""}`}
                        >
                          {label}
                          {label ? ":" : ""}
                        </span>
                        <div className="scp-field">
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
                            className="scp-input scp-input--number"
                          />
                          <div className="scp-jog">
                            <button
                              type="button"
                              className="scp-jog-button"
                              disabled={
                                isDisabled ||
                                (config.max !== undefined &&
                                  Number(currentValue) >= config.max)
                              }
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
                              className="scp-jog-button"
                              disabled={
                                isDisabled ||
                                (config.min !== undefined &&
                                  Number(currentValue) <= config.min)
                              }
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
                        className="scp-row scp-row--column"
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
                          className={`scp-label${inputFullWidth ? " scp-label--none" : ""}${isDisabled ? " is-disabled" : ""}`}
                        >
                          {label}
                          {label ? ":" : ""}
                        </span>
                        <ul className="scp-items">
                          {Array.isArray(config.value)
                            ? config.value.map((item, itemIdx) => (
                                <li
                                  key={itemIdx}
                                  tabIndex={-1}
                                  className={`scp-item${config.onItemClick ? " scp-item--clickable" : ""}${focusedListItem[key] === itemIdx ? " is-active" : ""}`}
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
                      <div key={key} className="scp-row">
                        <span
                          className={`scp-label${isDisabled ? " is-disabled" : ""}`}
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
                  case "rangeSlider": {
                    // Runs past max when max isn't a whole number of steps
                    // from min, so that both ends can be reached
                    const track = sliderTrack(
                      config.min ?? 0,
                      config.max ?? 100,
                      config.step,
                    );
                    const shownValue = currentValue ?? track.min;
                    const valueAt = (e) =>
                      sliderValue(Number(e.target.value), track);
                    return (
                      <div key={key} className="scp-row">
                        <span
                          className={`scp-label scp-label--wide${inputFullWidth ? " scp-label--none" : ""}${isDisabled ? " is-disabled" : ""}`}
                          title={label}
                        >
                          {label}:
                        </span>
                        <div className="scp-range">
                          <div className="scp-range-stack">
                            <input
                              type="range"
                              value={sliderPosition(shownValue, track)}
                              min={track.min}
                              max={track.end}
                              step={track.step}
                              aria-valuetext={String(shownValue)}
                              onChange={(e) => {
                                handleChange(valueAt(e));
                              }}
                              onMouseUp={(e) => {
                                commitChange(key, valueAt(e), config);
                              }}
                              onTouchEnd={(e) => {
                                commitChange(key, valueAt(e), config);
                              }}
                              disabled={isDisabled}
                              {...commonProps}
                              className="scp-range-input"
                            />
                            <div className="scp-range-scale">
                              <span>{config.min ?? 0}</span>
                              <span className="scp-range-value">
                                {shownValue}
                              </span>
                              <span>{config.max ?? 100}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  }
                  case "boolean":
                    return (
                      <HighlightRow
                        key={key}
                        className="scp-row"
                        onHighlight={config.onHighlight}
                      >
                        <span
                          className={`scp-label${isDisabled ? " is-disabled" : ""}`}
                          style={{
                            // Shifts the label only, so checkboxes stay lined up
                            marginLeft: (config.indent ?? 0) * 16,
                            marginRight: (config.indent ?? 0) * -16,
                          }}
                        >
                          {label}:
                        </span>
                        <label
                          className={`scp-toggle${isDisabled ? " is-disabled" : ""}`}
                        >
                          <input
                            type="checkbox"
                            checked={!!controlValues[key]}
                            onChange={(e) => handleChange(e.target.checked)}
                            disabled={isDisabled}
                            className="scp-toggle-input"
                            ref={(el) => (inputRefs.current[idx] = el)}
                            tabIndex={isDisabled ? -1 : 0}
                          />
                          <span
                            className={`scp-toggle-box${controlValues[key] ? " is-checked" : ""}`}
                          >
                            {!!controlValues[key] && (
                              <svg width={30} height={18} viewBox="0 0 18 18">
                                <polyline
                                  points="4,9 8,13 14,5"
                                  fill="none"
                                  stroke="white"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            )}
                          </span>
                        </label>
                      </HighlightRow>
                    );
                  case "string":
                    return (
                      <div key={key} className="scp-row">
                        <span
                          className={`scp-label scp-label--clip${isDisabled ? " is-disabled" : ""}`}
                          style={{
                            // Labels take 40% of the panel's current width
                            width: inputFullWidth
                              ? 0
                              : panelRef.current
                                ? panelRef.current.offsetWidth * 0.4
                                : 90,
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
                            className="scp-input scp-input--multiline"
                            ref={(el) => (inputRefs.current[idx] = el)}
                            tabIndex={isDisabled ? -1 : 0}
                            disabled={isDisabled}
                          />
                        ) : (
                          <div className="scp-field">
                            <input
                              type="text"
                              value={currentValue ?? ""}
                              placeholder={config.placeholder}
                              onChange={(e) => handleChange(e.target.value)}
                              onBlur={(e) =>
                                commitChange(key, e.target.value, config)
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  commitChange(key, e.target.value, config);
                                  e.preventDefault();
                                }
                              }}
                              {...commonProps}
                              className={`scp-input scp-input--number${typeof config.onRemove === "function" ? " scp-input--removable" : ""}`}
                            />
                            {!isNaN(Number(currentValue)) &&
                              currentValue !== "" && (
                                <div className="scp-jog">
                                  <button
                                    type="button"
                                    className="scp-jog-button scp-jog-button--half"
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
                                    className="scp-jog-button"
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
                                className="scp-icon-button scp-icon-button--plain"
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
                      <div key={key} className="scp-row">
                        <span
                          className={`scp-label${isDisabled ? " is-disabled" : ""}`}
                        >
                          {label}:
                        </span>
                        <input
                          type="color"
                          value={controlValues[key] ?? "#000000"}
                          onChange={(e) => handleChange(e.target.value)}
                          className="scp-color"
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
                      <div key={key} className="scp-row">
                        <span
                          className={`scp-label--short scp-label--muted${inputFullWidth ? " scp-label--none" : ""}`}
                        >
                          {`${label}:`}
                        </span>
                        <span className="scp-value">
                          {currentValue ?? config.value ?? ""}
                        </span>
                      </div>
                    );
                  case "heading":
                    return (
                      <h3 key={key} className="scp-heading">
                        {label}
                      </h3>
                    );
                  case "part":
                    // A row of the parts list. The name takes the free space,
                    // the cost or size and the link only what they need.
                    return (
                      <HighlightRow
                        key={key}
                        onHighlight={config.onHighlight}
                        className={`scp-row scp-row--part${config.total ? " scp-row--total" : ""}`}
                      >
                        <span className="scp-label--part">
                          {config.quantity !== undefined && (
                            <>
                              <span className="scp-quantity">
                                {config.quantity} ×
                              </span>{" "}
                            </>
                          )}
                          <span>{label}</span>
                        </span>
                        {config.value && (
                          <span className="scp-value--part">
                            {config.value}
                          </span>
                        )}
                        {config.sourceLink && (
                          <a
                            className="scp-part-link"
                            href={config.sourceLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Buy ${label}`}
                          >
                            Buy
                          </a>
                        )}
                        {config.extra && (
                          <span className="scp-part-extra">
                            Not shown in the model
                          </span>
                        )}
                      </HighlightRow>
                    );
                  case "select":
                    return (
                      <div key={key} className="scp-row">
                        <span
                          className={`scp-label--short${inputFullWidth ? " scp-label--none" : ""}${isDisabled ? " scp-label--muted" : ""}`}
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
                      />
                    );
                  case "button":
                    return (
                      <div key={key} className="scp-row">
                        <div className="scp-field">
                          <button
                            className={`scp-action scp-action--fill${config.lowOpacity ? " scp-dim" : ""}`}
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
                              className={`scp-icon-button${activeEye[key] ? " is-active" : ""}`}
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
                      <div key={key} className="scp-row">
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
                  case "forkStatus":
                    return (
                      <div key={key} className="scp-row">
                        <ForkStatusRow {...config} />
                      </div>
                    );
                  case "buttongroup":
                    return (
                      <div
                        key={key}
                        className={`scp-row${label ? " scp-row--labelled-group" : ""}`}
                        role={label ? "group" : undefined}
                        aria-label={label || undefined}
                      >
                        {/* Optional row label, for side-by-side choices */}
                        {label ? (
                          <span className="scp-label--group">{label}:</span>
                        ) : null}
                        {config.buttons.map((btn, i) => {
                          const btnDisabled = isDisabled || btn.disabled;
                          return (
                            <button
                              key={btn.key || i}
                              className={[
                                "scp-input scp-choice",
                                // A choice that doesn't apply is hatched
                                btn.disabled && "is-unavailable",
                                btn.selected && "is-selected",
                                btn.ghostStyle && "is-ghost",
                                btn.lowOpacity && "scp-dim",
                              ]
                                .filter(Boolean)
                                .join(" ")}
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
                        className={`scp-row scp-row--note${config.warning ? " scp-row--warning" : ""}`}
                      >
                        {config.value}
                      </div>
                    );
                  case "markdown":
                    return (
                      <div key={key} className="scp-row scp-row--column">
                        <div
                          className="scp-markdown"
                          style={{ maxHeight: config.maxHeight || "300px" }}
                        >
                          <ReactMarkdown>{currentValue || ""}</ReactMarkdown>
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
                      <div key={key} className="scp-group">
                        <div className="scp-group-header" onClick={toggleGroup}>
                          <CaretDownIcon size={12} collapsed={groupCollapsed} />
                          <span className="scp-group-title">
                            {config.label || "Group"}
                          </span>
                        </div>
                        {!groupCollapsed && config.children && (
                          <div className="scp-group-body">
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
                                  className="scp-row scp-row--child"
                                >
                                  {childConfig.type === "spacer" ? (
                                    <hr className="scp-child-spacer" />
                                  ) : (
                                    <>
                                      <span
                                        className={`scp-label${childIsDisabled ? " is-disabled" : ""}`}
                                        style={{
                                          width: childInputFullWidth ? 0 : 80,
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
                                          className="scp-input"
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
                                          className="scp-input"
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
                                          className="scp-input scp-input--auto"
                                          disabled={childIsDisabled}
                                        />
                                      )}
                                      {childConfig.type === "select" && (
                                        <select
                                          value={childCurrentValue ?? ""}
                                          onChange={(e) =>
                                            childHandleChange(e.target.value)
                                          }
                                          className="scp-input scp-select"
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
            </div>
          )}
        </>
      )}
      {/* In the same strip as the resize handle, so it covers no control */}
      {!docked && !collapsed && !contentCollapsed && moreBelow && (
        <button
          type="button"
          className="scp-more"
          onClick={scrollDown}
          aria-label="Scroll down for more"
          title="Scroll down for more"
          tabIndex={-1}
        >
          <CaretDownIcon size={32} />
        </button>
      )}
      {/* Resize handle: bottom-right corner, inside the strip below the list */}
      {!docked && !collapsed && (
        <div
          className="scp-resize-handle"
          onMouseDown={handleResizeMouseDown}
          onTouchStart={handleResizeTouchStart}
        >
          <svg width="18" height="18">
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
