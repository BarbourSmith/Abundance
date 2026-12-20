import { useSyncExternalStore } from "react";

const listeners = new Set();
let viewExpanded = false;

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** @param {boolean} expanded */
export function setViewExpanded(expanded) {
  viewExpanded = expanded;
  listeners.forEach((listener) => listener());
}

/** Whether the user has the 3D view covering the flow canvas. */
export function useViewExpanded() {
  return useSyncExternalStore(subscribe, () => viewExpanded);
}
