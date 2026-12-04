/**
 * Search over Abundance's public projects, run in the browser.
 *
 * The search service can only test whether one exact string appears in a
 * project's text, so "linear pattern" never found Linear-Pattern. The editor
 * instead downloads the list of public projects once and matches it here:
 * each word of the query on its own, in any word form, with a name counting
 * for more than a description, likely typos corrected, synonyms tried
 * (moleculeSearchSynonyms.js), and forks folded into the project they copy.
 *
 * Nothing here touches the network or the page, so it runs in tests as is.
 */
import { SYNONYM_GROUPS, ALSO_FIND } from "./moleculeSearchSynonyms.js";

/** Words too common to require: "person for scale" still needs only two. */
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "by",
  "for",
  "from",
  "in",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "with",
]);

/** What a matching word is worth, by where in the project it was found. */
const FIELD_WEIGHT = {
  name: 10,
  topics: 5,
  notes: 4,
  description: 3,
  inputs: 2,
  owner: 1.5,
};

/** What a match is worth by how close the project's word is to the query's. */
const QUALITY = {
  exact: 1,
  stem: 0.9, // another form of the word: bearings, bearing
  prefix: 0.7, // the word so far: "bol" for bolt
  inside: 0.6, // within the name: "nut" in Locknut, "tnut" for T-Nut
  typo: 0.5,
};

/** A synonym's match counts for this much of a match on the word typed. */
const SYNONYM_WORTH = 0.6;

/** Score of a query whose words, run together, start part of a name. */
const WHOLE_NAME_SCORE = 8;

/** Added when the query is the whole name, give or take its separators. */
const EXACT_NAME_BONUS = 6;

/**
 * Lowercase words of a name or sentence. Splits on anything that isn't a
 * letter or digit and at camelCase humps, and drops accents, so
 * "RotatePattern", "Rotate-Pattern" and "rotate_pattern" all give
 * ["rotate", "pattern"].
 */
export function tokenize(text) {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * A rough stem, the same for the common forms of a word: bolts and bolt,
 * mirrored and mirroring, holes and hole. It only has to agree with itself,
 * so it doesn't always leave a real word ("hole" becomes "hol").
 */
export function stem(word) {
  if (word.length < 4 || /\d/.test(word)) return word;
  let s = word;
  for (let pass = 0; pass < 2; pass++) {
    if (s.endsWith("ies") && s.length > 4) {
      s = s.slice(0, -3) + "y";
      continue;
    }
    const suffix = ["ings", "ing", "ed", "es", "s"].find(
      (end) => s.endsWith(end) && s.length - end.length >= 3,
    );
    if (!suffix) break;
    s = s.slice(0, -suffix.length);
  }
  if (s.length > 3 && s.endsWith("e")) s = s.slice(0, -1);
  // slotted -> slott -> slot
  if (s.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(s)) s = s.slice(0, -1);
  return s;
}

/**
 * Edit distance counting a swap of neighbouring letters as one edit, or
 * `max + 1` once it is known to be more than `max`.
 */
export function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let twoBack = null;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let cost = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (
        twoBack &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        cost = Math.min(cost, twoBack[j - 2] + 1);
      }
      current[j] = cost;
      if (cost < best) best = cost;
    }
    if (best > max) return max + 1;
    twoBack = previous;
    previous = current;
  }
  return previous[b.length];
}

/** stem -> the other words that mean the same, from the synonym lists. */
const SYNONYMS = (() => {
  const map = new Map();
  const add = (word, others) => {
    const key = stem(word);
    if (!map.has(key)) map.set(key, new Set());
    for (const other of others) {
      if (stem(other) !== key) map.get(key).add(other);
    }
  };
  for (const group of SYNONYM_GROUPS) {
    for (const word of group) add(word, group);
  }
  for (const [word, others] of Object.entries(ALSO_FIND)) add(word, others);
  return map;
})();

/**
 * Prepare a list of things to search. Each doc is
 * { name, owner?, description?, topics?, inputs?, notes?, boost?, rank?,
 * trusted? } plus whatever the caller wants back. `boost` is added to its
 * score when it matches, and `rank` (higher first) settles ties. A one-word
 * query that is exactly a doc's name puts it first only if it is `trusted`:
 * plenty of untouched first projects are named "chair" or "table".
 */
export function createIndex(docs) {
  const vocabulary = new Map(); // word -> numbers of the docs that have it
  const stems = new Map(); // stem -> words with that stem
  const entries = docs.map((doc, number) => {
    const weights = new Map(); // word -> the most a match on it is worth
    const add = (field, text) => {
      const words = tokenize(Array.isArray(text) ? text.join(" ") : text);
      for (const word of words) {
        if ((weights.get(word) || 0) < FIELD_WEIGHT[field]) {
          weights.set(word, FIELD_WEIGHT[field]);
        }
      }
      return words;
    };
    const nameTokens = add("name", doc.name);
    add("notes", doc.notes);
    add("topics", doc.topics);
    add("description", doc.description);
    add("inputs", doc.inputs);
    add("owner", doc.owner);
    for (const word of weights.keys()) {
      if (!vocabulary.has(word)) {
        vocabulary.set(word, []);
        const key = stem(word);
        if (!stems.has(key)) stems.set(key, []);
        stems.get(key).push(word);
      }
      vocabulary.get(word).push(number);
    }
    return {
      doc,
      weights,
      nameTokens: [...new Set(nameTokens)],
      nameJoin: nameTokens.join(""),
      // The name from each of its words onward, separators dropped:
      // T-Nut gives ["tnut", "nut"]. A query word may start at any of them.
      nameTails: nameTokens.map((_, i) => nameTokens.slice(i).join("")),
    };
  });
  return { entries, vocabulary, stems, memo: new Map() };
}

/**
 * Score every doc against one word of the query: doc number ->
 * { score, needle }, where needle is the text to highlight in the result.
 * `allowPrefix` is off for a lone letter in a longer query, which would
 * otherwise match every word starting with it. `loose` off keeps to the
 * word itself and its other forms, which is how a synonym is looked up.
 */
function scoreWord(index, word, { allowPrefix = true, loose = true } = {}) {
  const memoKey = `${word}|${allowPrefix}|${loose}`;
  if (index.memo.has(memoKey)) return index.memo.get(memoKey);

  const scores = new Map();
  const offer = (number, score, needle) => {
    if (score <= 0) return;
    const best = scores.get(number);
    if (!best || score > best.score) scores.set(number, { score, needle });
  };
  /** Count a vocabulary word as a match of the given quality. */
  const take = (found, quality, needle) => {
    for (const number of index.vocabulary.get(found) || []) {
      const weight = index.entries[number].weights.get(found);
      offer(number, weight * quality, needle);
    }
  };

  take(word, QUALITY.exact, word);
  const wordStem = stem(word);
  for (const found of index.stems.get(wordStem) || []) {
    if (found !== word) take(found, QUALITY.stem, found);
  }
  if (loose) {
    if (allowPrefix) {
      for (const found of index.vocabulary.keys()) {
        if (found !== word && found.startsWith(word)) {
          take(found, QUALITY.prefix, word);
        }
      }
    }
    // Inside a word of the name, or across its separators from the start
    // of a word. Not from the middle of one word into the next, which is
    // how "text" would find Twist_Extrude.
    if (word.length >= 3) {
      index.entries.forEach((entry, number) => {
        if (
          entry.nameTokens.some((token) => token.includes(word)) ||
          entry.nameTails.some((tail) => tail.startsWith(word))
        ) {
          offer(number, FIELD_WEIGHT.name * QUALITY.inside, word);
        }
      });
    }
  }

  if (index.memo.size > 500) index.memo.clear();
  index.memo.set(memoKey, scores);
  return scores;
}

/**
 * Score every doc against the words nearest to one that scoreWord found
 * nowhere, which is probably misspelled: "beraing" for bearing.
 */
function scoreMisspelling(index, word) {
  const scores = new Map();
  if (word.length < 4) return scores;
  const max = word.length >= 8 ? 2 : 1;
  for (const found of index.vocabulary.keys()) {
    if (
      found.length < 4 ||
      found[0] !== word[0] ||
      editDistance(word, found, max) > max
    ) {
      continue;
    }
    for (const number of index.vocabulary.get(found)) {
      const score = index.entries[number].weights.get(found) * QUALITY.typo;
      const best = scores.get(number);
      if (!best || score > best.score) {
        scores.set(number, { score, needle: found });
      }
    }
  }
  return scores;
}

/**
 * scoreWord, plus what the word's synonyms find, at a discount. Only a word
 * that finds nothing either way is treated as a misspelling.
 */
function scoreWordWithSynonyms(index, word, options) {
  const direct = scoreWord(index, word, options);
  const others = SYNONYMS.get(stem(word));
  if (!others) return direct.size ? direct : scoreMisspelling(index, word);
  const scores = new Map(direct);
  for (const other of others) {
    for (const [number, hit] of scoreWord(index, other, { loose: false })) {
      const score = hit.score * SYNONYM_WORTH;
      const best = scores.get(number);
      if (!best || score > best.score) {
        scores.set(number, { score, needle: hit.needle });
      }
    }
  }
  return scores.size ? scores : scoreMisspelling(index, word);
}

/**
 * Search an index. Returns { results, total, partial }:
 * - results: [{ doc, score, needles }], best first, at most `limit`.
 * - total: how many matched before the limit.
 * - partial: true when nothing has every word of the query, and the results
 *   are the docs with the most of them instead.
 */
export function search(index, query, { limit = 30, allowPartial = true } = {}) {
  const words = [...new Set(tokenize(query))];
  if (!words.length) return { results: [], total: 0, partial: false };
  let required = words.filter((word) => !STOP_WORDS.has(word));
  if (!required.length) required = words;
  const joined = tokenize(query).join("");

  const perWord = required.map((word) =>
    scoreWordWithSynonyms(index, word, {
      allowPrefix: word.length > 1 || required.length === 1,
    }),
  );

  const candidates = new Set();
  for (const scores of perWord) {
    for (const number of scores.keys()) candidates.add(number);
  }
  // The query's words run together can name a project none of them matches
  // alone: "lock nut" for Locknut.
  const wholeName = (entry) =>
    joined.length >= 4 &&
    entry.nameTails.some((tail) => tail.startsWith(joined));
  if (joined.length >= 4) {
    index.entries.forEach((entry, number) => {
      if (wholeName(entry)) candidates.add(number);
    });
  }

  const matches = [];
  for (const number of candidates) {
    const entry = index.entries[number];
    let sum = 0;
    let matched = 0;
    let inName = 0;
    const needles = new Set();
    perWord.forEach((scores, i) => {
      const hit = scores.get(number);
      if (!hit) return;
      sum += hit.score;
      matched += 1;
      needles.add(hit.needle);
      const wordStem = stem(required[i]);
      if (
        entry.nameTokens.some(
          (token) => token.startsWith(required[i]) || stem(token) === wordStem,
        )
      ) {
        inName += 1;
      }
    });
    const whole = wholeName(entry);
    let score = sum / required.length;
    if (whole) score = Math.max(score, WHOLE_NAME_SCORE);
    if (joined === entry.nameJoin) {
      if (required.length > 1 || entry.doc.trusted) score += EXACT_NAME_BONUS;
    } else if (entry.nameJoin.startsWith(joined)) {
      score += 1;
    }
    // A short name that is all about the query beats a long one that
    // mentions it.
    if (entry.nameTokens.length) {
      score += 2 * Math.min(1, inName / entry.nameTokens.length);
    }
    score += entry.doc.boost || 0;
    matches.push({
      doc: entry.doc,
      score,
      needles: [...needles],
      matched: whole ? required.length : matched,
    });
  }

  const most = matches.reduce((max, m) => Math.max(max, m.matched), 0);
  const partial = most > 0 && most < required.length;
  if (partial && !allowPartial) {
    return { results: [], total: 0, partial: false };
  }
  const kept = matches
    .filter((m) => m.matched === most && most > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.doc.rank || 0) - (a.doc.rank || 0) ||
        String(a.doc.name).length - String(b.doc.name).length ||
        String(a.doc.name).localeCompare(String(b.doc.name)),
    );
  return {
    results: kept
      .slice(0, limit)
      .map(({ doc, score, needles }) => ({ doc, score, needles })),
    total: kept.length,
    partial,
  };
}

/** "owner/repo" in lowercase, the key projects are known by here. */
function projectKey(owner, repoName) {
  return `${owner}/${repoName}`.toLowerCase();
}

/** Usage tier 1 to 5 from the projects table; unranked projects count as 1. */
function usageTier(record) {
  const tier = Number(record.ranking);
  return Number.isFinite(tier) && tier > 0 ? tier : 1;
}

/**
 * Turn the project records the search service returns into a searchable
 * catalog. Forks, and "-copy" duplicates of the owner's own project, are
 * folded into the project they copy, which takes the best usage tier of the
 * family: they are the same molecule, and listing each drowns out the rest.
 * A copy stays on its own when its original isn't in the list, or when it
 * belongs to `currentUser`, who may well be looking for it.
 *
 * - notes: { "owner/repo": "extra words to find it by" }, such as the
 *   hand-written notes in src/agent/moleculeLibrary.notes.json.
 * - complete: false when `records` is known not to be every project, so the
 *   caller should still ask the search service.
 */
export function buildCatalog(
  records,
  { currentUser, notes = {}, complete = true } = {},
) {
  const byKey = new Map();
  for (const record of records || []) {
    if (!record || !record.owner || !record.repoName) continue;
    byKey.set(projectKey(record.owner, record.repoName), record);
  }
  const notesByKey = new Map(
    Object.entries(notes).map(([repo, text]) => [repo.toLowerCase(), text]),
  );
  const mine = currentUser ? String(currentUser).toLowerCase() : null;

  /** Key of the project this one copies, if that project is in the list. */
  const originalOf = (record) => {
    if (typeof record.parentRepo === "string" && record.parentRepo) {
      const key = record.parentRepo.toLowerCase();
      return byKey.has(key) ? key : null;
    }
    const copy = /^(.+?)-copy[-\w]*$/i.exec(record.repoName);
    if (copy) {
      const key = projectKey(record.owner, copy[1]);
      return byKey.has(key) ? key : null;
    }
    return null;
  };
  const rootOf = (key) => {
    const seen = new Set([key]);
    let at = key;
    for (;;) {
      const next = originalOf(byKey.get(at));
      if (!next || seen.has(next)) return at;
      seen.add(next);
      at = next;
    }
  };

  const families = new Map(); // root key -> { record, copies, tier }
  const own = []; // the current user's copies, listed on their own
  for (const [key, record] of byKey) {
    const root = rootOf(key);
    if (root !== key && mine && String(record.owner).toLowerCase() === mine) {
      own.push({ record, copies: 0, tier: usageTier(record), copyOf: root });
      continue;
    }
    if (!families.has(root)) {
      families.set(root, {
        record: byKey.get(root),
        copies: 0,
        tier: usageTier(byKey.get(root)),
      });
    }
    const family = families.get(root);
    if (root !== key) {
      family.copies += 1;
      family.tier = Math.max(family.tier, usageTier(record));
    }
  }

  const docs = [...families.values(), ...own].map((project) => {
    const { record } = project;
    const key = projectKey(record.owner, record.repoName);
    const description = String(record.description || "").trim();
    const notes = notesByKey.get(key) || "";
    const topics = Array.isArray(record.topics)
      ? record.topics.map(String)
      : [];
    const rank = Number(record.userRanking) || 0;
    // A project nobody described loses a little, so between equals the one
    // that says what it is leads. One with no description or topics that
    // nobody uses, likes or has copied is most likely a first try, and
    // loses more.
    const described = Boolean(description || notes);
    const untouched =
      !described &&
      !topics.length &&
      project.tier === 1 &&
      !rank &&
      !project.copies;
    const neglect = untouched ? 2 : described ? 0 : 0.25;
    return {
      ...project,
      key,
      name: record.repoName,
      owner: record.owner,
      description,
      topics,
      inputs: Array.isArray(record.projectInputs)
        ? record.projectInputs.map((input) => String(input?.name || ""))
        : [],
      notes,
      // Tier 1 (nobody else uses it) to 5 adds 0 to 6, a bit over half of
      // what a word matching the name is worth.
      boost: 1.5 * (project.tier - 1) - neglect,
      trusted: project.tier >= 2,
      rank,
    };
  });
  return { index: createIndex(docs), docs, complete };
}

/** Projects of a catalog matching a query; see search for what comes back. */
export function searchCatalog(catalog, query, options) {
  return search(catalog.index, query, options);
}

/**
 * The projects other projects use most, most used first: what to offer
 * before anything is typed.
 */
export function mostUsed(catalog, limit = 12) {
  return catalog.docs
    .filter((doc) => doc.tier >= 2 && !doc.copyOf)
    .sort(
      (a, b) =>
        b.tier - a.tier ||
        b.rank - a.rank ||
        a.name.localeCompare(b.name),
    )
    .slice(0, limit);
}

/**
 * The longest word of a query: the one to send to the search service, which
 * matches a single string, when the catalog isn't there to search instead.
 */
export function longestWord(query) {
  return tokenize(query).reduce(
    (longest, word) => (word.length > longest.length ? word : longest),
    "",
  );
}

/**
 * Split text into [{ text, hit }] pieces so the parts that matched a search
 * can be highlighted. `anywhere` also marks a needle inside a word, as a
 * name is matched; otherwise only at the start of a word, as prose is.
 */
export function highlightParts(text, needles, { anywhere = false } = {}) {
  const source = String(text ?? "");
  if (!source) return [];
  if (!needles?.length) return [{ text: source, hit: false }];
  const lower = source.toLowerCase();
  const marks = new Array(source.length).fill(false);
  for (const needle of needles) {
    if (!needle) continue;
    let at = lower.indexOf(needle);
    while (at !== -1) {
      const before = source[at - 1];
      const startsWord =
        at === 0 ||
        !/[\p{L}\p{N}]/u.test(before) ||
        (/[a-z]/.test(before) && /[A-Z]/.test(source[at]));
      if (anywhere || startsWord) marks.fill(true, at, at + needle.length);
      at = lower.indexOf(needle, at + 1);
    }
  }
  const parts = [];
  for (let i = 0; i < source.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.hit === marks[i]) last.text += source[i];
    else parts.push({ text: source[i], hit: marks[i] });
  }
  return parts;
}
