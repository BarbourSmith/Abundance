/**
 * Signed out, the app reads projects with unauthenticated api.github.com
 * requests, which GitHub limits to 60 an hour per IP address. CI runners
 * share addresses, so that allowance is often spent before a job starts, and
 * every project load then fails until it resets, whatever the code under test.
 *
 * With GITHUB_TOKEN set (the workflow's read-only token in CI), the tests add
 * it to those requests so they count against the token's own limit instead.
 * The token is added as each request leaves the browser, so the page's code
 * never sees it. bridge/e2e.mjs does the same for the agent bridge test.
 */
export const GITHUB_API = "https://api.github.com/";

/**
 * The headers to continue a request paused by the DevTools Fetch domain with,
 * or undefined to send it unchanged.
 */
export function withGitHubAuth(request, token = process.env.GITHUB_TOKEN) {
  if (
    !token ||
    !request.url.startsWith(GITHUB_API) ||
    request.method === "OPTIONS"
  ) {
    return undefined;
  }
  const headers = Object.entries(request.headers)
    .filter(([name]) => name.toLowerCase() !== "authorization")
    .map(([name, value]) => ({ name, value }));
  headers.push({ name: "Authorization", value: `Bearer ${token}` });
  return headers;
}

/**
 * Add the token to the page's api.github.com requests. Uses the DevTools
 * Fetch domain limited to api.github.com rather than Puppeteer's request
 * interception, which pauses every request, the CAD worker's included.
 */
export async function authorizeGitHubRequests(
  page,
  token = process.env.GITHUB_TOKEN,
) {
  if (!token) return;
  const client = await page.createCDPSession();
  client.on("Fetch.requestPaused", async ({ requestId, request }) => {
    try {
      await client.send("Fetch.continueRequest", {
        requestId,
        headers: withGitHubAuth(request, token),
      });
    } catch {
      // The page navigated or closed while this request was paused.
    }
  });
  await client.send("Fetch.enable", {
    patterns: [{ urlPattern: `${GITHUB_API}*`, requestStage: "Request" }],
  });
}
