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
