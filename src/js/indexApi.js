import { getSignedInOctokit } from "./githubClient.js";

/**
 * Add the signed-in user's GitHub token to a request body for the project
 * index's write routes, so the Lambda can check who is calling. Returns the
 * body unchanged when nobody is signed in.
 *
 * @param {object} body
 * @returns {Promise<object>}
 */
export async function withGitHubToken(body) {
  const octokit = getSignedInOctokit();
  if (!octokit) return body;
  try {
    const { token } = await octokit.auth();
    return token ? { ...body, githubToken: token } : body;
  } catch {
    return body;
  }
}

/**
 * Headers for the project index's read routes: the signed-in user's GitHub
 * token as `Authorization: Bearer`, so private projects the user can see are
 * included. Empty when nobody is signed in, so anonymous requests stay simple
 * (no CORS preflight). Never put the token in the URL: URLs end up in logs.
 *
 * @param {object} [octokit] - defaults to the signed-in client
 * @returns {Promise<Record<string, string>>}
 */
export async function githubAuthHeaders(octokit = getSignedInOctokit()) {
  if (!octokit) return {};
  try {
    const { token } = await octokit.auth();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

const FETCH_SINGLE_REPO_URL =
  "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/fetchSingleRepo";

/**
 * Whether an index record is the restricted one fetchSingleRepo returns for
 * a private project when it couldn't confirm the caller can see it: only
 * owner, repoName and privateRepo, no description or topics.
 *
 * @param {object} node
 * @returns {boolean}
 */
export function isRestrictedNode(node) {
  return Boolean(node?.restricted);
}

/**
 * Fetch a project's full index record as the signed-in user. Returns null
 * when the request fails or the index still returns the restricted record,
 * so callers never mistake it for the real details.
 *
 * @param {string} owner
 * @param {string} repoName
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<object|null>}
 */
export async function fetchFullProjectNode(owner, repoName, fetchImpl = fetch) {
  try {
    const url =
      FETCH_SINGLE_REPO_URL +
      "?owner=" +
      encodeURIComponent(owner) +
      "&repoName=" +
      encodeURIComponent(repoName);
    const response = await fetchImpl(url, {
      headers: await githubAuthHeaders(),
    });
    if (!response.ok) return null;
    const item = (await response.json())?.item;
    return item && !isRestrictedNode(item) ? item : null;
  } catch {
    return null;
  }
}
