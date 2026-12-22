import { useSyncExternalStore } from "react";
import GlobalVariables from "../js/globalvariables.js";
import { onOpenBranchChange } from "../js/projectBranches.js";

/**
 * The branch the open project was read from and is saved to, or null for its
 * default branch, which is where nearly every project is.
 * @returns {string|null}
 */
export default function useOpenBranch() {
  return useSyncExternalStore(
    onOpenBranchChange,
    () => GlobalVariables.currentBranch ?? null,
  );
}
