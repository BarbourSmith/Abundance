import React, { createContext, useContext, useMemo, useState } from "react";

const TopBarContext = createContext({ slot: null, setSlot: () => {} });

/**
 * Holds the element in the editor's top bar where notifications and progress
 * go. They're raised by code outside the editor (App, ProgressBarProvider),
 * which portals them into this slot. Pages without a top bar leave it null,
 * and each one floats over the page instead.
 */
export function TopBarProvider({ children }) {
  const [slot, setSlot] = useState(null);
  const value = useMemo(() => ({ slot, setSlot }), [slot]);
  return (
    <TopBarContext.Provider value={value}>{children}</TopBarContext.Provider>
  );
}

/** The top bar's status element, or null when the page has no top bar. */
export function useTopBarSlot() {
  return useContext(TopBarContext).slot;
}

/** Ref callback for the element that should receive the status items. */
export function useSetTopBarSlot() {
  return useContext(TopBarContext).setSlot;
}
