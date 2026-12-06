/**
 * Return `url` only if it is an https link to github.com, otherwise null.
 *
 * Use it for links that come from the project index (for example a
 * project's `pullRequests[].url`). Index records can be written by other
 * people, so a value like `javascript:...` must never reach an href.
 *
 * @param {unknown} url
 * @returns {string | null}
 */
export function safeGitHubUrl(url) {
  if (typeof url !== "string") return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") {
    return null;
  }
  if (parsed.username || parsed.password || parsed.port) return null;
  return parsed.href;
}
