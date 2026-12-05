import React, { useState, useCallback } from "react";
// Supported control config types
export interface PointControlConfig {
  type: "point";
  value: [number, number, number];
  label?: string;
  order?: number;
  disabled?: boolean;
}
export interface ListControlConfig {
  type: "list";
  value: any[];
  label?: string;
  order?: number;
  itemRenderer?: (item: any, idx: number, handlers: any) => React.ReactNode;
  onItemClick?: (item: any, idx: number, event: React.MouseEvent) => void;
  onItemMouseOver?: (item: any, idx: number, event: React.MouseEvent) => void;
  onItemMouseOut?: (item: any, idx: number, event: React.MouseEvent) => void;
  onItemKeyDown?: (item: any, idx: number, event: React.KeyboardEvent) => void;
  /**
   * An item to show highlighted and keep in view, for a list whose owner
   * moves the highlight itself. While there is one, the item under the
   * pointer isn't highlighted as well.
   */
  activeIndex?: number;
  disabled?: boolean;
}
export interface ButtonControlConfig {
  type: "button";
  label?: string;
  order?: number;
  onClick: () => void;
  disabled?: boolean;
}
export interface NumberControlConfig {
  type: "number";
  value: number;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  order?: number;
  disabled?: boolean;
}

export interface BooleanControlConfig {
  type: "boolean";
  value: boolean;
  /** Levels to indent the label, for nested lists of checkboxes */
  indent?: number;
  label?: string;
  order?: number;
  disabled?: boolean;
}

export interface StringControlConfig {
  type: "string";
  value: string;
  label?: string;
  order?: number;
  disabled?: boolean;
  multiline?: boolean;
  /** Called with the committed text: on Enter, or when focus leaves. */
  onChange?: (value: string, key: string) => void;
  /** Called on every keystroke of a single-line control. */
  onInput?: (value: string, key: string) => void;
  /**
   * Called for each key pressed in a single-line control, before the control
   * acts on it. Calling preventDefault keeps the key from the control.
   */
  onKeyDown?: (event: React.KeyboardEvent, key: string) => void;
}

export interface SelectControlConfig {
  type: "select";
  value: string;
  options: string[] | Record<string, string>;
  label?: string;
  order?: number;
  disabled?: boolean;
}

export interface ColorControlConfig {
  type: "color";
  value: string;
  label?: string;
  order?: number;
  disabled?: boolean;
}

export interface RangeControlConfig {
  type: "range";
  value: number;
  min: number;
  max: number;
  step?: number;
  label?: string;
  order?: number;
  disabled?: boolean;
}

// Union type for all admitted controls
export type ControlConfig =
  | NumberControlConfig
  | BooleanControlConfig
  | StringControlConfig
  | SelectControlConfig
  | ColorControlConfig
  | RangeControlConfig
  | ButtonControlConfig
  | PointControlConfig
  | ListControlConfig;

/**
 * Controls API:
 * - Initial controls are passed as an object.
 * - You can register new controls at runtime with registerControl(key, config).
 * - You can remove controls at runtime with removeControl(key).
 * - setControlValue(key, value) updates a control's value.
 *
 * Usage:
 *   const [values, setControlValue, { registerControl, removeControl }] = useControls(initialConfig);
 */
export function useControls(initialConfig = {}) {
  // Accept dependency array as second argument
  const args = arguments;
  const deps = args.length > 1 ? args[1] : [];

  // Store controls object: { key: config }
  const [controls, setControls] = useState(() => ({ ...initialConfig }));
  // Store values separately: { key: value }
  const [values, setValues] = useState(() => {
    const vals = {};
    for (const key in initialConfig) {
      vals[key] = initialConfig[key].value;
    }
    return vals;
  });

  // Reset controls and values when dependencies change
  React.useEffect(() => {
    setControls({ ...initialConfig });
    const vals = {};
    for (const key in initialConfig) {
      vals[key] = initialConfig[key].value;
    }
    // Use functional update to ensure we always get a new object reference
    // This forces React to update even if values appear the same
    setValues(() => vals);
  }, deps);

  // Set control value only if different
  const setControlValue = useCallback((key, value) => {
    setValues((v) => {
      if (v[key] === value) return v;
      return { ...v, [key]: value };
    });
  }, []);

  // Register a new control
  const registerControl = useCallback((key, config) => {
    setControls((c) => ({ ...c, [key]: config }));
    setValues((v) => ({ ...v, [key]: config.value }));
  }, []);

  // Remove a control
  const removeControl = useCallback((key) => {
    setControls((c) => {
      const next = { ...c };
      delete next[key];
      return next;
    });
    setValues((v) => {
      const next = { ...v };
      delete next[key];
      return next;
    });
  }, []);

  // Optionally, update config for an existing control
  const updateControl = useCallback((key, config) => {
    setControls((c) => ({ ...c, [key]: config }));
    // Optionally update value if a new value is passed
    if (config.value !== undefined) {
      setValues((v) => ({ ...v, [key]: config.value }));
    }
  }, []);

  return [
    values,
    setControlValue,
    { controls, registerControl, removeControl, updateControl },
  ];
}
