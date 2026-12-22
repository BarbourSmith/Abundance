import { useCallback, useEffect, useState } from "react";
import GlobalVariables from "../js/globalvariables.js";
import {
  fetchForkStatus,
  resetForkToParent,
  syncForkWithParent,
} from "../js/forkStatus.js";
import { getGitHubRateLimitReset } from "../js/githubRateLimit.js";
import { loadNextAt } from "../js/projectVersions.js";
import { useOptionalProject } from "../contexts/ProjectContext.jsx";

// The panel is rebuilt often (every selection change), so a status is reused
// for a minute instead of asking GitHub each time.
const STATUS_MAX_AGE_MS = 60 * 1000;
const statusCache = new Map(); // "owner/repo" -> { status, fetchedAt }

/** Ask GitHub again next time: the fork ("owner/repo") was changed. */
export const forgetForkStatus = (key) => statusCache.delete(key);

function notify(message, type) {
  window.dispatchEvent(
    new CustomEvent("user-notification", { detail: { message, type } }),
  );
}

/**
 * How the open forked project compares with its parent, for the top molecule's
 * panel. Does nothing unless enabled (the top molecule of a fork is shown) and
 * the user is signed in.
 *
 * @returns {{status, error, busy, refresh: Function, sync: Function, reset: Function}}
 *   sync() brings the parent's changes into the fork and reopens the project;
 *   reset() makes the fork identical to its parent and reopens it;
 *   ask the user first.
 */
export function useForkStatus(octo, enabled) {
  const owner = GlobalVariables.currentAWSnode?.owner;
  const repo = GlobalVariables.currentAWSnode?.repoName;
  const key = owner && repo ? `${owner}/${repo}` : null;
  const project = useOptionalProject();
  const hasProject = project !== null;
  const active = Boolean(enabled && octo && key && hasProject);

  const [state, setState] = useState({ status: null, error: null });
  const [busy, setBusy] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    if (!active) return;
    const cached = statusCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < STATUS_MAX_AGE_MS) {
      setState({ status: cached.status, error: null });
      return;
    }
    // Leave the account's remaining requests for loading and saving
    if (getGitHubRateLimitReset(true)) {
      setState({ status: null, error: new Error("GitHub rate limit") });
      return;
    }
    let cancelled = false;
    setState({ status: cached?.status ?? null, error: null });
    fetchForkStatus(octo, { owner, repo })
      .then((status) => {
        statusCache.set(key, { status, fetchedAt: Date.now() });
        if (!cancelled) setState({ status, error: null });
      })
      .catch((error) => {
        console.warn("Couldn't compare the fork with its parent:", error);
        if (!cancelled) setState({ status: null, error });
      });
    return () => {
      cancelled = true;
    };
  }, [active, key, octo, refreshCount]);

  const refresh = useCallback(() => {
    if (key) statusCache.delete(key);
    setRefreshCount((n) => n + 1);
  }, [key]);

  // Syncing reopens the project, which needs the editor's project context.
  // Pages without one (the version history) never show the fork rows.
  const loadProjectManager = project?.loadProjectManager;
  const waitForSave = project?.waitForSave;

  /**
   * Changes the fork on GitHub with `update` (sync or reset), then opens the
   * project afresh at the commit it returns.
   */
  const updateFork = useCallback(
    async (update, done, failed) => {
      const status = state.status;
      if (!status || busy || !hasProject) return;
      setBusy(true);
      // No saves until the updated project is open: a save landing after the
      // update would commit the old project over it
      GlobalVariables.forkSyncInProgress = true;
      let updated = false;
      const parentName = `${status.parentOwner}/${status.parentRepo}`;
      try {
        await waitForSave();
        const headSha = await update(octo, status);
        updated = true;
        // Open the project afresh, as a revert does: a new top molecule, the
        // old project's unfinished work cancelled, and the opened state
        // recorded as saved. Read that exact commit, since the branch can
        // still return the previous project for a while after it moves.
        loadNextAt(`${owner}/${repo}`, headSha);
        await loadProjectManager(owner, repo);
        notify(done(parentName), "success");
      } catch (error) {
        console.error(`${failed} failed:`, error);
        const reason = error.message || error;
        notify(
          updated
            ? `${done(parentName)} The updated project couldn't be opened (${reason}). Reload the page to open it.`
            : `${failed} failed: ${reason}`,
          "error",
        );
      } finally {
        GlobalVariables.forkSyncInProgress = false;
        setBusy(false);
        refresh();
      }
    },
    [
      octo,
      owner,
      repo,
      state.status,
      busy,
      refresh,
      loadProjectManager,
      waitForSave,
    ],
  );

  const sync = useCallback(
    () =>
      updateFork(
        syncForkWithParent,
        (parentName) => `Synced with ${parentName}.`,
        "Sync",
      ),
    [updateFork],
  );

  const reset = useCallback(
    () =>
      updateFork(
        resetForkToParent,
        (parentName) => `Reloaded from ${parentName}.`,
        "Reload",
      ),
    [updateFork],
  );

  return {
    status: state.status,
    error: state.error,
    busy,
    refresh,
    sync,
    reset,
  };
}
