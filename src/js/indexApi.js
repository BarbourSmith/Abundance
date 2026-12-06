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
