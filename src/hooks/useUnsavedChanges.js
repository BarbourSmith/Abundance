import { useEffect, useState } from "react";
import GlobalVariables from "../js/globalvariables.js";
import { takeDroppedValues } from "../js/savedValueLimit.js";
import { findOpenProject } from "../js/versionSession.js";

const CHECK_EVERY_MS = 1500;
// A check serializes the project, so one that takes long is made less often
const MAX_SHARE_OF_TIME = 0.02;

/** Whether the open project differs from its last save, as saving decides it. */
export function hasUnsavedChanges() {
  const { owner, repoName } = GlobalVariables.currentAWSnode ?? {};
  try {
    return !!findOpenProject(owner, repoName)?.hasUnsavedChanges;
  } finally {
    // Serializing notes values too large to save; those are for a save to report
    takeDroppedValues();
  }
}

/**
 * Whether the open project has changes that aren't saved. Atoms change it
 * without telling React, so this looks again every moment or so.
 */
export default function useUnsavedChanges() {
  const [unsaved, setUnsaved] = useState(false);

  useEffect(() => {
    let timer;
    let idle;
    const check = () => {
      let wait = CHECK_EVERY_MS;
      if (!document.hidden) {
        const start = performance.now();
        try {
          setUnsaved(hasUnsavedChanges());
        } catch (error) {
          console.warn("Couldn't check for unsaved changes:", error);
        }
        const took = performance.now() - start;
        wait = Math.max(wait, took / MAX_SHARE_OF_TIME);
      }
      timer = setTimeout(whenIdle, wait);
    };
    // Between frames, so it doesn't hold up a drag. Safari can't say when.
    const whenIdle = () => {
      if (window.requestIdleCallback) {
        idle = requestIdleCallback(check, { timeout: CHECK_EVERY_MS });
      } else check();
    };
    whenIdle();
    return () => {
      clearTimeout(timer);
      window.cancelIdleCallback?.(idle);
    };
  }, []);

  return unsaved;
}
