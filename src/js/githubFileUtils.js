import GlobalVariables from "./globalvariables.js";
import { decodeProjectContentFromGitHub } from "./projectContentCodec.js";
import { fetchUnlessStalled } from "./patientFetch.js";

/**
 * Appends a timestamp query parameter so a request bypasses CDN-level caches.
 *
 * @param {string} url
 * @returns {string}
 */
function withCacheBust(url) {
  return `${url}${url.includes("?") ? "&" : "?"}_=${Date.now()}`;
}

/**
 * A fetch that always goes to GitHub. Otherwise the browser answers a request
 * to GitHub's API from its cache for a minute, going by the address alone: it
 * ignores which form of the answer (`Accept`) the request asks for.
 */
export const uncachedFetch = (url, options) =>
  fetchUnlessStalled(url, { ...options, cache: "no-store" });

/**
 * Whether `data` is the contents API's description of a file (its name, size,
 * sha and links) and not what the file holds.
 */
export function isFileDescription(data) {
  return (
    data !== null &&
    typeof data === "object" &&
    data.type === "file" &&
    typeof data.git_url === "string"
  );
}

/** What a request for a file's raw content returned, as text. */
function rawText(data) {
  if (typeof data === "string") return data;
  if (isFileDescription(data)) {
    throw new Error(
      "GitHub sent a description of the file in place of its contents",
    );
  }
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  // Octokit parses a body served as JSON. Every caller parses the text again,
  // so writing it back out loses nothing.
  return JSON.stringify(data);
}

/**
 * A file's text as it is at a branch, tag or commit, in one request whatever
 * its size (up to GitHub's limit of 100 MB).
 *
 * @param {object} octokit - An Octokit instance.
 * @param {object} file
 * @param {string} file.owner
 * @param {string} file.repo
 * @param {string} file.path
 * @param {string} [file.ref] - Defaults to the repository's default branch.
 * @returns {Promise<string>}
 */
export async function fetchRawFileAt(octokit, { owner, repo, path, ref }) {
  const { data } = await octokit.request(
    "GET /repos/{owner}/{repo}/contents/{path}",
    {
      owner,
      repo,
      path,
      ...(ref ? { ref } : {}),
      mediaType: { format: "raw" },
      // The description of the file has the same address: see uncachedFetch
      request: { fetch: uncachedFetch },
    },
  );
  return rawText(data);
}

/**
 * Fetches a file's body through the GitHub contents API using the `raw` media
 * type.  This is the preferred path for files too large to be inlined: it works
 * up to 100 MB and authenticates with the caller's OAuth token.
 *
 * The alternative -- following `download_url` -- relies on the short-lived
 * token GitHub bakes into that URL for private repositories.  Once that token
 * expires raw.githubusercontent answers 404 (it hides private content rather
 * than returning 401), which is what made large private projects fail to open.
 *
 * @param {object} octokit - An Octokit instance.
 * @param {object} responseData - The `data` of a contents API response.
 * @param {boolean} bustCache
 * @returns {Promise<string>}
 */
async function fetchRawThroughApi(octokit, responseData, bustCache) {
  // `responseData.url` is the contents API URL for this exact file, including
  // the `?ref=` it was originally fetched at.
  const url = bustCache ? withCacheBust(responseData.url) : responseData.url;
  // A file asked for at a commit has that `?ref=` in the address its
  // description was fetched from, too. The browser would answer this request
  // with its cached copy of the description, so it must not use the cache.
  const rawResponse = await octokit.request(`GET ${url}`, {
    mediaType: { format: "raw" },
    request: { fetch: uncachedFetch },
  });
  return rawText(rawResponse.data);
}

/**
 * Fetches a file's body by following `download_url`.  Used when no Octokit
 * instance is available; only reliable for public repositories.
 *
 * @param {object} responseData - The `data` of a contents API response.
 * @param {boolean} bustCache
 * @returns {Promise<string>}
 */
async function fetchThroughDownloadUrl(responseData, bustCache) {
  const baseUrl = responseData.download_url;
  // `bustCache` appends a timestamp to bypass CDN-level caches (server-side).
  // `cache: "no-store"` prevents the browser from serving a stale local copy.
  // Both layers are needed: the CDN may serve a cached version even when the
  // browser re-fetches, and the browser may serve a cached version even with
  // a fresh CDN response.
  const url = bustCache ? withCacheBust(baseUrl) : baseUrl;
  const fileResponse = await uncachedFetch(url);
  if (!fileResponse.ok) {
    throw new Error(
      `download_url returned ${fileResponse.status} ${fileResponse.statusText}`,
    );
  }
  return fileResponse.text();
}

/**
 * Fetches the text content of a file from a GitHub contents API response.
 *
 * GitHub inlines file content as base64 only for files under ~1 MB.  For
 * larger files the `content` field is empty, and this helper re-requests the
 * body -- through the authenticated API when an Octokit instance is available,
 * falling back to `download_url` otherwise.  Callers don't need to duplicate
 * that logic.
 *
 * @param {object} responseData - The `data` property of an octokit contents
 *   API response (i.e. `response.data`).
 * @param {object} [options]
 * @param {boolean} [options.bustCache=false] - When true, appends a
 *   timestamp query parameter to bypass caches.
 * @param {object} [options.octokit=null] - The Octokit instance the contents
 *   response came from.  Pass it whenever one is available: without it,
 *   large files in private repositories cannot be fetched.
 * @returns {Promise<string>} The decoded text content of the file.
 */
export async function fetchGitHubFileContent(
  responseData,
  { bustCache = false, octokit = null } = {},
) {
  // GitHub inlines content as base64 only for files under ~1 MB.  For larger
  // files the API returns an empty `content` field with `encoding: "base64"`
  // still set, so we must check both.  The `encoding !== "base64"` guard is
  // purely defensive for any unexpected encoding values.
  const contentIsInlined =
    responseData.encoding === "base64" &&
    responseData.content &&
    responseData.content.length > 0;

  if (contentIsInlined) {
    const decodedText = GlobalVariables.fromBinaryStr(
      atob(responseData.content),
    );
    if (responseData.path === "project.abundance") {
      return decodeProjectContentFromGitHub(decodedText);
    }
    return decodedText;
  }

  let textContent;
  if (octokit && responseData.url) {
    try {
      textContent = await fetchRawThroughApi(octokit, responseData, bustCache);
    } catch (apiError) {
      if (!responseData.download_url) {
        throw apiError;
      }
      // A public repo can still be readable through download_url even if the
      // API request failed (rate limiting, for instance), so it's worth a try.
      console.warn(
        "Raw contents API request failed, falling back to download_url:",
        apiError?.message || apiError,
      );
      try {
        textContent = await fetchThroughDownloadUrl(responseData, bustCache);
      } catch {
        throw apiError;
      }
    }
  } else {
    textContent = await fetchThroughDownloadUrl(responseData, bustCache);
  }

  if (responseData.path === "project.abundance") {
    return decodeProjectContentFromGitHub(textContent);
  }
  return textContent;
}
