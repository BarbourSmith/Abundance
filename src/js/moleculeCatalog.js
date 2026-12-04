/**
 * Where the molecule search menu gets the projects it searches
 * (moleculeSearch.js does the searching).
 */
import libraryNotes from "../agent/moleculeLibrary.notes.json";
import { buildCatalog } from "./moleculeSearch.js";

const SEARCH_URL =
  "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/scan-search-abundance";

async function request(query, signal) {
  const res = await fetch(
    `${SEARCH_URL}?attribute=searchField&mode=all&query=${encodeURIComponent(query)}`,
    { signal },
  );
  if (!res.ok) throw new Error(`The project search failed (${res.status})`);
  const data = await res.json();
  if (!Array.isArray(data.repos)) {
    throw new Error("The project search returned no list");
  }
  return data;
}

/**
 * Every public project, as { repos, complete }.
 *
 * The search service has no request for all of them, but each project's
 * search text is its name, a space, then its owner, so searching for a space
 * matches every one. The service stops reading once it has about 2,000
 * matches and then answers with a `lastKey`; `complete` is false in that
 * case, and the menu keeps asking the service as well.
 */
export async function fetchPublicProjects({ signal } = {}) {
  const data = await request(" ", signal);
  return { repos: data.repos, complete: !data.lastKey };
}

/**
 * The public projects whose search text contains `word`, straight from the
 * service: what the menu searches until the full list has arrived.
 */
export async function fetchProjectsContaining(word, { signal } = {}) {
  return (await request(word, signal)).repos;
}

/** A searchable catalog of project records, with the library's notes added. */
export function catalogOf(records, { currentUser, complete = true } = {}) {
  return buildCatalog(records, { currentUser, complete, notes: libraryNotes });
}
