import React, { createContext, useContext, useState } from "react";

const BrowseSettingsContext = createContext();

// How each project tab is sorted until the user picks something else
const DEFAULT_SORTS = {
  owned: "byDateModified",
  liked: "byLikes",
  all: "byStars",
};

/**
 * Context provider for session-persistent browse settings.
 * Maintains user preferences for project browsing across navigation,
 * as long as the page is not refreshed or the user logs out.
 */
export function BrowseSettingsProvider({ children }) {
  // The sort picked on each tab, by tab
  const [sorts, setSorts] = useState({});

  // Filter state
  const [filters, setFilters] = useState({
    users: new Set(),
    tags: new Set(),
    years: new Set(),
    showForks: true,
  });

  // Browse type state (list vs thumbnail)
  const [browseType, setBrowseType] = useState("thumb");

  // The project tab last picked, null until one is
  const [projectTab, setProjectTab] = useState(null);

  /**
   * How a tab is sorted
   * @param {string} tab
   * @returns {string} byName, byForks, byStars, etc.
   */
  const orderTypeFor = (tab) =>
    sorts[tab] ?? DEFAULT_SORTS[tab] ?? "byDateModified";

  /**
   * Update how a tab is sorted
   * @param {string} tab
   * @param {string} newOrderType - The sort order (byName, byForks, byStars, etc.)
   */
  const updateOrderType = (tab, newOrderType) => {
    setSorts((previous) => ({ ...previous, [tab]: newOrderType }));
  };

  /**
   * Update the filter preferences
   * @param {object} newFilters - The filter settings
   */
  const updateFilters = (newFilters) => {
    setFilters(newFilters);
  };

  /**
   * Update the browse type preference (list vs thumbnail)
   * @param {string} newBrowseType - Either "list" or "thumb"
   */
  const updateBrowseType = (newBrowseType) => {
    setBrowseType(newBrowseType);
  };

  /**
   * Update the active project tab
   * @param {string} newTab - The tab identifier (owned, liked, featured, all, tutorials)
   */
  const updateProjectTab = (newTab) => {
    setProjectTab(newTab);
  };

  /**
   * Reset all settings to their defaults (useful on logout)
   */
  const resetSettings = () => {
    setSorts({});
    setFilters({
      users: new Set(),
      tags: new Set(),
      years: new Set(),
      showForks: true,
    });
    setBrowseType("thumb");
    setProjectTab(null);
  };

  const value = {
    // State
    filters,
    browseType,
    projectTab,
    orderTypeFor,
    // Updaters
    updateOrderType,
    updateFilters,
    updateBrowseType,
    updateProjectTab,
    resetSettings,
  };

  return (
    <BrowseSettingsContext.Provider value={value}>
      {children}
    </BrowseSettingsContext.Provider>
  );
}

/**
 * Hook to use the BrowseSettingsContext
 */
export function useBrowseSettings() {
  const context = useContext(BrowseSettingsContext);
  if (!context) {
    throw new Error(
      "useBrowseSettings must be used within a BrowseSettingsProvider",
    );
  }
  return context;
}
