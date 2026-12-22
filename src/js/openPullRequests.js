/**
 * The open pull requests on the user's own projects, for the projects page.
 * The index keeps a list too, but it is only updated now and then.
 */

const keyOf = (owner, repo) => `${owner}/${repo}`.toLowerCase();

/** What the pull requests count is called: "1 open pull request". */
export const openLabel = (count) =>
  `${count} open pull request${count === 1 ? "" : "s"}`;

/**
 * Asks GitHub for all of them at once.
 * @returns {Promise<Map<string, object[]>>} By project, newest first
 */
export async function listOpenPullRequests(octo, login) {
  const { data } = await octo.request("GET /search/issues", {
    q: `is:pr is:open archived:false user:${login}`,
    sort: "created",
    order: "desc",
    per_page: 100,
  });
  const byProject = new Map();
  data.items.forEach((item) => {
    const [owner, repo] = item.repository_url.split("/").slice(-2);
    const key = keyOf(owner, repo);
    if (!byProject.has(key)) byProject.set(key, []);
    byProject.get(key).push({
      pullRequestNumber: item.number,
      title: item.title,
      by: item.user?.login,
      date: item.created_at,
      url: item.html_url,
    });
  });
  return byProject;
}

/**
 * The index's answer for a list of projects, with the pull requests GitHub
 * has. Until those are known, the index's own stay.
 */
export function withOpenPullRequests(answer, byProject) {
  if (!byProject || !Array.isArray(answer?.repos)) return answer;
  return {
    ...answer,
    repos: answer.repos.map((project) => {
      const pullRequests =
        byProject.get(keyOf(project.owner, project.repoName)) ?? [];
      return pullRequests.length || project.pullRequests?.length
        ? { ...project, pullRequests }
        : project;
    }),
  };
}
