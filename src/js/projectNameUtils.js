/**
 * Utility functions for converting project names between display format and GitHub format.
 *
 * GitHub repositories cannot contain spaces, so we replace them with underscores.
 * For display purposes, we convert underscores back to spaces.
 */

/**
 * Convert a project name from display format to GitHub format.
 * Replaces all spaces with underscores.
 *
 * @param {string} displayName - The project name as entered by the user (may contain spaces)
 * @returns {string} The project name formatted for GitHub (spaces replaced with underscores)
 * @example
 * convertToGithubName("My Project") // returns "My_Project"
 * convertToGithubName("My_Project") // returns "My_Project"
 */
export function convertToGithubName(displayName) {
  if (!displayName || typeof displayName !== "string") {
    return displayName;
  }
  return displayName.replace(/\s+/g, "_");
}

/**
 * Convert a project name from GitHub format to display format.
 * Replaces all underscores with spaces.
 *
 * @param {string} githubName - The project name from GitHub (may contain underscores)
 * @returns {string} The project name formatted for display (underscores replaced with spaces)
 * @example
 * convertToDisplayName("My_Project") // returns "My Project"
 * convertToDisplayName("My Project") // returns "My Project"
 */
export function convertToDisplayName(githubName) {
  if (!githubName || typeof githubName !== "string") {
    return githubName;
  }
  return githubName.replace(/_/g, " ");
}

/**
 * Read a date from the project index. The index stores dateModified in
 * whichever format the Lambda that last wrote it used:
 * - a Python ordinal day, "739959" (post-new-project)
 * - ISO 8601 with microseconds, "2026-12-09T16:05:56.010507Z" (update-item)
 * - ISO 8601 from GitHub, "2026-09-16T21:06:02Z" (recover-project-metadata)
 * - "12/09/2026" (updateAllItems)
 * Compare the returned Dates, never the raw values: as text, "739959"
 * sorts above every ISO date.
 * @param {number|string} value - A dateModified or dateCreated value
 * @returns {Date|null} The date, or null if it can't be read
 */
export function parseIndexDate(value) {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).trim();

  // Python's date.toordinal() counts days from January 1 of year 1;
  // ordinal day 719163 is January 1, 1970.
  if (/^\d+$/.test(text)) {
    const JAVASCRIPT_EPOCH_ORDINAL = 719163;
    return new Date(
      (Number(text) - JAVASCRIPT_EPOCH_ORDINAL) * 24 * 60 * 60 * 1000,
    );
  }

  const mdy = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mdy) {
    return new Date(
      Date.UTC(Number(mdy[3]), Number(mdy[1]) - 1, Number(mdy[2])),
    );
  }

  // Not every browser reads more than three fractional-second digits
  const date = new Date(text.replace(/(\.\d{3})\d+/, "$1"));
  return isNaN(date.getTime()) ? null : date;
}

/**
 * A date from the project index in a few letters: "Dec 9", or "Dec 9, 2025"
 * for another year.
 * @param {number|string} value - A dateModified or dateCreated value
 * @returns {string} "" if there's no date
 */
export function shortIndexDate(value) {
  const date = parseIndexDate(value);
  if (!date) return "";
  // A day with no time is midnight UTC, which is the day before in America
  const dayOnly = date.getTime() % (24 * 60 * 60 * 1000) === 0;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year:
      date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    timeZone: dayOnly ? "UTC" : undefined,
  });
}

/**
 * Format a date from the project index for display.
 * @param {number|string} value - A dateModified or dateCreated value
 * @returns {string} Formatted date string, or "N/A"
 */
export function formatIndexDate(value) {
  const date = parseIndexDate(value);
  return date ? date.toLocaleString() : "N/A";
}
