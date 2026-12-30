/**
 * In-page implementation of the local agent tools (see ./tools.js).
 *
 * Everything here works on the live project graph through the same code paths
 * the editor UI uses: parameters change through each atom's own properties
 * panel handlers, atoms and connectors are placed with Molecule#placeAtom and
 * Molecule#placeConnector, and every change records the app's normal undo
 * commands. One agent edit is grouped into a single undo step.
 *
 * Loaded lazily by the bridge client only after the user turns the bridge on.
 */
import GlobalVariables from "../js/globalvariables.js";
import {
  AddAtomCommand,
  CompositeCommand,
  DeleteAtomsCommand,
  DeleteConnectorCommand,
  ValueChangeCommand,
} from "../js/undoCommands.js";
import { meshKey, splitDisplayMesh } from "../js/displayScheduler.js";
import { exportGeometryAsGLB } from "../js/exportGLB.js";
import { exportGeometryAsPDF } from "../js/patternPdf.js";
import { displayMaterialOf } from "../js/materials.js";
import {
  extractBase64FromDataURL,
  generateMeshPNG,
} from "../js/meshPNGGenerator.js";
import AttachmentPoint from "../prototypes/attachmentpoint.js";
import { ObservableEntity, Status } from "../prototypes/observableEntity.js";
import { isDeferred, isStale, pin, unpin } from "../js/demand.js";
import { FILE_VERSION } from "../js/fileVersion.js";
import { openFabrication } from "../molecules/fabrication.js";
import { compileParts, unusedParts } from "../js/BOM.js";
import { extractBomList, flattenAssembly } from "../worker/util";
import { parseTransformedId } from "../worker/lazyTransform";
import {
  hasShapes,
  isReferenceLeaf,
  referencesOf,
  summarizeReference,
  withoutReferences,
} from "../js/referenceItems.js";
import {
  REFERENCE_TYPES,
  getAsset,
  registerAsset,
  pdfPageOf,
  pdfText,
  renderPdfReference,
} from "../js/referenceFiles.js";
import { createReferenceObjects } from "../js/referenceObjects.js";
import {
  traceReference,
  viewReference,
  viewReferencePixels,
} from "./referenceTrace.js";
import {
  drawThroughCamera,
  meshEdgeSegments,
  photoPlacement,
  pixelOnPlane,
  placedPhotoCamera,
  solveCamera,
} from "./photoCamera.js";
import {
  SECTION_AXES,
  SECTION_COLORS,
  cutTriangles,
  drawSection,
  measureScan,
  meshTriangles,
  referenceTriangles,
  segmentsBounds,
} from "./scanMeasure.js";
import { millimetersPerUnit, unitAbbreviation } from "../js/units.js";
import {
  addOrDeletePorts,
  keepsOneFreeInput,
  restoreFreeInput,
} from "../js/alwaysOneFreeInput.js";
import { arrangeAtoms, layoutView, moleculeGraph } from "../js/arrangeAtoms.js";
import { layoutQuality } from "../js/atomLayout.js";
import { MAX_SAVED_VALUE_LENGTH } from "../js/savedValueLimit.js";
import { isTranspilerReady } from "../molecules/code.js";
import { fetchGitHubFileContent } from "../js/githubFileUtils.js";
import { getSignedInOctokit, Octokit } from "../js/githubClient.js";
import moleculeLibrary from "./moleculeLibrary.json";
import { agentBridge } from "./bridgeClient.js";
import { ERROR_CODES, ToolError } from "./protocol.js";
import {
  BATCHABLE_TOOLS,
  MAX_PROJECT_DESCRIPTION_LENGTH,
  TOOLS_BY_NAME,
} from "./tools.js";

/** Whether a geometry id has been moved or rotated (see lazyTransform.ts). */
const isTransformedId = (id) => !!id && !!parseTransformedId(id);

/** Window event fired after every agent edit so UI can refresh. */
export const AGENT_EDIT_EVENT = "abundance-agent-edit";
/** Window event asking the UI to make an atom the active (panel) atom. */
export const AGENT_SELECT_EVENT = "abundance-agent-select";

const MAX_STRING = 400;
/**
 * Types the agent can't add: Output is created with each molecule, Box is the
 * editor's selection-rectangle helper (also hidden from the add menu), and a
 * GitHubMolecule needs the user to pick a repository.
 */
const NOT_ADDABLE = new Set([
  "Output",
  "Box",
  "GitHubMolecule",
  // Made by the editor's Fabrication switch
  "Fabrication",
  "FinishedDesign",
]);

/**
 * Default `type` for the atoms GlobalVariables.isReferencableByName covers,
 * matching their constructors (src/molecules/input.js, constant.js).
 */
const DEFAULT_REFERENCABLE_TYPES = { Input: "number", Constant: "constant" };

/** The same molecule search the editor's GitHub search menu uses. */
const SEARCH_URL =
  "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/scan-search-abundance";

/**
 * Network access used by the library tools. Swappable so tests don't reach
 * GitHub or the search service.
 */
const SEARCH_STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
]);

/**
 * Lowercase stems of a search query's words: "Flattening curved faces" ->
 * ["flat", "curv", "fac"]. Stems are matched as substrings, so they find the
 * other forms of each word too.
 */
export function searchTerms(query) {
  const words = String(query || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    // Keep short sizes such as "m3" and "m8", which mix letters and digits.
    .filter(
      (w) =>
        (w.length >= 3 || (/\d/.test(w) && /[a-z]/.test(w))) &&
        !SEARCH_STOP_WORDS.has(w),
    );
  const stems = words.map((word) => {
    let stem = word;
    for (let i = 0; i < 2; i++) {
      const next = stem.replace(/(able|ible|ing|ed|es|en|er|ly|s|e)$/, "");
      if (next.length < 3) break;
      stem = next;
    }
    // "flatt" -> "flat"
    if (/([b-df-hj-np-tv-z])\1$/.test(stem) && stem.length > 3) {
      stem = stem.slice(0, -1);
    }
    return stem;
  });
  return [...new Set(stems)].slice(0, 6);
}

/** Copies and forks of another project, which clutter search results. */
function isCopy(r) {
  return Boolean(r.parentRepo) || /-copy\d*$/i.test(r.repoName);
}

function privateMoleculeError(owner, repo) {
  return new ToolError(
    ERROR_CODES.PERMISSION_DENIED,
    `${owner}/${repo} is private; the agent can only import public molecules.`,
  );
}

const fetchers = {
  /**
   * Parsed project.abundance of a public GitHub molecule. Uses the user's login
   * when there is one, because signed-out requests are limited to 60 an hour.
   * The login may be able to read private repositories, so those are refused.
   */
  async projectFile(owner, repo) {
    const signedIn = getSignedInOctokit();
    if (signedIn) {
      const { data } = await signedIn.request("GET /repos/{owner}/{repo}", {
        owner,
        repo,
      });
      if (data.private !== false) throw privateMoleculeError(owner, repo);
    }
    const octokit =
      signedIn ??
      new Octokit({ headers: { "X-GitHub-Api-Version": "2022-11-28" } });
    const response = await octokit.request(
      "GET /repos/{owner}/{repo}/contents/project.abundance",
      { owner, repo },
    );
    return JSON.parse(await fetchGitHubFileContent(response.data, { octokit }));
  },
  /**
   * Check that a file exists in a public repository, without using the
   * GitHub API's rate limit. raw.githubusercontent.com serves public files
   * only, so a private repository's file is not found.
   */
  async publicFile({ owner, repo, ref, path }) {
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(
      `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref || "HEAD")}/${encodedPath}`,
      { method: "HEAD" },
    );
    if (!res.ok) {
      throw new Error(
        res.status === 404 ? "not found" : `GitHub returned ${res.status}`,
      );
    }
  },
  /** Raw search results: [{ owner, repoName, description, ranking, ... }]. */
  async search(query) {
    const url =
      `${SEARCH_URL}?attribute=searchField&yearShow=2&mode=all&query=` +
      encodeURIComponent(query);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`search failed (${res.status})`);
    return (await res.json()).repos || [];
  },
};

let atomCatalog = null;

/**
 * Describe every addable built-in atom by constructing one in a detached
 * sandbox molecule and reading its description, inputs, and panel fields.
 * Built once per page load; always matches the running code.
 */
function buildAtomCatalog() {
  if (atomCatalog) return atomCatalog;
  const types = GlobalVariables.availableTypes || {};
  const MoleculeClass = types.molecule?.creator;
  const sandbox = MoleculeClass
    ? new MoleculeClass({
        x: 0,
        y: 0,
        parent: null,
        uniqueID: "agent-catalog-sandbox",
      })
    : null;
  const categories = {};
  for (const [key, entry] of Object.entries(types)) {
    if (!entry.atomCategory || NOT_ADDABLE.has(entry.atomType)) continue;
    const item = { type: entry.atomType };
    try {
      const probe = new entry.creator({
        parent: sandbox,
        uniqueID: `agent-catalog-${key}`,
        x: 0.5,
        y: 0.5,
      });
      if (probe.description && probe.description !== "none") {
        item.description = summarizeValue(probe.description);
      }
      const inputs = (probe.inputs || []).map((ap) => {
        const input = { name: ap.name, type: ap.valueType };
        const def = ap.defaultValue ?? ap.value;
        if (def !== undefined && def !== null && ap.valueType !== "geometry") {
          input.default = summarizeValue(def);
        }
        return input;
      });
      if (inputs.length) item.inputs = inputs;
      const inputNames = new Set(inputs.map((i) => i.name));
      const fields = collectParams(probe)
        .map((p) => p.label)
        .filter((label) => !inputNames.has(label));
      if (fields.length) item.panel_fields = fields;
    } catch {
      // Some atoms need a loaded project to construct; list them by name.
    }
    (categories[entry.atomCategory] ||= []).push(item);
  }
  atomCatalog = { categories };
  return atomCatalog;
}

function libraryEntry(repo) {
  const wanted = String(repo).toLowerCase();
  return (moleculeLibrary.molecules || []).find(
    (m) => m.repo.toLowerCase() === wanted,
  );
}

function parseRepo(repo) {
  const match = /^([\w.-]+)\/([\w.-]+)$/.exec(String(repo).trim());
  if (!match) {
    throw new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `"${repo}" is not a repository. Use "owner/name", e.g. "BarbourSmith/RotatePattern".`,
    );
  }
  return { owner: match[1], repoName: match[2] };
}

/** Import atom file types by extension. */
const IMPORT_FILE_TYPES = {
  step: "STEP",
  stp: "STEP",
  stl: "STL",
  svg: "SVG",
  ...Object.fromEntries(
    Object.entries(REFERENCE_TYPES).flatMap(([type, { extensions }]) =>
      extensions.map((extension) => [extension, type]),
    ),
  ),
};

/** The extensions Import atoms load, for messages. */
const IMPORT_EXTENSIONS = Object.keys(IMPORT_FILE_TYPES)
  .map((extension) => "." + extension)
  .join(", ");

/** The Import atom file type for a file name, or a ToolError. */
function importFileType(name) {
  const extension = name.includes(".")
    ? name.slice(name.lastIndexOf(".") + 1).toLowerCase()
    : "";
  const type = IMPORT_FILE_TYPES[extension];
  if (!type) {
    throw new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `${name} can't be imported. Import atoms load ${IMPORT_EXTENSIONS} files.`,
    );
  }
  return type;
}

/**
 * Split a GitHub file address into its repository, ref, and path. Accepts
 * github.com/<owner>/<repo>/blob|raw/<ref>/<path> and
 * raw.githubusercontent.com/<owner>/<repo>/[refs/heads/]<ref>/<path>.
 * A ref containing "/" can't be told apart from the path, so the first
 * segment after the repository is taken as the ref.
 */
export function parseGitHubFileUrl(url) {
  const invalid = (why) =>
    new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `${why} Give the file's GitHub address, such as "https://github.com/owner/repo/blob/main/part.step".`,
    );
  let parsed;
  try {
    parsed = new URL(String(url).trim());
  } catch {
    throw invalid(`"${url}" is not a web address.`);
  }
  let segments = parsed.pathname.split("/").filter(Boolean);
  try {
    segments = segments.map(decodeURIComponent);
  } catch {
    throw invalid(`"${url}" is not a valid address.`);
  }
  let owner, repo, rest;
  if (parsed.hostname === "github.com") {
    [owner, repo] = segments;
    if (!["blob", "raw"].includes(segments[2])) {
      throw invalid(`"${url}" doesn't point to a file.`);
    }
    rest = segments.slice(3);
  } else if (parsed.hostname === "raw.githubusercontent.com") {
    [owner, repo] = segments;
    rest = segments.slice(2);
  } else {
    throw invalid(`"${url}" isn't on GitHub.`);
  }
  if (rest[0] === "refs" && ["heads", "tags"].includes(rest[1])) {
    rest = rest.slice(2);
  }
  const [ref, ...pathParts] = rest;
  if (!owner || !repo || !ref || pathParts.length === 0) {
    throw invalid(`"${url}" doesn't point to a file.`);
  }
  const path = pathParts.join("/");
  const name = pathParts[pathParts.length - 1];
  return { owner, repo, ref, path, name, type: importFileType(name) };
}

/**
 * The atoms the editor lets users rename (through a name field in the
 * properties panel). Every other atom keeps its type's default name.
 */
const RENAMABLE_TYPES = new Set(["Molecule", "Input", "Constant"]);

/** Name -> atom for atoms added earlier in the running apply_edits batch. */
let batchAliases = null;
const PARAM_TYPES = new Set([
  "number",
  "string",
  "boolean",
  "select",
  "range",
  "rangeSlider",
  "point",
  "color",
  "array",
]);

/** Most entries of an array param get_atom shows. */
const MAX_LIST = 200;

// ---------------------------------------------------------------------------
// Graph helpers
// ---------------------------------------------------------------------------

function isMolecule(atom) {
  return (
    !!atom &&
    (atom.atomType === "Molecule" || atom.atomType === "GitHubMolecule") &&
    Array.isArray(atom.nodesOnTheScreen)
  );
}

function topLevel() {
  const top = GlobalVariables.topLevelMolecule;
  if (!top) {
    throw new ToolError(
      ERROR_CODES.NO_PROJECT,
      "No project is open in this tab. Ask the user to open one.",
    );
  }
  return top;
}

function children(molecule) {
  return isMolecule(molecule) ? molecule.nodesOnTheScreen : [];
}

/**
 * How the project is built: Code atoms against built-in atoms, counted in the
 * project's own molecules (imported GitHub molecules count once and aren't
 * opened). Molecules, Inputs, and Outputs are structure, not counted as either.
 */
export function countAtomKinds(root) {
  const counts = { code: 0, built_in: 0, molecules: 0, github_molecules: 0 };
  const stack = [...children(root)];
  while (stack.length) {
    const atom = stack.pop();
    if (atom.atomType === "GitHubMolecule") counts.github_molecules += 1;
    else if (atom.atomType === "Molecule") {
      counts.molecules += 1;
      stack.push(...children(atom));
    } else if (atom.atomType === "Code") counts.code += 1;
    else if (atom.atomType !== "Output" && atom.atomType !== "Input") {
      counts.built_in += 1;
    }
  }
  return counts;
}

/** A nudge when Code atoms have taken the place of built-ins. */
export function codeAtomAdvice({ code, built_in }) {
  if (code < 2 || code * 4 <= built_in) return null;
  return `${code} Code atoms against ${built_in} built-in atoms. Most parts should be built from built-in atoms (get_modeling_guide has a recipe for each common feature); rebuild Code atoms that only make boxes, cylinders, holes, patterns, or moves.`;
}

/** Depth-first walk of every atom below (and including) `root`. */
function walk(root, visit) {
  const stack = [root];
  while (stack.length) {
    const atom = stack.pop();
    visit(atom);
    const kids = children(atom);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

/** Path of names from the top-level molecule down to `atom`. */
export function atomPath(atom) {
  const names = [];
  let current = atom;
  while (current) {
    names.unshift(current.name ?? current.atomType ?? "?");
    current = current.parent;
  }
  return names.join("/");
}

function ancestors(atom) {
  const chain = [];
  let current = atom;
  while (current) {
    chain.unshift(current);
    current = current.parent;
  }
  return chain;
}

/**
 * Resolve an atom reference: a unique ID ("id-42") or a slash-separated path
 * of names. The top-level molecule's name may be included or left out. An
 * empty or missing reference means the calling chat's open molecule (see
 * defaultMolecule).
 */
export function resolveAtom(ref, { allowEmpty = true, ctx } = {}) {
  const top = topLevel();
  if (ref === undefined || ref === null || String(ref).trim() === "") {
    if (!allowEmpty) {
      throw new ToolError(ERROR_CODES.INVALID_PARAMS, "An atom is required.");
    }
    return defaultMolecule(ctx);
  }
  const text = String(ref).trim();

  // Inside apply_edits, names given to atoms added earlier in the batch keep
  // pointing at them even if the atom renamed itself (Equation atoms take
  // their equation as their name).
  const alias = batchAliases?.get(text);
  if (alias && ancestors(alias)[0] === top) return alias;

  // Unique IDs never contain "/". Older projects use numeric IDs, newer ones
  // "id-42", so compare as strings and fall back to a name lookup.
  if (!text.includes("/")) {
    let found = null;
    walk(top, (atom) => {
      if (!found && String(atom.uniqueID) === text) found = atom;
    });
    if (found) return found;
    if (
      /^(id-)?\d+$/.test(text) &&
      !children(top).some((a) => a.name === text)
    ) {
      throw new ToolError(ERROR_CODES.NOT_FOUND, `No atom has ID ${text}.`);
    }
  }

  const segments = text
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (segments.length && segments[0] === top.name) segments.shift();

  // A path may start from a molecule added earlier in the batch, such as
  // "leg/Output", so the agent can wire inside a molecule it just made.
  let current = top;
  const start = segments.length > 1 && batchAliases?.get(segments[0]);
  if (start && ancestors(start)[0] === top) {
    current = start;
    segments.shift();
  }
  for (let i = 0; i < segments.length; i++) {
    const name = segments[i];
    const matches = children(current).filter((a) => a.name === name);
    if (matches.length === 0) {
      const available = children(current)
        .map((a) => a.name)
        .filter((n) => n !== undefined);
      throw new ToolError(
        ERROR_CODES.NOT_FOUND,
        `No atom named "${name}" in ${atomPath(current)}. It contains: ${available.join(", ") || "nothing"}.`,
      );
    }
    if (matches.length > 1) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `Several atoms in ${atomPath(current)} are named "${name}". Use one of these IDs instead: ${matches
          .map((a) => String(a.uniqueID))
          .join(", ")}.`,
      );
    }
    current = matches[0];
  }
  return current;
}

function resolveMolecule(ref, ctx) {
  const atom = resolveAtom(ref, { ctx });
  if (!isMolecule(atom)) {
    throw new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `${atomPath(atom)} is a ${atom.atomType}, not a molecule.`,
    );
  }
  return atom;
}

// ---------------------------------------------------------------------------
// Each chat's open molecule
// ---------------------------------------------------------------------------

/**
 * The molecule each chat last opened (open_molecule, select_atom), by chat
 * ID ("" for calls that name no chat). Omitted molecule and atom arguments use
 * it, so one chat moving the editor doesn't move where another chat's edits
 * land.
 */
const chatMolecules = new Map();
/** The editor's open molecule as an agent last left it. */
let agentLeftEditorAt = null;
/** The molecule the user last opened in the editor themselves. */
let userMolecule = null;

function chatKey(ctx) {
  return ctx?.chat?.id ?? "";
}

/** True while an atom is still part of the open project. */
function inProject(atom) {
  const top = topLevel();
  let a = atom;
  for (let guard = 0; a && a !== top && guard < 1000; guard++) {
    const parent = a.parent;
    if (!parent || !children(parent).includes(a)) return false;
    a = parent;
  }
  return !!a && a === top;
}

/**
 * Where a chat's omitted molecule and atom arguments point: the molecule it
 * last opened, until the user opens another one in the editor, which every
 * chat then follows. A chat that hasn't opened one follows the user.
 */
function defaultMolecule(ctx) {
  const top = topLevel();
  const editor = GlobalVariables.currentMolecule || top;
  if (editor !== agentLeftEditorAt) {
    // The user opened another molecule since an agent last moved the editor
    chatMolecules.clear();
    agentLeftEditorAt = editor;
    userMolecule = editor;
  }
  for (const molecule of [chatMolecules.get(chatKey(ctx)), userMolecule]) {
    if (molecule && inProject(molecule)) return molecule;
  }
  return editor;
}

/** Open a molecule in the editor for a chat, as that chat's open molecule. */
function navigateFor(ctx, molecule) {
  defaultMolecule(ctx); // first notice a molecule the user opened
  navigateTo(molecule);
  chatMolecules.set(chatKey(ctx), molecule);
  agentLeftEditorAt = GlobalVariables.currentMolecule || topLevel();
}

/** Refuse edits inside imported GitHub molecules: they belong to another repo. */
function assertEditable(atom) {
  for (const a of ancestors(atom).slice(0, -1)) {
    if (a.atomType === "GitHubMolecule") {
      throw new ToolError(
        ERROR_CODES.PERMISSION_DENIED,
        `${atomPath(atom)} is inside the imported GitHub molecule ${atomPath(a)}, which is read-only here. Edit that project instead.`,
      );
    }
  }
}

/** Refuse to add atoms to an imported GitHub molecule or anything inside one. */
function assertEditableContainer(molecule) {
  for (const a of ancestors(molecule)) {
    if (a.atomType === "GitHubMolecule") {
      throw new ToolError(
        ERROR_CODES.PERMISSION_DENIED,
        `${atomPath(molecule)} is inside the imported GitHub molecule ${atomPath(a)}, which is read-only here.`,
      );
    }
  }
}

function findInput(atom, name) {
  // Free inputs are named inconsistently ("Shape 1", "Shape2"), so match
  // them with or without the space.
  const squash = (n) => String(n).replace(/\s+/g, "");
  const input =
    (atom.inputs || []).find(
      (ap) => ap.name === name || ap.oldNames?.includes(name),
    ) || (atom.inputs || []).find((ap) => squash(ap.name) === squash(name));
  if (!input) {
    const names = (atom.inputs || []).map((ap) => ap.name);
    throw new ToolError(
      ERROR_CODES.NOT_FOUND,
      `${atomPath(atom)} has no input "${name}". Inputs: ${names.join(", ") || "none"}.`,
    );
  }
  return input;
}

// ---------------------------------------------------------------------------
// Serialization helpers (results must be small, JSON-safe, and acyclic)
// ---------------------------------------------------------------------------

function isGeometryValue(value) {
  return (
    !!value &&
    typeof value === "object" &&
    "geometry" in value &&
    ("geometryType" in value || Array.isArray(value.geometry))
  );
}

export function summarizeValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    return value.length > MAX_STRING
      ? value.slice(0, MAX_STRING) + `… (${value.length} chars)`
      : value;
  }
  if (isGeometryValue(value)) {
    const references = referencesOf(value);
    if (references.length && !hasShapes(value)) {
      return `<references: ${references.map((r) => r.name).join(", ")}>`;
    }
    const carried = references.length
      ? ` with ${references.length} reference file(s)`
      : "";
    return `<${value.geometryType || "assembly"} geometry${carried}>`;
  }
  if (Array.isArray(value)) {
    if (value.length <= 16 && value.every((v) => typeof v !== "object")) {
      return value;
    }
    return `<array of ${value.length}>`;
  }
  try {
    const json = JSON.stringify(value);
    if (json && json.length <= MAX_STRING) return JSON.parse(json);
  } catch {
    // fall through
  }
  return `<${value.constructor?.name || "object"}>`;
}

function atomRef(atom) {
  return { id: String(atom.uniqueID), path: atomPath(atom) };
}

/**
 * An atom's status as agents see it. One nothing needs yet isn't computed
 * (see js/demand.js): "deferred" rather than the internal "disabled".
 */
function statusOf(atom) {
  return isDeferred(atom) ? "deferred" : atom.status;
}

const DEFERRED_NOTE =
  "atoms are deferred: nothing uses their results (no Output, Export, Gcode or README reaches them), so they aren't computed until their molecule is opened, and nothing here checked them. get_atom, render_image and check_geometry compute one on demand; open_molecule computes a whole molecule.";

function alertText(atom) {
  if (atom.alert && atom.alert.type && atom.alert.type !== "none") {
    return atom.alert.message || null;
  }
  return null;
}

/**
 * The Input atom types that hold picks on the geometry wired in, as
 * src/molecules/input.js stores them: per-leaf edge or face numbers, or leaf
 * numbers for parts.
 */
const SELECTION_KINDS = {
  edgeselect: {
    kind: "edge",
    plural: "edges",
    field: "selectedEdgeData",
    apply: "applyEdgeSelection",
  },
  faceselect: {
    kind: "face",
    plural: "faces",
    field: "selectedFaceData",
    apply: "applyFaceSelection",
  },
  partselect: {
    kind: "part",
    plural: "parts",
    field: "selectedLeafIndexes",
    apply: "applyPartSelection",
  },
};

/** The selection Input atom behind a molecule's input, or null. */
function selectionInputOf(ap) {
  const inputAtom = ap?.options?.inputAtom;
  return inputAtom && SELECTION_KINDS[inputAtom.type] ? inputAtom : null;
}

/**
 * Leaf number (how an Input atom stores picks: every leaf counts) to part
 * number (how agent tools number parts: empty leaves are skipped).
 */
function leafToPart(value) {
  const map = [];
  if (!isGeometryValue(value)) return map;
  let part = 0;
  flattenAssembly(value).forEach((leaf, i) => {
    map[i] = leaf.geometry === EMPTY_SHAPE ? null : part++;
  });
  return map;
}

/** An input's picks, numbered as set_input_selection takes them. */
function describePicks(inputAtom, value) {
  const spec = SELECTION_KINDS[inputAtom.type];
  const map = leafToPart(value);
  const part = (leaf) => map[leaf] ?? Number(leaf);
  if (spec.kind === "part") {
    return (inputAtom.selectedLeafIndexes || []).map((leaf) => ({
      part: part(leaf),
    }));
  }
  return Object.entries(inputAtom[spec.field] || {}).flatMap(
    ([leaf, indexes]) =>
      (indexes || []).map((index) => ({ part: part(leaf), index })),
  );
}

function describeInputs(atom) {
  return (atom.inputs || []).map((ap) => {
    const entry = { name: ap.name, type: ap.valueType };
    const connector = ap.connectors?.[0];
    if (connector) {
      const source = connector.attachmentPoint1?.parentMolecule;
      if (source) entry.from = atomRef(source);
    } else {
      if (ap.currentEquation) entry.equation = ap.currentEquation;
      if (ap.valueType !== "geometry") entry.value = summarizeValue(ap.value);
    }
    const selector = selectionInputOf(ap);
    if (selector) {
      entry.selects = SELECTION_KINDS[selector.type].plural;
      const picks = describePicks(selector, ap.value);
      entry.picks = picks.slice(0, 20);
      if (picks.length > 20) entry.pick_count = picks.length;
    }
    if (ap.isOptional) entry.optional = true;
    return entry;
  });
}

function describeFeeds(atom) {
  if (!atom.output?.connectors) return [];
  return atom.output.connectors
    .map((c) => {
      const target = c.attachmentPoint2?.parentMolecule;
      if (!target) return null;
      return { ...atomRef(target), input: c.attachmentPoint2.name };
    })
    .filter(Boolean);
}

function describeAtomBrief(atom, depth) {
  const entry = {
    id: String(atom.uniqueID),
    name: atom.name,
    type: atom.atomType,
    status: statusOf(atom),
  };
  // Computed before it was deferred, from what has changed since
  if (isStale(atom)) entry.stale = true;
  const alert = alertText(atom);
  if (alert) entry.error = alert;
  const inputs = describeInputs(atom);
  if (inputs.length) entry.inputs = inputs;
  const feeds = describeFeeds(atom);
  if (feeds.length) entry.feeds = feeds;
  if (!isGeometryValue(atom.value) && atom.status === Status.READY) {
    const v = summarizeValue(atom.value);
    if (v !== null && typeof v !== "object") entry.value = v;
  }
  if (isMolecule(atom)) {
    if (depth > 1) {
      entry.atoms = children(atom).map((a) => describeAtomBrief(a, depth - 1));
    } else {
      entry.atom_count = children(atom).length;
    }
  }
  return entry;
}

/**
 * Read an atom's properties-panel fields. We pass a setter that forwards to
 * the panel's real setter and restore it afterwards, so reading params never
 * disconnects the open properties panel from the atom.
 */
function collectParams(atom) {
  const existing = atom.setInputChanged;
  const forward = (value) => {
    if (typeof existing === "function") existing(value);
  };
  let config = {};
  try {
    config = atom.createInputParams(forward) || {};
  } finally {
    atom.setInputChanged = existing;
  }
  const out = [];
  const visit = (entries) => {
    for (const [key, cfg] of entries) {
      if (!cfg || typeof cfg !== "object") continue;
      if (cfg.type === "group" && cfg.children) {
        visit(Object.entries(cfg.children));
        continue;
      }
      if (!PARAM_TYPES.has(cfg.type) || typeof cfg.onChange !== "function") {
        continue;
      }
      out.push({ key, label: cfg.label ?? key, config: cfg });
    }
  };
  visit(Object.entries(config));
  return out;
}

/**
 * Why a parameter may not be listed yet, for set_param's error: some come
 * from an atom's inputs, and this atom's inputs have no result to read.
 */
function inputsPendingNote(atom) {
  if (atom.inputsAreReady?.() !== false) return "";
  return " Some parameters come from an atom's inputs, like the tags an Extract Tag lists, and this one's inputs have no result yet. Connect them and call wait_for_settle, then get_atom to see its parameters.";
}

/** An array param's value: the whole list when it's a short list of values. */
function summarizeList(value) {
  if (
    Array.isArray(value) &&
    value.length <= MAX_LIST &&
    value.every((v) => v === null || typeof v !== "object")
  ) {
    return value.map((v) => (typeof v === "string" ? summarizeValue(v) : v));
  }
  return summarizeValue(value);
}

function describeParam({ label, config }) {
  const entry = {
    label,
    type: config.type,
    value:
      config.type === "array"
        ? summarizeList(config.value)
        : summarizeValue(config.value),
  };
  if (config.options) {
    entry.options = Array.isArray(config.options)
      ? config.options
      : Object.keys(config.options);
  }
  if (config.min !== undefined) entry.min = config.min;
  if (config.max !== undefined) entry.max = config.max;
  // A slider stops only on its steps (and at both ends)
  if (config.type === "rangeSlider" && config.step !== undefined) {
    entry.step = config.step;
  }
  if (config.disabled) entry.disabled = "driven by a connection";
  return entry;
}

function coerceParamValue(param, value) {
  const { type, options } = param.config;
  switch (type) {
    case "number":
    case "range":
    case "rangeSlider": {
      const n = Number(value);
      if (!Number.isFinite(n)) {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          `"${param.label}" needs a number, got ${JSON.stringify(value)}.`,
        );
      }
      return n;
    }
    case "boolean":
      if (typeof value === "boolean") return value;
      if (value === "true") return true;
      if (value === "false") return false;
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `"${param.label}" needs true or false.`,
      );
    case "point": {
      if (
        !Array.isArray(value) ||
        value.length !== 3 ||
        value.some((v) => !Number.isFinite(Number(v)))
      ) {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          `"${param.label}" needs [x, y, z] numbers.`,
        );
      }
      return value.map(Number);
    }
    case "array":
      return coerceList(param, value);
    case "select": {
      const allowed = Array.isArray(options)
        ? options
        : Object.keys(options || {});
      const text = String(value);
      if (allowed.length && !allowed.includes(text)) {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          `"${param.label}" must be one of: ${allowed.join(", ")}.`,
        );
      }
      return text;
    }
    default:
      if (typeof value === "object") {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          `"${param.label}" needs a text or number value.`,
        );
      }
      return String(value);
  }
}

/**
 * A list for an array param, such as an array Input's Default Values: a list
 * of numbers, text, or true/false, or that list as JSON or comma-separated
 * text. Entries follow the field's element type where it has one.
 */
function coerceList(param, value) {
  const fail = (why) =>
    new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `"${param.label}" needs a list, such as [10, 20, 35]${why ? `: ${why}` : ""}.`,
    );
  let list = value;
  if (typeof list === "string") {
    const text = list.trim();
    if (text.startsWith("[")) {
      try {
        list = JSON.parse(text);
      } catch {
        throw fail(`${text} isn't valid JSON`);
      }
    } else {
      list = text
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter((s) => s !== "");
    }
  }
  if (!Array.isArray(list)) throw fail();
  if (list.some((v) => v === null || typeof v === "object")) {
    throw fail("each entry is one number, text, or true/false");
  }
  switch (param.config.elementType) {
    case "number":
      return list.map((v) => {
        const n = typeof v === "string" && v.trim() === "" ? NaN : Number(v);
        if (!Number.isFinite(n))
          throw fail(`${JSON.stringify(v)} isn't a number`);
        return n;
      });
    case "boolean":
      return list.map((v) => v === true || String(v).toLowerCase() === "true");
    case "string":
      return list.map(String);
    default:
      return list;
  }
}

async function summarizeGeometry(atom) {
  const value = atom.value;
  const summary = {
    geometryType: value.geometryType || "assembly",
  };
  const cad = GlobalVariables.cad;
  const context = atom.getContext();
  const tasks = [];
  if (cad?.getBoundingBox) {
    tasks.push(
      withTimeout(cad.getBoundingBox(value, context), 20000).then((bounds) => {
        if (bounds?.min && bounds?.max) {
          const round = (n) => Math.round(n * 1000) / 1000;
          summary.bounding_box = {
            min: bounds.min.map(round),
            max: bounds.max.map(round),
            size: bounds.max.map((v, i) => round(v - bounds.min[i])),
          };
        }
      }),
    );
  }
  if (cad?.extractParts) {
    tasks.push(
      withTimeout(cad.extractParts(value), 20000).then((leaves) => {
        if (!Array.isArray(leaves)) return;
        // References are listed on their own, not counted as parts
        summary.part_count = leaves.filter(
          (leaf) => !isReferenceLeaf(leaf),
        ).length;
        const tags = new Set();
        const colors = new Set();
        const materials = new Set();
        leaves.forEach((leaf) => {
          (leaf.tags || []).forEach((t) => tags.add(t));
          if (leaf.color) colors.add(leaf.color);
          // Keep outs show as their tag; default isn't worth listing
          const material = displayMaterialOf(leaf);
          if (material === "glass" || material === "metal")
            materials.add(material);
        });
        if (tags.size) summary.tags = [...tags].slice(0, 50);
        if (colors.size) summary.colors = [...colors].slice(0, 20);
        if (materials.size) summary.materials = [...materials];
      }),
    );
  }
  const results = await Promise.allSettled(tasks);
  const failed = results.find((r) => r.status === "rejected");
  if (failed)
    summary.note = `Some details unavailable: ${failed.reason?.message || failed.reason}`;
  return summary;
}

// ---------------------------------------------------------------------------
// Geometry diagnostics (run in the mesh worker pool, only when asked)
// ---------------------------------------------------------------------------

/** geometryProvider.EMPTY_SHAPE_SENTINEL: a part cut away to nothing. */
const EMPTY_SHAPE = "emptyshape";

/** Parts in the order the mesh worker numbers them. */
function partsOf(value) {
  return flattenAssembly(value).filter((leaf) => leaf.geometry !== EMPTY_SHAPE);
}

function partOf(atom, value, index) {
  const parts = partsOf(value);
  if (!parts[index]) {
    throw new ToolError(
      ERROR_CODES.NOT_FOUND,
      `${atomPath(atom)} has ${parts.length} part(s), numbered from 0; there is no part ${index}.`,
    );
  }
  return parts[index];
}

function minFeatureFor(value) {
  if (value !== undefined) {
    if (!(value > 0)) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        '"min_feature" must be greater than 0.',
      );
    }
    return value;
  }
  return topLevel().unitsKey === "Inches" ? 0.01 : 0.25;
}

async function meshWorkerCall(method, args, timeoutMs) {
  if (!GlobalVariables.pool) {
    throw new ToolError(
      ERROR_CODES.CONFLICT,
      "The page's mesh workers aren't running yet.",
    );
  }
  const worker = await GlobalVariables.pool.proxy();
  return withTimeout(worker[method](...args), timeoutMs);
}

function inspectParts(atom, value, opts) {
  return meshWorkerCall(
    "inspectParts",
    [value, atom.getContext(), opts],
    opts.budgetMs + 60000,
  );
}

/** The parts of an inspectParts report that have problems, for the agent. */
function problemParts(report) {
  return report.parts
    .filter((p) => p.problems.length)
    .map((p) => ({
      part: p.index,
      ...(p.tags?.length ? { tags: p.tags } : {}),
      problems: p.problems,
      ...(p.bounding_box ? { bounding_box: p.bounding_box } : {}),
      ...(p.unmeshed_faces ? { unmeshed_faces: p.unmeshed_faces } : {}),
      ...(p.sliver_faces ? { sliver_faces: p.sliver_faces } : {}),
    }));
}

function describePart(p) {
  const { index, ...rest } = p;
  return { index, ...rest };
}

/**
 * geometry_warnings for get_atom: a short check, so get_atom stays quick on
 * big assemblies. check_geometry runs the full one.
 */
async function geometryWarnings(atom, value, part) {
  const minFeature = minFeatureFor(undefined);
  if (part !== undefined) {
    partOf(atom, value, part);
    const report = await inspectParts(atom, value, {
      part,
      minFeature,
      budgetMs: 20000,
    });
    return { part: describePart(report.parts[0]) };
  }
  const report = await inspectParts(atom, value, {
    minFeature,
    budgetMs: 3000,
  });
  const result = {};
  const warnings = problemParts(report);
  if (warnings.length) {
    result.geometry_warnings = warnings.slice(0, 10);
    if (warnings.length > 10) {
      result.geometry_warnings_more = warnings.length - 10;
    }
  }
  if (report.checked < report.part_count) {
    result.geometry_check_note = `Checked ${report.checked} of ${report.part_count} parts for broken geometry; call check_geometry for the rest.`;
  }
  return result;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`timed out after ${ms}ms`)),
        ms,
      );
    }),
  ]);
}

function requireValue(atom) {
  if (
    atom.status !== Status.READY ||
    atom.value === null ||
    atom.value === undefined
  ) {
    const alert = alertText(atom);
    throw new ToolError(
      ERROR_CODES.CONFLICT,
      isDeferred(atom)
        ? `${atomPath(atom)} is deferred: nothing uses its result, so it isn't computed. get_atom computes it.`
        : `${atomPath(atom)} has no result yet (status: ${atom.status}${alert ? `, error: ${alert}` : ""}). Call wait_for_settle first.`,
    );
  }
  return atom.value;
}

/** Whether any atom in the project is computing, or a CAD call is running. */
function projectBusy() {
  if ((GlobalVariables.cad?._pendingCalls?.length ?? 0) > 0) return true;
  let busy = false;
  walk(topLevel(), (atom) => {
    busy ||= atom.status === Status.PROCESSING;
  });
  return busy;
}

/**
 * Compute a deferred atom (one nothing needed yet, see js/demand.js) before
 * a tool reads its result: switch it on with everything it uses and wait
 * until it has a result, fails, or can't go further (an input nothing is
 * connected to). It stays computed until the user next leaves a molecule.
 * Atoms that aren't deferred are left alone: wait_for_settle waits for them.
 */
async function computeIfDeferred(atom, ctx, timeoutMs = 120000) {
  if (!isDeferred(atom)) return;
  pin(atom);
  try {
    atom.enable();
    const started = Date.now();
    const QUIET_MS = 500;
    let lastEpoch = -1;
    let quietSince = null;
    let lastNotice = 0;
    while (
      atom.status === Status.WAITING ||
      atom.status === Status.PROCESSING
    ) {
      // It may be waiting on the molecule open in the editor
      passOnOpenMoleculeChange();
      const now = Date.now();
      if (now - started >= timeoutMs) break;
      // Waiting with nothing left computing: it can't go further
      const epoch = ObservableEntity.statusEpoch;
      if (atom.status === Status.PROCESSING || epoch !== lastEpoch) {
        lastEpoch = epoch;
        quietSince = null;
      } else if (projectBusy()) {
        quietSince = null;
      } else if (quietSince === null) {
        quietSince = now;
      } else if (now - quietSince >= QUIET_MS) {
        break;
      }
      if (now - lastNotice > 1000) {
        lastNotice = now;
        ctx?.progress?.({
          message: `Computing ${atomPath(atom)}, which was deferred`,
        });
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    unpin(atom);
  }
}

/** requireValue, computing the atom first if it was deferred. */
async function requireComputedValue(atom, ctx) {
  await computeIfDeferred(atom, ctx);
  return requireValue(atom);
}

/** requireGeometry, computing the atom first if it was deferred. */
async function requireComputedGeometry(atom, ctx) {
  await computeIfDeferred(atom, ctx);
  return requireGeometry(atom);
}

function requireGeometry(atom) {
  const value = requireValue(atom);
  if (!isGeometryValue(value)) {
    throw new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `${atomPath(atom)} outputs ${typeof value}, not geometry.`,
    );
  }
  return value;
}

/**
 * The display meshes the CAD worker makes for a geometry value, as the 3D
 * view draws it; empty when the value has no geometry.
 */
async function displayMeshOf(atom, value) {
  if (!hasShapes(value) && !referencesOf(value).length) return [];
  const context = atom.getContext();
  const meshTask = GlobalVariables.displayScheduler
    ? GlobalVariables.displayScheduler.run(
        "generateDisplayMesh",
        [value, context],
        meshKey(value, context),
      )
    : GlobalVariables.pool
        .proxy()
        .then((worker) => worker.generateDisplayMesh(value, context));
  const result = await withTimeout(meshTask, 240000);
  return result?.mesh || [];
}

function notifyEdit(detail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(AGENT_EDIT_EVENT, { detail }));
}

function refreshPanel(atom) {
  if (typeof atom?.setInputChanged === "function") {
    atom.setInputChanged(`agent-${Date.now()}`);
  }
}

// ---------------------------------------------------------------------------
// Arranging the atoms agents add
// ---------------------------------------------------------------------------

/**
 * Atoms an agent added without a position. The layout may keep moving them
 * as later edits rewire them, until the user drags one (atom.movedByHand).
 * Atoms the user placed, or an agent placed at a given x and y, stay put.
 */
const agentPlaced = new WeakSet();

/** Molecules the edit in progress changed, to arrange when it's done. */
let editedMolecules = null;

function noteEdited(molecule) {
  if (molecule) editedMolecules?.add(molecule);
}

/** Note an atom an agent just added; with no x or y the layout places it. */
function noteAdded(atom, mol, x, y) {
  if (x === undefined && y === undefined) agentPlaced.add(atom);
  noteEdited(mol);
}

/**
 * Lay out the agent-placed atoms in each molecule an edit changed: the whole
 * molecule when the agent placed all of it, otherwise just its atoms, around
 * the user's (which move right only to make room). The moves join the edit's
 * undo step. A failure here never fails the edit: the atoms stay where they
 * were put.
 */
function arrangeEdited(molecules) {
  // Skip molecules the edit deleted
  const inProject = (mol) =>
    mol.topLevel ||
    (!!mol.parent?.nodesOnTheScreen?.includes(mol) && inProject(mol.parent));
  for (const mol of molecules) {
    try {
      if (!inProject(mol)) continue;
      arrangeAtoms(mol, {
        free: (atom) => agentPlaced.has(atom) && !atom.movedByHand,
      });
    } catch (err) {
      console.error("[agent] arranging atoms failed", err);
    }
  }
}

// ---------------------------------------------------------------------------
// Undo grouping
// ---------------------------------------------------------------------------

/**
 * Run `fn` so every undo command it records becomes one CompositeCommand,
 * marked with the chat that made it. If `fn` throws, the recorded commands
 * are undone so a failed edit leaves the project as it was. Nested calls
 * (apply_edits) join the outer group.
 * @param {string} description
 * @param {() => Promise<any>} fn
 * @param {{ id: string, label?: string } | null} [chat]
 */
async function withUndoGroup(description, fn, chat = null) {
  if (GlobalVariables.undoCaptureStack) return fn();
  const captured = [];
  GlobalVariables.undoCaptureStack = captured;
  let result;
  try {
    result = await fn();
  } catch (err) {
    GlobalVariables.undoCaptureStack = null;
    for (let i = captured.length - 1; i >= 0; i--) {
      try {
        await captured[i].undo();
      } catch (rollbackErr) {
        console.error("[agent] rollback failed", rollbackErr);
      }
    }
    throw err;
  } finally {
    GlobalVariables.undoCaptureStack = null;
  }
  if (captured.length) {
    GlobalVariables.pushUndoCommand(
      new CompositeCommand(captured, `AI: ${description}`, {
        agent: true,
        chat: chat?.id ? { id: chat.id, label: chat.label || null } : null,
      }),
    );
  }
  return result;
}

// ---------------------------------------------------------------------------
// Navigation (mirrors double-click into a molecule and the "up" button)
// ---------------------------------------------------------------------------

function enterMolecule(molecule) {
  GlobalVariables.resetView?.();
  GlobalVariables.currentMolecule = molecule;
  molecule.enableAllChildren();
  molecule.selected = false;
  molecule.getOutputAtom?.()?.sendToRender?.();
}

/**
 * The molecule open in the editor keeps what changes inside it from the atoms
 * that use it until the editor leaves it (Molecule.propagateChange). Agents
 * read, export, and wait on the whole project wherever the editor is, so pass
 * that on before they do: otherwise they see those atoms' old results, ready.
 */
function passOnOpenMoleculeChange() {
  const open = GlobalVariables.currentMolecule;
  if (GlobalVariables.topLevelMolecule && open && inProject(open)) {
    open.passOnHeldChange?.();
  }
}

function navigateTo(molecule) {
  const chain = ancestors(molecule);
  let guard = 0;
  while (
    GlobalVariables.currentMolecule &&
    !chain.includes(GlobalVariables.currentMolecule) &&
    guard++ < 100
  ) {
    GlobalVariables.currentMolecule.goToParentMolecule();
  }
  if (!GlobalVariables.currentMolecule) {
    GlobalVariables.currentMolecule = chain[0];
  }
  const start = chain.indexOf(GlobalVariables.currentMolecule);
  for (let i = start + 1; i < chain.length; i++) enterMolecule(chain[i]);
}

function requestActiveAtom(atom) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(AGENT_SELECT_EVENT, { detail: { atom } }),
  );
}

// ---------------------------------------------------------------------------
// Save hook (the editor route registers it on the bridge client, since the
// editor owns saveProject and this module is loaded lazily)
// ---------------------------------------------------------------------------

function canSave() {
  return typeof agentBridge.saveHandler === "function";
}

function canOpenPullRequest() {
  return typeof agentBridge.pullRequestHandler === "function";
}

// ---------------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------------

function projectInfo() {
  const node = GlobalVariables.currentAWSnode;
  if (!node?.owner) return null;
  return {
    owner: node.owner,
    repo: node.repoName,
    name: node.name || node.repoName,
    // Only when the user switched the project to a branch of its own, which
    // is then what's open and where saves go
    ...(GlobalVariables.currentBranch
      ? { branch: GlobalVariables.currentBranch }
      : {}),
  };
}

function collectErrors() {
  const errors = [];
  let upstream = 0;
  let processing = 0;
  let deferred = 0;
  walk(topLevel(), (atom) => {
    if (atom.status === Status.ERROR) {
      errors.push({
        ...atomRef(atom),
        type: atom.atomType,
        message: alertText(atom) || "Unknown error",
      });
    } else if (atom.status === Status.UPSTREAM_ERROR) {
      upstream += 1;
    } else if (atom.status === Status.PROCESSING) {
      processing += 1;
    } else if (isDeferred(atom)) {
      deferred += 1;
    }
  });
  return {
    errors,
    blocked_by_upstream_error: upstream,
    processing,
    ...deferredReport(deferred),
  };
}

/** Says that deferred atoms weren't checked, so no errors isn't read as all fine. */
function deferredReport(count) {
  return count > 0
    ? { deferred: count, deferred_note: `${count} ${DEFERRED_NOTE}` }
    : {};
}

const handlers = {
  async get_project(_args, ctx) {
    const top = topLevel();
    const current = defaultMolecule(ctx);
    // Another chat may have moved the editor somewhere else
    const editor = GlobalVariables.currentMolecule || top;
    const [ready, total] = top.getCompletionTuple?.() ?? [0, 0];
    const selected = children(editor)
      .filter((a) => a.selected)
      .map(atomRef);
    const { errors, deferred, deferred_note } = collectErrors();
    const atoms = countAtomKinds(top);
    return {
      project: projectInfo(),
      description: GlobalVariables.currentAWSnode?.description || "",
      top_level: {
        id: String(top.uniqueID),
        name: top.name,
        status: statusOf(top),
      },
      units: top.unitsKey || null,
      loading: !!GlobalVariables.projectIsLoading,
      progress: { ready, total },
      open_molecule: atomRef(current),
      ...(editor !== current ? { editor_shows: atomRef(editor) } : {}),
      selected,
      error_count: errors.length,
      ...(deferred ? { deferred, deferred_note } : {}),
      atoms,
      ...(codeAtomAdvice(atoms) ? { advice: codeAtomAdvice(atoms) } : {}),
      can_save: canSave(),
      ...(GlobalVariables.readOnlyReason
        ? { read_only: GlobalVariables.readOnlyReason }
        : {}),
      page: typeof window !== "undefined" ? window.location.pathname : null,
    };
  },

  async list_atoms({ molecule, depth = 1 }, ctx) {
    const mol = resolveMolecule(molecule, ctx);
    return {
      molecule: atomRef(mol),
      atoms: children(mol).map((a) => describeAtomBrief(a, depth)),
    };
  },

  async get_atom({ atom: ref, part }, ctx) {
    const atom = resolveAtom(ref, { allowEmpty: false });
    // One nothing used yet is computed now, so its result can be described
    const wasDeferred = isDeferred(atom);
    await computeIfDeferred(atom, ctx, 30000);
    if (part !== undefined) requireGeometry(atom);
    const detail = {
      id: String(atom.uniqueID),
      name: atom.name,
      type: atom.atomType,
      path: atomPath(atom),
      status: statusOf(atom),
    };
    if (wasDeferred) {
      detail.computed_on_demand =
        atom.status === Status.WAITING || atom.status === Status.PROCESSING
          ? "Nothing used this atom, so it wasn't computed. It's computing now: call wait_for_settle, then get_atom again."
          : "Nothing uses this atom, so it wasn't computed until now. It's deferred again the next time the editor leaves a molecule.";
    }
    const alert = alertText(atom);
    if (alert) detail.error = alert;
    if (atom.description && atom.description !== "none") {
      detail.description = summarizeValue(atom.description);
    }
    detail.inputs = describeInputs(atom);
    detail.feeds = describeFeeds(atom);
    detail.params = collectParams(atom).map(describeParam);
    if (isMolecule(atom)) {
      detail.atom_count = children(atom).length;
      if (atom.atomType === "GitHubMolecule") {
        detail.read_only = true;
        if (atom.hasUnitMismatch()) {
          const factor = atom.getOutputScaleFactor();
          detail.units = {
            number_inputs: atom.unitsKey,
            project: atom.getHostUnits(),
            geometry_input_scale: factor ? 1 / factor : 1,
            output_scale: factor ?? 1,
          };
        }
      }
    }
    if (atom.atomType === "Code") {
      detail.code = atom.code;
      detail.language =
        (atom.interpreterVersion ?? 0) >= 1 ? "typescript" : "javascript";
      const entries = atom.consoleEntries || [];
      const lastRun = [...entries].reverse().find((e) => e.level === "divider");
      if (lastRun) detail.last_run = lastRun.message;
      const logs = entries
        .filter((e) => e.level !== "divider")
        .slice(-20)
        .map((e) => ({
          level: e.level || "log",
          message: summarizeValue(e.message ?? ""),
        }));
      if (logs.length) detail.console = logs;
    }
    if (atom.status === Status.READY) {
      const references = isGeometryValue(atom.value)
        ? referencesOf(atom.value).map(summarizeReference)
        : [];
      if (references.length && !hasShapes(atom.value)) {
        detail.output = { part_count: 0, references };
      } else if (isGeometryValue(atom.value)) {
        detail.output = await summarizeGeometry(atom);
        if (references.length) detail.output.references = references;
        if (atom.atomType === "Code" && detail.output.part_count > 1) {
          detail.warning = `This Code atom builds ${detail.output.part_count} separate parts. Give each physical part a molecule of its own, built from built-in atoms where they can do the job, and keep code to the one part it can't.`;
        }
        try {
          Object.assign(detail, await geometryWarnings(atom, atom.value, part));
        } catch (err) {
          // A bad part index should fail; the routine check shouldn't.
          if (part !== undefined) throw err;
          detail.geometry_check_note = `Couldn't check the geometry: ${err?.message || err}`;
        }
      } else {
        detail.output = { value: summarizeValue(atom.value) };
      }
    }
    return detail;
  },

  async list_atom_types() {
    return buildAtomCatalog();
  },

  async list_library_molecules({ query }) {
    const q = query ? String(query).toLowerCase() : null;
    const molecules = (moleculeLibrary.molecules || [])
      .filter(
        (m) =>
          !q ||
          [m.repo, m.description, m.use_for]
            .filter(Boolean)
            .some((t) => t.toLowerCase().includes(q)),
      )
      .map((m) => ({
        repo: m.repo,
        ...(m.use_for ? { use_for: m.use_for } : {}),
        description: summarizeValue(m.description || ""),
        inputs: m.inputs,
        usage_tier: m.usage_tier,
      }));
    return {
      molecules,
      note: "Import with add_github_molecule. Inputs are as last saved by the molecule's author; get_atom shows the live inputs after import.",
    };
  },

  async search_molecules({ query, limit = 10 }) {
    // The search service matches one lowercase substring, so "Unroll" or
    // "unroll face" find nothing. Search each word's stem on its own and rank
    // projects by how many of the words they match.
    const terms = searchTerms(query);
    if (!terms.length) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        "Search for at least one word of three or more letters.",
      );
    }
    let batches;
    try {
      batches = await Promise.all(terms.map((t) => fetchers.search(t)));
    } catch (err) {
      throw new ToolError(
        ERROR_CODES.INTERNAL_ERROR,
        `The molecule search is unavailable: ${err.message}`,
      );
    }
    const byRepo = new Map();
    for (const r of batches.flat()) {
      if (!r || !r.owner || !r.repoName || r.privateRepo) continue;
      byRepo.set(`${r.owner}/${r.repoName}`, r);
    }
    let copies = 0;
    const scored = [];
    for (const r of byRepo.values()) {
      if (isCopy(r)) {
        copies += 1;
        continue;
      }
      const text = (
        r.searchField ||
        [r.repoName, r.owner, r.description, ...(r.topics || [])].join(" ")
      ).toLowerCase();
      scored.push({ r, matches: terms.filter((t) => text.includes(t)).length });
    }
    const molecules = scored
      .sort(
        (a, b) =>
          b.matches - a.matches ||
          Number(b.r.ranking || 0) - Number(a.r.ranking || 0),
      )
      .slice(0, limit)
      .map(({ r }) => {
        const repo = `${r.owner}/${r.repoName}`;
        return {
          repo,
          description: summarizeValue(
            String(r.description || "").slice(0, 240),
          ),
          usage_tier: Number(r.ranking || 0),
          ...(r.topics?.length ? { topics: r.topics } : {}),
          ...(libraryEntry(repo) ? { in_library: true } : {}),
        };
      });
    return {
      query,
      searched_for: terms,
      molecules,
      ...(copies ? { copies_hidden: copies } : {}),
    };
  },

  async get_errors() {
    return collectErrors();
  },

  async check_geometry({ atom: ref, part, min_feature }, ctx) {
    const atom = ref ? resolveAtom(ref) : defaultMolecule(ctx);
    const value = await requireComputedGeometry(atom, ctx);
    const minFeature = minFeatureFor(min_feature);
    if (part !== undefined) partOf(atom, value, part);
    const report = await inspectParts(atom, value, {
      part,
      minFeature,
      budgetMs: 120000,
    });
    const result = {
      atom: atomRef(atom),
      units: topLevel().unitsKey || null,
      min_feature: minFeature,
    };
    if (part !== undefined) {
      result.part = describePart(report.parts[0]);
      return result;
    }
    const problems = problemParts(report);
    result.part_count = report.part_count;
    result.checked = report.checked;
    if (report.checked < report.part_count) {
      result.note = `Ran out of time after ${report.checked} of ${report.part_count} parts. Check a sub-molecule or Assembly on its own for the rest.`;
    }
    result.parts_ok = report.checked - problems.length;
    result.parts_with_problems = problems;
    return result;
  },

  async check_interference({ atom: ref, min_feature }, ctx) {
    const atom = ref ? resolveAtom(ref) : defaultMolecule(ctx);
    // An Assembly's inputs are compared, so it computes them if deferred
    await computeIfDeferred(atom, ctx);
    const minFeature = minFeatureFor(min_feature);
    const isAssembly = atom.atomType === "Assembly";
    let groups;
    let makeDisjoint = false;
    if (isAssembly) {
      makeDisjoint = !!findInput(atom, "makeDisjoint").getValue();
      groups = (atom.inputs || [])
        .filter((io) => io.valueType === "geometry" && io.connectors.length)
        .map((io) => {
          const source = io.connectors[0].attachmentPoint1?.parentMolecule;
          return {
            label: source ? `${io.name} (${atomPath(source)})` : io.name,
            value: io.getValue(),
          };
        })
        .filter((g) => isGeometryValue(g.value));
      if (groups.length < 2) {
        throw new ToolError(
          ERROR_CODES.CONFLICT,
          `${atomPath(atom)} has fewer than two computed geometry inputs to compare.`,
        );
      }
    } else {
      groups = [{ label: atomPath(atom), value: requireGeometry(atom) }];
    }

    const report = await meshWorkerCall(
      "checkInterference",
      [
        groups,
        atom.getContext(),
        { minVolume: minFeature ** 3 * 1e-3, budgetMs: 120000 },
      ],
      180000,
    );

    const overlaps = report.overlaps.map((o) => {
      if (o.error) return o;
      const sliver = o.thickness < minFeature;
      const entry = { kind: sliver ? "sliver" : "overlap", ...o };
      if (isAssembly) {
        entry.result = makeDisjoint
          ? "The Assembly cuts this overlap out of part a."
          : "Kept as is: makeDisjoint is off, so nothing is cut.";
      }
      if (sliver) {
        entry.note = `Thinner than ${minFeature}: almost certainly two surfaces meant to touch. ${isAssembly && makeDisjoint ? "The cut leaves a hairline groove in part a, which can render see-through and can't be machined. " : ""}Derive both surfaces from the same equation so they meet exactly.`;
      }
      return entry;
    });
    const rank = (o) => (o.error ? 0 : o.kind === "sliver" ? 1 : 2);
    overlaps.sort(
      (x, y) => rank(x) - rank(y) || (y.volume || 0) - (x.volume || 0),
    );

    const MAX_OVERLAPS = 50;
    return {
      atom: atomRef(atom),
      compared: isAssembly
        ? "the Assembly's inputs with each other, before it cuts them"
        : "the parts of this atom's output with each other",
      ...(isAssembly
        ? {
            cut_order: makeDisjoint
              ? "Each ShapeN input is cut by every input after it, so part a (the earlier input) is the one cut."
              : "makeDisjoint is off: overlaps are kept, nothing is cut.",
          }
        : {}),
      units: topLevel().unitsKey || null,
      min_feature: minFeature,
      parts: report.parts,
      ...(report.skipped_non_solid
        ? { skipped_non_solid: report.skipped_non_solid }
        : {}),
      pairs_intersected: report.pairs_intersected,
      ...(report.incomplete
        ? {
            note: "Ran out of time before comparing every pair. Check a smaller Assembly for the rest.",
          }
        : {}),
      slivers: overlaps.filter((o) => o.kind === "sliver").length,
      overlap_count: overlaps.length,
      overlaps: overlaps.slice(0, MAX_OVERLAPS),
    };
  },

  async wait_for_settle({ timeout_ms = 120000 }, ctx) {
    const started = Date.now();
    // A tab can connect before its project has loaded; wait for one.
    let lastNotice = 0;
    while (!GlobalVariables.topLevelMolecule) {
      if (Date.now() - started >= timeout_ms) topLevel(); // throws NO_PROJECT
      if (Date.now() - lastNotice > 1000) {
        lastNotice = Date.now();
        ctx.progress?.({ message: "Waiting for a project to load" });
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const top = topLevel();
    const QUIET_MS = 1000;
    let lastEpoch = -1;
    let quietSince = null;
    let lastProgressAt = 0;

    const busyCount = () => {
      let processing = 0;
      walk(top, (atom) => {
        if (atom.status === Status.PROCESSING) processing += 1;
      });
      const inFlight = GlobalVariables.cad?._pendingCalls?.length ?? 0;
      return { processing, inFlight };
    };

    for (;;) {
      // A result that arrives at the molecule open in the editor stops there:
      // pass it on, so the atoms using that molecule are waited for too
      passOnOpenMoleculeChange();
      const now = Date.now();
      const epoch = ObservableEntity.statusEpoch;
      const { processing, inFlight } = busyCount();
      const busy =
        processing > 0 || inFlight > 0 || GlobalVariables.projectIsLoading;
      if (busy || epoch !== lastEpoch) {
        quietSince = null;
        lastEpoch = epoch;
      } else if (quietSince === null) {
        quietSince = now;
      }

      if (now - lastProgressAt > 1000) {
        lastProgressAt = now;
        const [ready, total] = top.getCompletionTuple?.() ?? [0, 0];
        ctx.progress?.({
          progress: ready,
          total,
          message: `${ready} of ${total} atoms ready${processing ? `, ${processing} computing` : ""}`,
        });
      }

      const settled = quietSince !== null && now - quietSince >= QUIET_MS;
      if (settled || now - started >= timeout_ms) {
        const [ready, total] = top.getCompletionTuple?.() ?? [0, 0];
        const waiting = [];
        const stillProcessing = [];
        walk(top, (atom) => {
          if (atom.status === Status.WAITING && waiting.length < 20)
            waiting.push(atomRef(atom));
          if (
            atom.status === Status.PROCESSING &&
            stillProcessing.length < 20
          ) {
            stillProcessing.push(atomRef(atom));
          }
        });
        const { errors, blocked_by_upstream_error, deferred, deferred_note } =
          collectErrors();
        return {
          settled,
          elapsed_ms: now - started,
          top_level_status: top.status,
          progress: { ready, total },
          errors,
          blocked_by_upstream_error,
          ...(deferred ? { deferred, deferred_note } : {}),
          ...(stillProcessing.length
            ? { still_processing: stillProcessing }
            : {}),
          ...(waiting.length ? { waiting_on_inputs: waiting } : {}),
        };
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  },

  async get_state_report() {
    const report = GlobalVariables.getSystemStateReport();
    try {
      return JSON.parse(report);
    } catch {
      return { report };
    }
  },

  async get_worker_logs({ limit = 50 }) {
    const logs = GlobalVariables.cad?._workerLogs || [];
    return { logs: logs.slice(-limit) };
  },

  async get_bom({ atom: ref }, ctx) {
    const atom = ref ? resolveAtom(ref) : topLevel();
    const value = await requireComputedGeometry(atom, ctx);
    const entries = extractBomList(value) || [];
    const result = { atom: atomRef(atom) };
    const isMolecule = typeof atom.partsList === "function";
    let list;
    try {
      const measuring = isMolecule
        ? atom.measureParts()
        : entries.some((entry) => entry?.madeBy)
          ? GlobalVariables.cad
              .measureParts(value, atom.getContext())
              .then((measures) => compileParts(entries, measures))
          : Promise.resolve(compileParts(entries));
      list = await withTimeout(measuring, 60000);
    } catch (err) {
      result.sizes_error = `The parts couldn't be measured: ${err.message}`;
      list = isMolecule ? atom.partsList() : compileParts(entries);
    }
    const made = list.some((item) => item.madeBy);
    const notShown = (item) => (item.extra ? { not_shown_in_model: true } : {});
    const toMake = (madeBy) =>
      list
        .filter((item) => item.madeBy === madeBy)
        .map((item) => ({
          part: item.BOMitemName,
          material: item.material || null,
          quantity: item.numberNeeded,
          ...notShown(item),
          ...(item.size
            ? { size: item.size.map((side) => Number(side.toFixed(3))) }
            : {}),
        }));
    const items = list
      .filter((item) => !item.madeBy)
      .map((item) => ({
        item: item.BOMitemName,
        quantity: Number(item.numberNeeded) || 0,
        cost_usd: Number(item.costUSD) || 0,
        source: item.source || null,
        ...notShown(item),
      }));
    const missing = isMolecule
      ? unusedParts(atom).missing.map((part) => ({
          ...atomRef(part),
          part: part.partName(),
        }))
      : [];
    const total =
      Math.round(items.reduce((sum, item) => sum + item.cost_usd, 0) * 100) /
      100;
    return {
      ...result,
      items,
      total_cost_usd: total,
      ...(made ? { cut: toMake("Cut"), print: toMake("Print") } : {}),
      ...(missing.length ? { tagged_but_not_in_design: missing } : {}),
    };
  },

  async get_readme({ molecule }) {
    const mol = molecule ? resolveMolecule(molecule) : topLevel();
    const sections = (await mol.requestReadme()) || [];
    const text = (Array.isArray(sections) ? sections : [sections])
      .map((section) =>
        typeof section === "string" ? section : section?.readMeText,
      )
      .filter((t) => typeof t === "string" && t.trim().length > 0)
      // Drop embedded SVG image links; they point at files the agent can't open.
      .map((t) => t.replace(/!\[readme\]\(\/readme[^)]*\)/g, "").trim())
      .join("\n\n");
    const result = { molecule: atomRef(mol), readme: text };
    if (!mol.parent && GlobalVariables.currentAWSnode?.description) {
      result.project_description = GlobalVariables.currentAWSnode.description;
    }
    return result;
  },

  async render_image(
    {
      atom: ref,
      part,
      view = "iso",
      size = 800,
      references: showReferences = true,
    },
    ctx,
  ) {
    const atom = ref ? resolveAtom(ref) : defaultMolecule(ctx);
    let value = await requireComputedGeometry(atom, ctx);
    if (part !== undefined) value = partOf(atom, value, part);
    // Images, PDF pages and 3D models in the output come with the meshes,
    // with their files, and are drawn with them
    const { meshes: mesh, references } = splitDisplayMesh(
      await displayMeshOf(atom, value),
    );
    const built = await createReferenceObjects(
      showReferences ? references : [],
    );
    if (!mesh.length && !built.objects.length) {
      built.release();
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `${atomPath(atom)} produced no visible mesh.`,
      );
    }
    let dataUrl;
    try {
      dataUrl = await generateMeshPNG(mesh, size, size, {
        view,
        fit: true,
        objects: built.objects,
      });
    } finally {
      built.release();
    }
    if (!dataUrl) {
      throw new ToolError(
        ERROR_CODES.INTERNAL_ERROR,
        "Rendering the PNG failed.",
      );
    }
    return {
      base64: extractBase64FromDataURL(dataUrl),
      mimeType: "image/png",
      atom: atomRef(atom),
      ...(part !== undefined ? { part } : {}),
      ...(built.objects.length
        ? { references_shown: built.objects.length }
        : {}),
      view,
      size,
    };
  },

  async get_reference({ atom: ref, index = 0, pages }, ctx) {
    const { atom, item, asset, references } = await requireReference(
      ref,
      index,
      ctx,
    );
    const result = {
      filename: item.name,
      base64: arrayBufferToBase64(await asset.blob.arrayBuffer()),
      mime_type: asset.mimeType,
      atom: atomRef(atom),
      reference_count: references.length,
      reference: summarizeReference(item, index),
      ...(item.source
        ? {
            source: `https://github.com/${item.source.owner}/${item.source.repo}/blob/${item.source.ref || "HEAD"}/${item.source.path}`,
          }
        : {}),
    };
    if (item.kind === "model") {
      result.model = {
        file_units: item.modelUnits,
        meshes: item.stats?.meshes,
        triangles: item.stats?.triangles,
      };
    }
    if (item.kind === "pdf") {
      Object.assign(result, await readPdfText(item.asset, pages));
      result.preview = await previewOf(
        await renderPdfReference(item.asset, pdfPageOf(item), PREVIEW_PIXELS),
        "image/png",
      );
    }
    if (item.kind === "image") {
      // PNGs can be transparent, which JPEG would turn black
      result.preview = await previewOf(
        asset.blob,
        item.mimeType === "image/png" ? "image/png" : "image/jpeg",
      );
    }
    return result;
  },

  async trace_reference(
    {
      atom: ref,
      index = 0,
      point,
      color,
      tolerance,
      close_gaps,
      spacing,
      smoothing,
    },
    ctx,
  ) {
    const { atom, item } = await requireFlatPicture(ref, index, ctx);
    let traced;
    try {
      traced = await traceReference(item, {
        point,
        color,
        tolerance,
        closeGaps: close_gaps,
        spacing,
        smoothing,
      });
    } catch (err) {
      if (err instanceof RangeError) {
        throw new ToolError(ERROR_CODES.INVALID_PARAMS, err.message);
      }
      throw err;
    }
    const { preview, ...result } = traced;
    return {
      base64: extractBase64FromDataURL(preview),
      mimeType: "image/png",
      atom: atomRef(atom),
      reference: summarizeReference(item, index),
      units: topLevel().unitsKey || null,
      ...result,
    };
  },

  async view_reference(
    { atom: ref, index = 0, region, grid, size = 1024, pixels = false },
    ctx,
  ) {
    const { atom, item } = await requireFlatPicture(ref, index, ctx);
    if (pixels) {
      const photo = requirePhoto(item);
      const view = {
        min: region?.min || [0, 0],
        max: region?.max || [...photo.pixels],
      };
      if (!(view.max[0] > view.min[0] && view.max[1] > view.min[1])) {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          "region needs max greater than min in both u and v.",
        );
      }
      const { dataUrl, ...rest } = await viewReferencePixels(photo, {
        region: view,
        spacing: grid,
        size,
      });
      return {
        base64: extractBase64FromDataURL(dataUrl),
        mimeType: "image/png",
        atom: atomRef(atom),
        reference: summarizeReference(item, index),
        units: "pixels",
        region: view,
        ...rest,
      };
    }
    const bounds = summarizeReference(item, index).bounding_box;
    const view = {
      min: region?.min || bounds.min.slice(0, 2),
      max: region?.max || bounds.max.slice(0, 2),
    };
    if (!(view.max[0] > view.min[0] && view.max[1] > view.min[1])) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        "region needs max greater than min in both X and Y.",
      );
    }
    let drawn;
    try {
      drawn = await viewReference(item, { region: view, spacing: grid, size });
    } catch (err) {
      if (err instanceof RangeError) {
        throw new ToolError(ERROR_CODES.INVALID_PARAMS, err.message);
      }
      throw err;
    }
    const { dataUrl, ...rest } = drawn;
    return {
      base64: extractBase64FromDataURL(dataUrl),
      mimeType: "image/png",
      atom: atomRef(atom),
      reference: summarizeReference(item, index),
      units: topLevel().unitsKey || null,
      region: view,
      ...rest,
    };
  },

  async locate_photo(
    { atom: ref, index = 0, points, focal_px, distance, geometry, size = 1024 },
    ctx,
  ) {
    const { atom, item } = await requireReference(ref, index, ctx);
    const photo = requirePhoto(item);
    const [width, height] = photo.pixels;
    const away = photoDistance(distance);
    let camera;
    try {
      camera = solveCamera(points, { width, height, focal: focal_px });
    } catch (err) {
      if (err instanceof RangeError) {
        throw new ToolError(ERROR_CODES.INVALID_PARAMS, err.message);
      }
      throw err;
    }
    // Draw a model through the camera to check it against the photo
    let segments = [];
    if (geometry) {
      const shapes = withoutReferences(
        await requireComputedGeometry(resolveAtom(geometry), ctx),
      );
      segments = meshEdgeSegments(
        await displayMeshOf(resolveAtom(geometry), shapes),
      );
    }
    const { dataUrl } = await drawThroughCamera(photo, camera, {
      segments,
      points,
      size,
    });
    const placement = photoPlacement(camera, away);
    const unitsKey = topLevel().unitsKey;
    const r = (v, step = 0.1) =>
      Number((Math.round(v / step) * step).toFixed(2)) || 0;
    const [right, down, forward] = camera.rotation;
    return {
      base64: extractBase64FromDataURL(dataUrl),
      mimeType: "image/jpeg",
      atom: atomRef(atom),
      reference: summarizeReference(item, index),
      units: unitsKey || null,
      camera: {
        position: camera.position.map((v) => r(v, 1)),
        looking: forward.map((v) => r(v, 0.001)),
        up: down.map((v) => r(-v, 0.001)),
        right: right.map((v) => r(v, 0.001)),
        focal_px: r(camera.focal, 1),
        field_of_view_degrees: r(
          2 *
            Math.atan(Math.max(width, height) / 2 / camera.focal) *
            (180 / Math.PI),
        ),
      },
      misses_px: camera.misses.map((m) => r(m)),
      rms_px: r(camera.rms),
      to_place: {
        distance: away,
        import: {
          [`Width (${unitAbbreviation(unitsKey) || "units"})`]: r(
            placement.width,
          ),
        },
        rotate: {
          "x-axis degrees": r(placement.rotate.x, 0.01),
          "y-axis degrees": r(placement.rotate.y, 0.01),
          "z-axis degrees": r(placement.rotate.z, 0.01),
        },
        move: {
          xDist: r(placement.move[0]),
          yDist: r(placement.move[1]),
          zDist: r(placement.move[2]),
        },
        how: `Set the photo's Import atom Width to this, wire the Import atom (as imported, flat at the origin) into a Rotate atom with these angles, then a Move atom with these distances. The photo then stands ${away} ${unitsKey === "Inches" ? "in" : "mm"} in front of the camera, filling its view; photo_point measures through it with the same distance.`,
      },
    };
  },

  async photo_point({ atom: ref, index = 0, pixels, axis, at, distance }, ctx) {
    const { atom, item } = await requireReference(ref, index, ctx);
    const photo = requirePhoto(item);
    const away = photoDistance(distance);
    const camera = placedPhotoCamera(photo, away);
    // As imported, a photo lies flat at the origin and records no camera:
    // its geometry id has no Move or Rotate (lazy "xf|" transform) yet
    if (!isTransformedId(photo.id)) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `${item.name} lies where Import put it, so it records no camera. Place it where it was taken with locate_photo first, and measure through the atom that places it.`,
      );
    }
    const r = (v) => Number(v.toFixed(1)) || 0;
    return {
      atom: atomRef(atom),
      units: topLevel().unitsKey || null,
      camera_position: camera.position.map(r),
      plane: `${axis} = ${at}`,
      points: pixels.map((pixel) => {
        const hit = pixelOnPlane(camera, pixel, axis, at);
        return { pixel, at: hit ? hit.map(r) : null };
      }),
    };
  },

  async measure_scan({ atom: ref, index = 0 }, ctx) {
    const { atom, item } = await requireReference(ref, index, ctx);
    if (item.kind !== "model") {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${item.name} is ${item.kind === "pdf" ? "a PDF" : "an image"}; this measures 3D models. view_reference reads positions off pictures.`,
      );
    }
    const unitsKey = topLevel().unitsKey;
    const mmPerUnit = millimetersPerUnit(unitsKey) || 1;
    let measured;
    try {
      measured = measureScan(await referenceTriangles(item), { mmPerUnit });
    } catch (err) {
      if (err instanceof RangeError) {
        throw new ToolError(ERROR_CODES.INVALID_PARAMS, err.message);
      }
      throw err;
    }
    // Lengths to about a millimeter, angles to a hundredth of a degree
    const step = mmPerUnit >= 10 ? 0.01 : 1;
    const len = (v) => Number((Math.round(v / step) * step).toFixed(2));
    const deg = (v) => Number(v.toFixed(2)) || 0;
    const plane = ({ at, area_m2, extents }) => ({
      at: len(at),
      area_m2: Number(area_m2.toFixed(2)),
      ...Object.fromEntries(
        Object.entries(extents).map(([axis, [lo, hi]]) => [
          axis,
          [len(lo), len(hi)],
        ]),
      ),
    });
    const { floor, walls, rotate, move, planes } = measured;
    const aligned =
      floor.tilt_degrees < 0.2 &&
      (!walls || Math.abs(walls.angle_degrees) < 0.2) &&
      Math.abs(move.z) * mmPerUnit < 2;
    return {
      atom: atomRef(atom),
      reference: summarizeReference(item, index),
      units: unitsKey || null,
      as_placed: {
        floor_tilt_degrees: deg(floor.tilt_degrees),
        floor_z: len(floor.z),
        wall_angle_degrees: walls ? deg(walls.angle_degrees) : null,
      },
      already_aligned: aligned,
      to_align: aligned
        ? null
        : {
            rotate: {
              "x-axis degrees": deg(rotate.x),
              "y-axis degrees": deg(rotate.y),
              "z-axis degrees": deg(rotate.z),
            },
            move: { xDist: 0, yDist: 0, zDist: len(move.z) },
            how: `Wire ${atomPath(atom)} into a Rotate atom with these angles, then a Move atom with these distances, and model against the Move's output. The floor then lies at Z = 0 with the main walls along X and Y. Move it in X and Y as well to put the origin at a corner you choose.`,
          },
      after_aligning: {
        floor_flatness: len(floor.flatness),
        ceiling_height: measured.ceiling_height
          ? len(measured.ceiling_height)
          : null,
        planes: Object.fromEntries(
          Object.entries(planes).map(([key, list]) => [key, list.map(plane)]),
        ),
      },
    };
  },

  async section_view(
    {
      atom: ref,
      axis,
      at,
      region,
      grid,
      size = 1024,
      geometry: showGeometry = true,
      references: showReferences = true,
    },
    ctx,
  ) {
    const atom = ref ? resolveAtom(ref) : defaultMolecule(ctx);
    const value = await requireComputedGeometry(atom, ctx);
    const layers = [];
    const counts = {};

    // Scans first, so the model's cut shows on top of them
    if (showReferences) {
      const models = referencesOf(value).filter((r) => r.kind === "model");
      let segments = 0;
      for (const item of models) {
        await loadReferenceFiles(atom, item);
        const cut = cutTriangles(await referenceTriangles(item), axis, at);
        segments += cut.length / 4;
        layers.push({
          segments: cut,
          color: SECTION_COLORS.reference,
          width: 1,
        });
      }
      if (models.length) counts.reference_segments = segments;
    }
    if (showGeometry) {
      const shapes = withoutReferences(value);
      if (hasShapes(shapes)) {
        let segments = 0;
        for (const tris of meshTriangles(await displayMeshOf(atom, shapes))) {
          const cut = cutTriangles(tris, axis, at);
          segments += cut.length / 4;
          layers.push({
            segments: cut,
            color: SECTION_COLORS.geometry,
            width: 2,
          });
        }
        counts.geometry_segments = segments;
      }
    }

    const found = segmentsBounds(layers.map((l) => l.segments));
    if (!found) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `Nothing in ${atomPath(atom)} crosses ${axis} = ${at}. get_atom gives its bounding box.`,
      );
    }
    let view = region;
    if (!view) {
      // Everything the plane cuts, with a little room around it
      const pad =
        0.03 *
        Math.max(found.max[0] - found.min[0], found.max[1] - found.min[1]);
      view = {
        min: [found.min[0] - pad, found.min[1] - pad],
        max: [found.max[0] + pad, found.max[1] + pad],
      };
    } else if (!(view.max[0] > view.min[0] && view.max[1] > view.min[1])) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        "region needs max greater than min on both picture axes.",
      );
    }
    const axisNames = SECTION_AXES[axis].map((k) => "xyz"[k]);
    const { dataUrl, ...drawn } = drawSection(layers, {
      region: view,
      axisNames,
      spacing: grid,
      size,
    });
    return {
      base64: extractBase64FromDataURL(dataUrl),
      mimeType: "image/png",
      atom: atomRef(atom),
      units: topLevel().unitsKey || null,
      cut: `${axis} = ${at}`,
      picture_axes: { right: axisNames[0], up: axisNames[1] },
      region: view,
      colors: {
        geometry: `${SECTION_COLORS.geometry} (red)`,
        references: `${SECTION_COLORS.reference} (dark gray)`,
      },
      ...counts,
      ...drawn,
    };
  },

  async export_geometry({ atom: ref, format, page_size: pageSize }, ctx) {
    const atom = ref ? resolveAtom(ref) : defaultMolecule(ctx);
    const value = await requireComputedGeometry(atom, ctx);
    if (!hasShapes(value)) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `${atomPath(atom)} has no geometry to export, only reference files; get_reference returns those.`,
      );
    }
    const units = topLevel().unitsKey;
    const tolerance = units === "Inches" ? 0.002 : 0.05;
    const blob =
      format === "GLB"
        ? await exportGeometryAsGLB(value, units, atom.getContext(), tolerance)
        : format === "PDF"
          ? await exportGeometryAsPDF(value, units, atom.getContext(), {
              name: atom.name || "export",
              pageSize,
            })
          : await GlobalVariables.cad.downExport(
              value,
              format,
              96,
              units,
              atom.getContext(),
              tolerance,
              undefined,
              undefined,
              atom.name || "export",
            );
    const buffer = await blob.arrayBuffer();
    return {
      filename: `${atom.name || "export"}.${format.toLowerCase()}`,
      base64: arrayBufferToBase64(buffer),
      format,
      units: units || null,
      atom: atomRef(atom),
    };
  },

  async get_gcode({ atom: ref, sheet }, ctx) {
    const atom = resolveAtom(ref, { allowEmpty: false });
    if (atom.atomType !== "Gcode") {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${atomPath(atom)} is not a Gcode atom.`,
      );
    }
    // One the project doesn't offer for download (in a GitHub molecule) is
    // deferred until something asks for it
    await computeIfDeferred(atom, ctx);
    if (!atom.gcodeGenerated || !atom.gcodeString) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `${atomPath(atom)} has not generated G-code yet (status: ${statusOf(atom)}).`,
      );
    }
    // One file per Cut Layout sheet; atoms without gcodeFiles have one file.
    const files = atom.gcodeFiles?.length
      ? atom.gcodeFiles
      : [{ sheet: 1, sheetCount: 1, gcode: atom.gcodeString }];
    const wanted = sheet ?? files[0].sheet;
    const file = files.find((f) => f.sheet === wanted);
    if (!file) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${atomPath(atom)} has G-code for sheet${files.length > 1 ? "s" : ""} ${files
          .map((f) => f.sheet)
          .join(", ")}, not sheet ${wanted}.`,
      );
    }
    const lines = file.gcode.split("\n");
    const partName = atom.findIOValue?.("Part Name") || atom.name || "output";
    return {
      filename: atom.gcodeFileName
        ? atom.gcodeFileName(file, partName)
        : `${partName}.gcode`,
      text: file.gcode,
      lines: lines.length,
      sheet: file.sheet,
      sheets: files.map((f) => f.sheet),
      preview: lines.slice(0, 15).join("\n"),
      atom: atomRef(atom),
    };
  },

  async get_undo_history(_args, ctx) {
    const stack = GlobalVariables.undoCommandStack || [];
    return {
      steps: [...stack].reverse().map((cmd) => {
        const step = {
          description: cmd.description || cmd.constructor?.name || "change",
          by_agent: !!cmd.isAgentCommand,
        };
        if (cmd.isAgentCommand && cmd.agentChat?.id) {
          step.by_this_chat = cmd.agentChat.id === ctx?.chat?.id;
          if (!step.by_this_chat)
            step.chat = cmd.agentChat.label || "another chat";
        }
        return step;
      }),
    };
  },

  async select_atom({ atom: ref }, ctx) {
    const atom = resolveAtom(ref, { allowEmpty: false });
    if (!atom.parent) {
      navigateFor(ctx, atom);
      requestActiveAtom(atom);
      return { selected: atomRef(atom), open_molecule: atomRef(atom) };
    }
    navigateFor(ctx, atom.parent);
    children(atom.parent).forEach((a) => {
      a.selected = false;
    });
    atom.parent.selected = false;
    atom.selected = true;
    if (atom.status === Status.READY) atom.sendToRender();
    requestActiveAtom(atom);
    return { selected: atomRef(atom), open_molecule: atomRef(atom.parent) };
  },

  async open_molecule({ molecule }, ctx) {
    // "" means the top level here, not "the molecule already open".
    const text = String(molecule).trim();
    const top = topLevel();
    const isNew =
      text.toLowerCase() === "fabrication" &&
      !children(top).some((a) => a.name.toLowerCase() === "fabrication");
    if (isNew) {
      // Made the first time it's opened, as the editor's Fabricate tab does
      defaultMolecule(ctx); // first notice a molecule the user opened
      await openFabrication();
    }
    const mol =
      text === "" || text === "/" ? top : resolveMolecule(molecule, ctx);
    navigateFor(ctx, mol);
    // Selected, the Fabrication canvas could be taken by the Delete key
    if (!mol.isFabrication) mol.selected = true;
    requestActiveAtom(mol);
    return { open_molecule: atomRef(mol) };
  },

  // ------------------------------------------------------------- edits

  async set_param({ atom: ref, param, value }, ctx) {
    const atom = resolveAtom(ref, { allowEmpty: false });
    assertEditable(atom);
    // A deferred atom's fields are as it was last computed: an Extract Tag
    // lists the tags its input had then. Compute it first if what it uses has
    // changed since, or it never computed, as get_atom does.
    if (isDeferred(atom) && (atom.readyEpoch === undefined || isStale(atom))) {
      await computeIfDeferred(atom, ctx, 30000);
    }
    const params = collectParams(atom);
    const matches = params.filter((p) => p.label === param);
    const target = matches[0] || params.find((p) => p.key === param);
    if (!target) {
      throw new ToolError(
        ERROR_CODES.NOT_FOUND,
        `${atomPath(atom)} has no editable parameter "${param}". Parameters: ${params.map((p) => p.label).join(", ") || "none"}.${inputsPendingNote(atom)}`,
      );
    }
    if (target.config.disabled) {
      const connected = (atom.inputs || []).some(
        (ap) => ap.name === target.label && ap.connectors?.length,
      );
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        connected
          ? `"${param}" on ${atomPath(atom)} is driven by a connection. Disconnect it first.`
          : `"${param}" on ${atomPath(atom)} is locked in the editor and can't be changed.`,
      );
    }
    const coerced = coerceParamValue(target, value);
    if (
      typeof coerced === "string" &&
      coerced.length > MAX_SAVED_VALUE_LENGTH
    ) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `"${param}" is ${coerced.length} characters; values over ${MAX_SAVED_VALUE_LENGTH} can't be saved in the project file. Compute large data inside a Code atom or import it as a file instead.`,
      );
    }
    const nameBefore = atom.name;
    // Some handlers (an Input's Default Values, Min Value, ...) refresh the
    // panel through atom.setInputChanged, which only exists once the
    // properties panel has shown the atom.
    const noPanel = () => {};
    if (typeof atom.setInputChanged !== "function") {
      atom.setInputChanged = noPanel;
    }
    try {
      // The panel passes the field's key too; Cut Orient and Cut Layout need
      // it to tell which part's field changed.
      await target.config.onChange(coerced, target.key);
    } finally {
      if (atom.setInputChanged === noPanel) delete atom.setInputChanged;
    }
    refreshPanel(atom);
    const after = collectParams(atom).find((p) => p.label === target.label);
    const summarize =
      target.config.type === "array" ? summarizeList : summarizeValue;
    const result = {
      atom: atomRef(atom),
      param: target.label,
      value: after ? summarize(after.config.value) : summarize(coerced),
    };
    if (atom.name !== nameBefore) {
      result.renamed = {
        from: nameBefore,
        to: atom.name,
        note: "Refer to this atom by its new path or ID.",
      };
    }
    return result;
  },

  async set_input_selection({ atom: ref, input, picks, add = false }, ctx) {
    const { molecule, inputAtom, ap, spec } = resolveSelectionInput(ref, input);
    const queries = picks.map((pick, i) => pickQuery(pick, spec, i));
    const value = await selectionGeometry(molecule, ap, ctx);

    const found = queries.length
      ? await meshWorkerCall(
          "findSelectable",
          [value, queries, inputAtom.getContext()],
          180000,
        )
      : [];
    found.forEach((f, i) => {
      if (f?.error) {
        throw new ToolError(ERROR_CODES.NOT_FOUND, `Pick ${i + 1}: ${f.error}`);
      }
    });

    // Picks are kept per leaf: every leaf counts, as the Input atom numbers them
    const before = copySelection(inputAtom[spec.field], spec);
    const data = add
      ? copySelection(before, spec)
      : spec.kind === "part"
        ? []
        : {};
    for (const { pick, also = [] } of found) {
      for (const element of [pick, ...also]) {
        if (spec.kind === "part") {
          if (!data.includes(element.leaf)) data.push(element.leaf);
        } else {
          const list = (data[element.leaf] ||= []);
          if (!list.includes(element.index)) list.push(element.index);
        }
      }
    }
    GlobalVariables.pushUndoCommand(
      new ValueChangeCommand(
        inputAtom.uniqueID,
        inputAtom.parent,
        spec.field,
        before,
        (atom, old) => applySelection(atom, old),
        `Pick ${spec.plural} for "${ap.name}"`,
      ),
    );
    applySelection(inputAtom, data);
    refreshPanel(molecule);

    const all = describePicks(inputAtom, value);
    // leaf is how the input stores a pick; the agent numbers parts instead
    const shown = (pick) => {
      const copy = { ...pick };
      delete copy.leaf;
      return copy;
    };
    const result = {
      atom: atomRef(molecule),
      input: ap.name,
      selects: spec.plural,
      picked: found.map(({ pick, also, as_near, nearest }) => ({
        ...shown(pick),
        ...(also?.length ? { also_picked: also.map(shown) } : {}),
        ...(as_near ? { as_near } : {}),
        ...(nearest?.length ? { next_nearest: nearest.map(shown) } : {}),
      })),
      pick_count: all.length,
      units: topLevel().unitsKey || null,
    };
    if (add) result.picks = all.slice(0, 50);
    if (carriesOwnPicks(value, spec)) {
      result.note = `The shape wired into "${ap.name}" already carries ${spec.plural} picked upstream. If those change, the input takes them in place of these.`;
    }
    return result;
  },

  async set_code({ atom: ref, code, compiled_code }) {
    const atom = resolveAtom(ref, { allowEmpty: false });
    assertEditable(atom);
    if (atom.atomType !== "Code") {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${atomPath(atom)} is not a Code atom.`,
      );
    }
    const isTs = (atom.interpreterVersion ?? 0) >= 1;
    if (isTs && !isTranspilerReady() && typeof compiled_code !== "string") {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        "TypeScript can't be compiled in the page until the code editor has been opened, and no compiled code was supplied.",
      );
    }
    await atom.updateCode(
      code,
      typeof compiled_code === "string" ? compiled_code : null,
    );
    return {
      atom: atomRef(atom),
      language: isTs ? "typescript" : "javascript",
      inputs: (atom.inputs || []).map((ap) => ({
        name: ap.name,
        type: ap.valueType,
      })),
      status: statusOf(atom),
      ...(alertText(atom) ? { error: alertText(atom) } : {}),
    };
  },

  async set_project_description({ description }) {
    const node = GlobalVariables.currentAWSnode;
    if (!node) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        "This tab has no saved project to describe.",
      );
    }
    const text = String(description).replace(/\s+/g, " ").trim();
    if (!text) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        "The description can't be empty.",
      );
    }
    if (text.length > MAX_PROJECT_DESCRIPTION_LENGTH) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `The description is ${text.length} characters; GitHub allows ${MAX_PROJECT_DESCRIPTION_LENGTH}. Keep it to a short summary and put the details in a Readme atom at the top level, which becomes the project's README.`,
      );
    }
    const before = node.description || "";
    node.description = text;
    GlobalVariables.pushUndoCommand({
      description: "Change project description",
      undo: async () => {
        node.description = before;
      },
    });
    return { description: text, previous: before };
  },

  async compute_cut_layout({ atom: ref, action = "compute" }, ctx) {
    const atom = resolveAtom(ref, { allowEmpty: false });
    assertEditable(atom);
    if (typeof atom.computeValueButton !== "function") {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${atomPath(atom)} is not a Cut Layout atom.`,
      );
    }
    if (atom.computing || atom.status === Status.PROCESSING) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `${atomPath(atom)} is already computing. Call wait_for_settle, then try again.`,
      );
    }
    // The geometry to lay out may be deferred: nothing needed it until now
    await computeIfDeferred(atom, ctx);
    if (!atom.inputsAreReady()) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `${atomPath(atom)} has no geometry to lay out yet. Connect its geometry input (usually from a Cut Orient atom) and call wait_for_settle first.`,
      );
    }
    // The panel's buttons take the panel's setter; forward to it so an open
    // properties panel keeps tracking the layout, as when the user clicks.
    const existing = atom.setInputChanged;
    const forward = (value) => {
      if (typeof existing === "function") existing(value);
    };
    if (action === "reset") {
      atom.placements = [];
      atom.placementsFor = "";
      atom.createDefaultPlacements();
    } else {
      atom.computeValueButton(forward);
    }

    const started = Date.now();
    const TIMEOUT_MS = 4 * 60_000;
    let lastProgressAt = 0;
    while (atom.computing || atom.status === Status.PROCESSING) {
      if (Date.now() - started > TIMEOUT_MS) {
        throw new ToolError(
          ERROR_CODES.TIMEOUT,
          `${atomPath(atom)} was still laying out parts after ${TIMEOUT_MS / 60_000} minutes.`,
        );
      }
      if (Date.now() - lastProgressAt > 1000) {
        lastProgressAt = Date.now();
        ctx.progress?.({
          progress: Math.round((atom.progress || 0) * 100),
          total: 100,
          message: "Laying out parts",
        });
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    refreshPanel(atom);

    const sheets = atom.getPlacements() || [];
    const result = {
      atom: atomRef(atom),
      status: statusOf(atom),
      sheets: sheets.length,
      parts_placed: sheets.flat().length,
    };
    const alert = alertText(atom);
    if (alert)
      result[atom.status === Status.ERROR ? "error" : "warning"] = alert;
    return result;
  },

  async arrange_atoms({ molecule }, ctx) {
    const mol = resolveMolecule(molecule, ctx);
    assertEditableContainer(mol);
    const view = layoutView();
    const measure = () => {
      const q = layoutQuality(
        moleculeGraph(mol, () => false),
        view,
      );
      return {
        wires_right_to_left: q.backward,
        wires_crossing: q.crossings,
        wires_behind_atoms: q.hidden,
        atoms_overlapping: q.overlaps,
      };
    };
    const before = measure();
    const moved = arrangeAtoms(mol, {
      description: `Arrange atoms in ${mol.name}`,
    });
    return { molecule: atomRef(mol), moved, before, after: measure() };
  },

  async reset_atom_names({ molecule }) {
    const root = molecule ? resolveMolecule(molecule) : topLevel();
    assertEditableContainer(root);
    // Default names come from the atom classes themselves (some differ from
    // the type, e.g. "Shrink Wrap"), read from a throwaway instance.
    const types = GlobalVariables.availableTypes || {};
    const MoleculeClass = types.molecule?.creator;
    const sandbox = MoleculeClass
      ? new MoleculeClass({
          x: 0,
          y: 0,
          parent: null,
          uniqueID: "agent-names-sandbox",
        })
      : null;
    const defaults = new Map();
    const defaultName = (atomType) => {
      if (defaults.has(atomType)) return defaults.get(atomType);
      const entry = Object.entries(types).find(
        ([, t]) => t.atomType === atomType,
      );
      let value = null;
      try {
        if (entry) {
          value = new entry[1].creator({
            parent: sandbox,
            uniqueID: `agent-names-${entry[0]}`,
            x: 0.5,
            y: 0.5,
          }).name;
        }
      } catch {
        value = null;
      }
      defaults.set(atomType, value);
      return value;
    };

    const renamed = [];
    const visit = (mol) => {
      for (const atom of children(mol)) {
        if (atom.atomType === "GitHubMolecule") continue; // its insides belong to another repo
        if (isMolecule(atom)) visit(atom);
        // Renamable atoms, Equations (named after their equation), and
        // Outputs keep their names.
        if (
          RENAMABLE_TYPES.has(atom.atomType) ||
          atom.atomType === "Equation" ||
          atom.atomType === "Output"
        ) {
          continue;
        }
        const standard = defaultName(atom.atomType);
        if (!standard || atom.name === standard) continue;
        const from = atom.name;
        atom.name = standard;
        GlobalVariables.pushUndoCommand({
          description: `Rename ${standard}`,
          undo: async () => {
            atom.name = from;
          },
        });
        renamed.push({ id: String(atom.uniqueID), from, to: standard });
      }
    };
    visit(root);
    return { molecule: atomRef(root), renamed };
  },

  async add_github_molecule({ repo, molecule, x, y, ref }, ctx) {
    const { owner, repoName } = parseRepo(repo);
    const mol = resolveMolecule(molecule, ctx);
    assertEditableContainer(mol);

    // The source record the editor keeps on a GitHub molecule (used for
    // reloading and shown in its panel). Small on purpose: it is saved.
    let parentRepo = { owner, repoName, privateRepo: false };
    const known = libraryEntry(`${owner}/${repoName}`);
    if (known?.dateModified) parentRepo.dateModified = known.dateModified;
    if (!known) {
      try {
        const hit = (await fetchers.search(repoName)).find(
          (r) => r.owner === owner && r.repoName === repoName,
        );
        if (hit?.privateRepo) {
          throw privateMoleculeError(owner, repoName);
        }
        if (hit?.dateModified) parentRepo.dateModified = hit.dateModified;
      } catch (err) {
        if (err instanceof ToolError) throw err;
        // Search is only for metadata; carry on without it.
      }
    }

    let project;
    try {
      project = await fetchers.projectFile(owner, repoName);
    } catch (err) {
      if (err instanceof ToolError) throw err;
      throw new ToolError(
        ERROR_CODES.NOT_FOUND,
        `Couldn't load ${owner}/${repoName} from GitHub: ${err.message}`,
      );
    }
    if (!project || !Array.isArray(project.allAtoms)) {
      throw new ToolError(
        ERROR_CODES.NOT_FOUND,
        `${owner}/${repoName} doesn't contain an Abundance project.`,
      );
    }

    // Same steps as the editor's loader: fresh IDs, then place as a
    // GitHubMolecule. Done here so it targets `mol` and can be awaited.
    const copy = mol.remapIDs(project);
    copy.atomType = "GitHubMolecule";
    const uniqueID = GlobalVariables.generateUniqueID();
    const siblings = children(mol).filter((a) => a.atomType !== "Output");
    const maxX = siblings.reduce((m, a) => Math.max(m, Number(a.x) || 0), 0.1);
    const placed = await mol.placeAtom(copy, false, {
      uniqueID,
      parentRepo,
      x: x ?? Math.min(0.85, maxX + 0.08),
      y: y ?? 0.2 + (siblings.length % 6) * 0.12,
      topLevel: false,
      lastReloadedFromGithubAt: Date.now(),
      scaleToProjectUnits: true,
    });
    const atom =
      (placed && String(placed.uniqueID) === String(uniqueID) && placed) ||
      children(mol).find((a) => String(a.uniqueID) === String(uniqueID));
    if (!atom) {
      throw new ToolError(
        ERROR_CODES.INTERNAL_ERROR,
        `Could not place ${owner}/${repoName}.`,
      );
    }
    GlobalVariables.pushUndoCommand(
      new AddAtomCommand(atom.uniqueID, mol, `Add ${owner}/${repoName}`),
    );
    noteAdded(atom, mol, x, y);
    atom.enable?.();
    return {
      ...atomRef(atom),
      repo: `${owner}/${repoName}`,
      inputs: (atom.inputs || []).map((ap) => ({
        name: ap.name,
        type: ap.valueType,
      })),
    };
  },

  async import_file(
    { url, path, molecule, x, y, file_base64, file_name },
    ctx,
  ) {
    if (file_base64 !== undefined) {
      return importLocalFile({ file_base64, file_name, molecule, x, y }, ctx);
    }
    if (path !== undefined) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        "This bridge can't read files from disk. Update it, or give the file's GitHub url instead.",
      );
    }
    if (url === undefined) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        'Give the file\'s GitHub "url", or the "path" of a file on this computer.',
      );
    }
    const file = parseGitHubFileUrl(url);
    const mol = resolveMolecule(molecule, ctx);
    assertEditableContainer(mol);
    try {
      await fetchers.publicFile(file);
    } catch (err) {
      throw new ToolError(
        ERROR_CODES.NOT_FOUND,
        `Couldn't load ${file.path} at ${file.ref} from ${file.owner}/${file.repo} (${err.message}). The agent can only import files from public repositories.`,
      );
    }

    // The fields a saved Import atom keeps, pointed at the file where it
    // lives instead of a copy uploaded to this project's repository.
    const siblings = children(mol).filter((a) => a.atomType !== "Output");
    const maxX = siblings.reduce((m, a) => Math.max(m, Number(a.x) || 0), 0.1);
    const obj = {
      atomType: "Import",
      parent: mol,
      parentMolecule: mol,
      uniqueID: GlobalVariables.generateUniqueID(),
      x: x ?? Math.min(0.85, maxX + 0.08),
      y: y ?? 0.2 + (siblings.length % 6) * 0.12,
      fileName: file.path,
      type: file.type,
      repoOwner: file.owner,
      repoName: file.repo,
      gitRef: file.ref,
    };
    const placed = await mol.placeAtom(obj, false);
    const atom =
      (placed && placed.uniqueID === obj.uniqueID && placed) ||
      children(mol).find((a) => a.uniqueID === obj.uniqueID);
    if (!atom) {
      throw new ToolError(
        ERROR_CODES.INTERNAL_ERROR,
        `Could not place an Import atom for ${file.name}.`,
      );
    }
    GlobalVariables.pushUndoCommand(
      new AddAtomCommand(atom.uniqueID, mol, `Import ${file.name}`),
    );
    noteAdded(atom, mol, x, y);
    atom.enable?.();
    return {
      ...atomRef(atom),
      type: atom.atomType,
      file: `${file.owner}/${file.repo}/${file.path}`,
      git_ref: file.ref,
      file_type: file.type,
    };
  },

  async add_atom(
    { type, molecule, name, x, y, reason, ref, params, inputs },
    ctx,
  ) {
    const mol = resolveMolecule(molecule, ctx);
    assertEditableContainer(mol);
    const wanted = String(type).toLowerCase();
    const entry = Object.entries(GlobalVariables.availableTypes || {}).find(
      ([key, t]) =>
        key.toLowerCase() === wanted || t.atomType?.toLowerCase() === wanted,
    )?.[1];
    if (!entry || NOT_ADDABLE.has(entry.atomType)) {
      throw new ToolError(
        ERROR_CODES.NOT_FOUND,
        `Unknown atom type "${type}". Call list_atom_types for the options.`,
      );
    }
    if (name && !RENAMABLE_TYPES.has(entry.atomType)) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${entry.atomType} atoms keep their standard name in Abundance; only Molecule, Input, and Constant atoms can be named. ` +
          'Use "ref" to refer to it later in the same apply_edits batch, or use the ID this tool returns.',
      );
    }
    if (entry.atomType === "Code" && !String(reason || "").trim()) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        'Adding a Code atom needs a "reason": say why no built-in atom (list_atom_types) or library molecule (list_library_molecules) can do this job.',
      );
    }

    const siblings = children(mol).filter((a) => a.atomType !== "Output");
    const maxX = siblings.reduce((m, a) => Math.max(m, Number(a.x) || 0), 0.1);
    const obj = {
      atomType: entry.atomType,
      parent: mol,
      parentMolecule: mol,
      uniqueID: GlobalVariables.generateUniqueID(),
      x: x ?? Math.min(0.85, maxX + 0.08),
      y: y ?? 0.2 + (siblings.length % 6) * 0.12,
    };
    if (name) obj.name = name;
    if (GlobalVariables.isReferencableByName(obj)) {
      obj.name = GlobalVariables.incrementVariableName(
        obj.name || entry.atomType,
        mol,
      );
      // Molecule#placeAtom copies `type` from this object for named Inputs
      // and Constants (it expects a saved atom). Pass the default, or the new
      // atom's type is blanked and it saves without one.
      obj.type = DEFAULT_REFERENCABLE_TYPES[entry.atomType];
    }

    const placed = await mol.placeAtom(obj, false);
    const atom =
      (placed && placed.uniqueID === obj.uniqueID && placed) ||
      children(mol).find((a) => a.uniqueID === obj.uniqueID);
    if (!atom) {
      throw new ToolError(
        ERROR_CODES.INTERNAL_ERROR,
        `Could not place a ${entry.atomType} atom.`,
      );
    }
    // Molecules take their name from the placement object; Inputs and
    // Constants were named (and de-duplicated) above. Nothing else is named.
    GlobalVariables.pushUndoCommand(
      new AddAtomCommand(atom.uniqueID, mol, `Add ${atom.atomType}`),
    );
    noteAdded(atom, mol, x, y);
    atom.enable?.();

    // Params before inputs: a connected input locks its param. Every edit
    // tool runs in an undo group, so a failure here removes the new atom too.
    const id = String(atom.uniqueID);
    const set = [];
    for (const [param, value] of Object.entries(params || {})) {
      const r = await handlers.set_param({ atom: id, param, value });
      set.push({ param: r.param, value: r.value });
    }
    const connected = [];
    for (const [input, from] of Object.entries(inputs || {})) {
      const r = await handlers.connect({ from, to: id, input });
      connected.push({ input: r.input, from: r.from });
    }

    const output = isMolecule(atom) ? atom.getOutputAtom?.() : null;
    return {
      ...atomRef(atom),
      type: atom.atomType,
      inputs: (atom.inputs || []).map((ap) => ({
        name: ap.name,
        type: ap.valueType,
      })),
      ...(set.length ? { params: set } : {}),
      ...(connected.length ? { connected } : {}),
      ...(output ? { output: atomRef(output) } : {}),
    };
  },

  // isRestored is for group_atoms, not an argument of the tool
  async connect({ from, to, input, isRestored }) {
    const source = resolveAtom(from, { allowEmpty: false });
    const target = resolveAtom(to, { allowEmpty: false });
    assertEditable(target);
    if (source.parent !== target.parent) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${atomPath(source)} and ${atomPath(target)} are in different molecules. Connections only link atoms in the same molecule; use the molecule's Input and Output atoms to cross levels.`,
      );
    }
    if (!source.output) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${atomPath(source)} has no output.`,
      );
    }
    let ap;
    try {
      ap = findInput(target, input);
    } catch (err) {
      // An Assembly drops free inputs as others empty out, so a ShapeN input
      // emptied earlier in a batch may be gone: it comes back in its place
      const had = new Set(target.inputs);
      const restored = restoreFreeInput(target, input);
      if (!restored) throw err;
      try {
        return await handlers.connect({
          from,
          to,
          input: restored.name,
          isRestored,
        });
      } catch (connectErr) {
        if (!had.has(restored) && !restored.connectors.length) {
          target.removeIO("input", restored.name, target, true);
        }
        throw connectErr;
      }
    }
    if (!AttachmentPoint.areTypesCompatible(source.output, ap)) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `Can't connect ${source.output.valueType} output of ${atomPath(source)} to ${ap.valueType} input "${ap.name}".`,
      );
    }
    try {
      target.parent.placeConnector(
        {
          ap1ID: source.uniqueID,
          ap2ID: target.uniqueID,
          ap2Name: ap.name,
        },
        isRestored,
      );
    } catch (err) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `Connection refused: ${err.message}`,
      );
    }
    const connected =
      ap.connectors?.[0]?.attachmentPoint1?.parentMolecule === source;
    if (!connected) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `The editor refused to connect ${atomPath(source)} to "${ap.name}" on ${atomPath(target)}.`,
      );
    }
    noteEdited(target.parent);
    const result = {
      from: atomRef(source),
      to: atomRef(target),
      input: ap.name,
    };
    if (keepsOneFreeInput(target)) {
      // These atoms only add their next free input when they recompute, so a
      // batch couldn't wire a second shape. Add it now, as compute would.
      addOrDeletePorts(target);
      const free = (target.inputs || []).find(
        (i) => i.name.startsWith("Shape") && !i.connectors?.length,
      );
      if (free) result.next_free_input = free.name;
    }
    return result;
  },

  async disconnect({ atom: ref, input }) {
    const atom = resolveAtom(ref, { allowEmpty: false });
    assertEditable(atom);
    const ap = findInput(atom, input);
    const connector = ap.connectors?.[0];
    if (!connector) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `Input "${ap.name}" on ${atomPath(atom)} is not connected.`,
      );
    }
    const source = connector.attachmentPoint1.parentMolecule;
    GlobalVariables.pushUndoCommand(
      new DeleteConnectorCommand(
        { ap1ID: source.uniqueID, ap2ID: atom.uniqueID, ap2Name: ap.name },
        atom.parent,
      ),
    );
    ap.deleteConnector(connector);
    noteEdited(atom.parent);
    return { atom: atomRef(atom), input: ap.name, was_from: atomRef(source) };
  },

  async group_atoms({ atoms: refs, name, output: outputRef, x, y }) {
    const atoms = [
      ...new Set(refs.map((r) => resolveAtom(r, { allowEmpty: false }))),
    ];
    const parent = atoms[0].parent;
    for (const atom of atoms) {
      assertEditable(atom);
      if (!atom.parent || atom.parent !== parent) {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          "All atoms in one group_atoms call must be in the same molecule.",
        );
      }
      if (atom.atomType === "Output") {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          "A molecule's Output atom stays where it is; leave it out.",
        );
      }
    }
    assertEditableContainer(parent);
    const inGroup = new Set(atoms);

    // Connections inside the group move with it. Connections leaving it are
    // rewired from the new molecule when they leave from the atom that feeds
    // its Output; connections into it can't cross a molecule boundary
    // without an Input atom, so they're reported for the caller to redo.
    const internal = [];
    const leaving = [];
    const entering = [];
    for (const atom of atoms) {
      atom.output?.connectors.forEach((conn) => {
        const other = conn.attachmentPoint2.parentMolecule;
        if (inGroup.has(other)) internal.push(conn.serialize());
        else {
          leaving.push({
            from: atom,
            to: other,
            input: conn.attachmentPoint2.name,
          });
        }
      });
      atom.inputs.forEach((ap) =>
        ap.connectors.forEach((conn) => {
          const other = conn.attachmentPoint1.parentMolecule;
          if (!inGroup.has(other)) {
            entering.push({ from: other, to: atom, input: ap.name });
          }
        }),
      );
    }
    let source = outputRef ? resolveAtom(outputRef) : null;
    if (source && !inGroup.has(source)) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `output must be one of the atoms being grouped; ${atomPath(source)} isn't.`,
      );
    }
    if (!source) {
      const leavingFrom = [...new Set(leaving.map((c) => c.from))];
      if (leavingFrom.length === 1) source = leavingFrom[0];
    }

    // The new molecule, where the atoms were on average
    const mean = (key) =>
      atoms.reduce((s, a) => s + (Number(a[key]) || 0), 0) / atoms.length;
    const molecule = await handlers.add_atom({
      type: "Molecule",
      molecule: parent.uniqueID,
      name: name || "New Molecule",
      x: x ?? mean("x"),
      y: y ?? mean("y"),
    });
    const target = resolveAtom(molecule.id);

    // Copies of the atoms and their connections inside it
    const oldIDs = atoms.map((a) => a.uniqueID);
    const copied = target.remapIDs({
      allAtoms: atoms.map((a) => a.serialize()),
      allConnectors: internal,
      fileTypeVersion: FILE_VERSION,
    });
    const newID = new Map(
      oldIDs.map((id, i) => [id, copied.allAtoms[i].uniqueID]),
    );
    // Placed locked, as loading a project does: an unlocked atom is enabled
    // at once, and an Assembly that checks its inputs before its connections
    // are placed deletes the empty ones (Shape2 and up)
    for (const atomData of copied.allAtoms) {
      const copy = await target.placeAtom(atomData, false);
      // Where they sat in the parent means nothing in the new molecule, so
      // the layout arranges them there
      if (copy) agentPlaced.add(copy);
    }
    noteEdited(target);
    copied.allConnectors.forEach((data) => target.placeConnector(data, true));
    if (source) target.connectAtomByIDToOutput(newID.get(source.uniqueID));
    // Atoms placed in a molecule that isn't open start disabled
    target.enableAllChildrenInOrder();

    // Rewired while the originals are still there: an input that lost its
    // connection would lose the picks made on it
    const rewired = [];
    const dropped = [];
    for (const conn of leaving) {
      if (conn.from === source) {
        await handlers.connect({
          from: molecule.id,
          to: conn.to.uniqueID,
          input: conn.input,
          isRestored: true,
        });
        rewired.push({ to: atomRef(conn.to), input: conn.input });
      } else {
        dropped.push({
          from: `${atomPath(target)}/${conn.from.name}`,
          to: atomRef(conn.to),
          input: conn.input,
        });
      }
    }
    for (const conn of entering) {
      dropped.push({
        from: atomRef(conn.from),
        to: `${atomPath(target)}/${conn.to.name}`,
        input: conn.input,
      });
    }
    // Remove the originals as delete_atoms does, so undo restores them
    await handlers.delete_atoms({ atoms: oldIDs });
    return {
      molecule: atomRef(target),
      moved: oldIDs.map((id) => ({
        was: id,
        now: atomRef(resolveAtom(newID.get(id))),
      })),
      ...(source
        ? { output_from: atomRef(resolveAtom(newID.get(source.uniqueID))) }
        : {}),
      ...(rewired.length ? { rewired } : {}),
      ...(dropped.length
        ? {
            dropped,
            note: "These connections crossed into or out of the group and were removed. Add Input atoms to the new molecule, or connect from its output, to restore them.",
          }
        : {}),
    };
  },

  async delete_atoms({ atoms: refs }) {
    const atoms = [
      ...new Set(refs.map((r) => resolveAtom(r, { allowEmpty: false }))),
    ];
    const parent = atoms[0].parent;
    for (const atom of atoms) {
      assertEditable(atom);
      if (!atom.parent) {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          "The top-level molecule can't be deleted.",
        );
      }
      if (atom.parent !== parent) {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          "All atoms in one delete_atoms call must be in the same molecule.",
        );
      }
      if (atom.atomType === "Output") {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          "A molecule's Output atom can't be deleted.",
        );
      }
    }
    // Every connection leaving a deleted atom, including those to other
    // deleted atoms (undo re-places all the atoms before reconnecting), and
    // those coming in from atoms that stay
    const connectorSnapshots = [];
    atoms.forEach((atom) => {
      atom.output?.connectors.forEach((conn) => {
        const other = conn.attachmentPoint2.parentMolecule;
        connectorSnapshots.push({
          ap1ID: atom.uniqueID,
          ap2ID: other.uniqueID,
          ap2Name: conn.attachmentPoint2.name,
        });
      });
      atom.inputs.forEach((ap) => {
        ap.connectors.forEach((conn) => {
          const other = conn.attachmentPoint1.parentMolecule;
          if (!atoms.includes(other)) {
            connectorSnapshots.push({
              ap1ID: other.uniqueID,
              ap2ID: atom.uniqueID,
              ap2Name: ap.name,
            });
          }
        });
      });
    });
    GlobalVariables.pushUndoCommand(
      new DeleteAtomsCommand(
        atoms.map((a) => a.serialize()),
        connectorSnapshots,
        parent,
      ),
    );
    const deleted = atoms.map(atomRef);
    atoms.forEach((atom) => atom.deleteNode());
    noteEdited(parent);
    if (GlobalVariables.currentMolecule === parent) requestActiveAtom(parent);
    return { deleted };
  },

  async apply_edits({ edits }, ctx) {
    const results = [];
    const outer = batchAliases;
    batchAliases = new Map(outer || []);
    try {
      return await runBatch(edits, ctx, results);
    } finally {
      batchAliases = outer;
    }
  },

  async undo(_args, ctx) {
    const stack = GlobalVariables.undoCommandStack || [];
    const topCmd = stack[stack.length - 1];
    if (!topCmd) {
      throw new ToolError(ERROR_CODES.CONFLICT, "There is nothing to undo.");
    }
    if (!topCmd.isAgentCommand) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `The newest undo step ("${topCmd.description}") was made by the user, so the agent won't undo it.`,
      );
    }
    // Undo is one history for the whole tab: only the newest step can go,
    // and it must be this chat's own
    const by = topCmd.agentChat;
    if (by?.id && ctx?.chat?.id && by.id !== ctx.chat.id) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `The newest undo step ("${topCmd.description}") was made by another chat (${by.label || "unnamed"}), and undo only takes back this chat's own newest step. Undo your change with edits instead, or ask the user.`,
      );
    }
    const done = await topLevel().undo();
    return { undone: done?.description || topCmd.description };
  },

  async save_project({ reason }) {
    if (!canSave()) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        "This tab can't save: saving is only available in the editor for a project the user can write to.",
      );
    }
    return agentBridge.saveHandler(reason || "Saved by the AI agent");
  },

  async open_pull_request({ title, description }, ctx) {
    if (!canOpenPullRequest()) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        "This tab can't open a pull request: that's only available in the editor for a project the user can write to.",
      );
    }
    const parent = GlobalVariables.currentRepo?.parent?.full_name;
    const allowed = await agentBridge.askUser({
      title: "Open a pull request?",
      message: `The AI agent wants to save this project and open a pull request${
        parent ? ` to ${parent}` : ""
      }${title ? ` titled "${title}"` : ""}. Its owner will see your changes.`,
      allowLabel: "Open pull request",
      chat: ctx?.chat || null,
      progress: ctx?.progress || null,
    });
    if (!allowed) {
      throw new ToolError(
        ERROR_CODES.PERMISSION_DENIED,
        "The user didn't allow opening a pull request. Don't try again unless they ask.",
      );
    }
    return agentBridge.pullRequestHandler({ title, description });
  },
};

// ---------------------------------------------------------------------------
// Picks on edge-select, face-select, and part-select inputs
// ---------------------------------------------------------------------------

/**
 * The selection input set_input_selection works on: a molecule's input backed
 * by a partselect, edgeselect, or faceselect Input atom, or that Input atom.
 */
function resolveSelectionInput(ref, name) {
  const atom = resolveAtom(ref, { allowEmpty: false });
  const isInput = atom.atomType === "Input";
  const molecule = isInput ? atom.parent : atom;
  // Picks on an imported molecule's own inputs are set from its panel, like
  // any molecule's; anything inside one belongs to another project.
  assertEditable(molecule);
  const ap = isInput ? atom.parentAP : findInput(atom, name);
  const inputAtom = selectionInputOf(ap);
  if (!inputAtom || (isInput && inputAtom !== atom)) {
    const selectable = (molecule?.inputs || [])
      .filter(selectionInputOf)
      .map(
        (io) =>
          `"${io.name}" (${SELECTION_KINDS[io.options.inputAtom.type].plural})`,
      );
    throw new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `"${ap?.name ?? name}" on ${atomPath(molecule || atom)} isn't an edge-select, face-select, or part-select input. ${
        selectable.length
          ? `Its inputs that take picks: ${selectable.join(", ")}.`
          : "It has no inputs that take picks."
      }`,
    );
  }
  return {
    molecule,
    inputAtom,
    ap,
    spec: SELECTION_KINDS[inputAtom.type],
  };
}

const PICK_KEYS = new Set([
  "point",
  "center",
  "type",
  "part",
  "index",
  "all_nearest",
]);
const EDGE_TYPES = ["line", "circle", "ellipse", "curve"];
const FACE_TYPES = ["plane", "cylinder", "cone", "sphere", "torus", "curved"];

/** One of set_input_selection's picks, checked, as the mesh worker takes it. */
function pickQuery(pick, spec, i) {
  const fail = (why) =>
    new ToolError(ERROR_CODES.INVALID_PARAMS, `Pick ${i + 1}: ${why}`);
  if (!pick || typeof pick !== "object" || Array.isArray(pick)) {
    throw fail("each pick is an object, such as { center: [x, y, z] }.");
  }
  for (const key of Object.keys(pick)) {
    if (!PICK_KEYS.has(key)) {
      throw fail(
        `unknown "${key}". A pick takes point, center, type, part, index, and all_nearest.`,
      );
    }
  }
  const { point, center, type, part, index, all_nearest } = pick;
  if (all_nearest !== undefined && typeof all_nearest !== "boolean") {
    throw fail('"all_nearest" must be true or false.');
  }
  for (const [key, v] of [
    ["point", point],
    ["center", center],
  ]) {
    if (
      v !== undefined &&
      !(
        Array.isArray(v) &&
        v.length === 3 &&
        v.every((n) => typeof n === "number" && Number.isFinite(n))
      )
    ) {
      throw fail(`"${key}" needs [x, y, z] numbers.`);
    }
  }
  for (const [key, v] of [
    ["part", part],
    ["index", index],
  ]) {
    if (v !== undefined && !(Number.isInteger(v) && v >= 0)) {
      throw fail(`"${key}" must be a whole number, 0 or more.`);
    }
  }
  if (point && center) throw fail("give point or center, not both.");
  const located = !!(point || center);
  if (spec.kind === "part") {
    if (index !== undefined || type !== undefined) {
      throw fail(
        "a part-select input picks whole parts: give part, point, or center.",
      );
    }
    if (!located && part === undefined) {
      throw fail("give part, point, or center.");
    }
  } else {
    const allowed = spec.kind === "edge" ? EDGE_TYPES : FACE_TYPES;
    if (type !== undefined && !allowed.includes(type)) {
      throw fail(
        `"${type}" isn't a type of ${spec.plural}. Use one of: ${allowed.join(", ")}.`,
      );
    }
    if (index !== undefined) {
      if (part === undefined) throw fail("index needs the part it's on.");
      if (located) throw fail("give index or point/center, not both.");
    } else if (!located) {
      throw fail(
        `give point or center to pick the nearest ${spec.kind}, or part and index.`,
      );
    }
  }
  return {
    kind: spec.kind,
    point,
    center,
    type,
    part,
    index,
    all: all_nearest === true,
  };
}

/**
 * The geometry wired into a selection input, waiting for it while it
 * computes (a batch may connect it just before picking).
 */
async function selectionGeometry(molecule, ap, ctx, timeoutMs = 120000) {
  if (!ap.connectors?.length) {
    throw new ToolError(
      ERROR_CODES.CONFLICT,
      `Nothing is connected to "${ap.name}" on ${atomPath(molecule)}. Connect the shape to pick on first (connecting a shape clears the input's picks).`,
    );
  }
  // The shape to pick on may be deferred: nothing needed it until now
  for (const connector of ap.connectors) {
    const source = connector.attachmentPoint1?.parentMolecule;
    if (source) await computeIfDeferred(source, ctx, timeoutMs);
  }
  const started = Date.now();
  let lastProgressAt = 0;
  for (;;) {
    const { status, value } = ap.getState();
    if (status === Status.READY && value !== null && value !== undefined) {
      if (!isGeometryValue(value)) {
        throw new ToolError(
          ERROR_CODES.CONFLICT,
          `"${ap.name}" on ${atomPath(molecule)} gets ${typeof value}, not a shape.`,
        );
      }
      return value;
    }
    if (status === Status.ERROR || status === Status.UPSTREAM_ERROR) {
      throw new ToolError(
        ERROR_CODES.CONFLICT,
        `The shape wired into "${ap.name}" on ${atomPath(molecule)} has an error. get_errors lists it.`,
      );
    }
    if (Date.now() - started > timeoutMs) {
      throw new ToolError(
        ERROR_CODES.TIMEOUT,
        `The shape wired into "${ap.name}" on ${atomPath(molecule)} was still ${status} after ${timeoutMs / 1000} s. Call wait_for_settle, then pick again.`,
      );
    }
    if (Date.now() - lastProgressAt > 1000) {
      lastProgressAt = Date.now();
      ctx?.progress?.({
        message: `Waiting for the shape wired into "${ap.name}"`,
      });
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** A copy of an Input atom's picks, so later changes don't touch it. */
function copySelection(data, spec) {
  if (spec.kind === "part") return Array.isArray(data) ? [...data] : [];
  return Object.fromEntries(
    Object.entries(data || {}).map(([leaf, ids]) => [leaf, [...(ids || [])]]),
  );
}

/**
 * Give a selection Input atom new picks and send the geometry they mark
 * downstream, as finishing a pick in the 3D view does.
 */
function applySelection(inputAtom, data) {
  const spec = SELECTION_KINDS[inputAtom.type];
  if (!spec) return;
  inputAtom[spec.field] = copySelection(data, spec);
  GlobalVariables.bumpSelectionVersion?.();
  inputAtom._panelSetInputChanged?.(String(Date.now()));
  const { status, value } = inputAtom.parentAP?.getState() || {};
  if (
    inputAtom.status !== Status.DISABLED &&
    status === Status.READY &&
    isGeometryValue(value)
  ) {
    inputAtom.setReady(inputAtom[spec.apply](value, inputAtom[spec.field]));
  }
}

/** Whether geometry already carries picks of this kind from upstream. */
function carriesOwnPicks(value, spec) {
  return flattenAssembly(value).some((leaf) =>
    spec.kind === "part"
      ? leaf.selection?.part === true
      : leaf.selection?.[spec.plural]?.length > 0,
  );
}

/**
 * The reference file numbered `index` in an atom's output (default: the open
 * molecule's), loaded in the page.
 */
async function requireReference(ref, index, ctx) {
  const atom = ref ? resolveAtom(ref) : defaultMolecule(ctx);
  const value = await requireComputedValue(atom);
  const references = isGeometryValue(value) ? referencesOf(value) : [];
  if (!references.length) {
    throw new ToolError(
      ERROR_CODES.NOT_FOUND,
      `${atomPath(atom)} carries no reference files (images, PDFs, or 3D models).`,
    );
  }
  const item = references[index];
  if (!item) {
    throw new ToolError(
      ERROR_CODES.NOT_FOUND,
      `${atomPath(atom)} carries ${references.length} reference file(s), numbered from 0; there is no ${index}.`,
    );
  }
  const asset = await loadReferenceFiles(atom, item);
  return { atom, item, asset, references };
}

/**
 * A reference's file, read in the page or else from the project's geometry
 * cache, where the CAD worker stored it. Keeps the files (and a .gltf's
 * others) in the page's store for the tools that read it from there.
 */
async function loadReferenceFiles(atom, item) {
  const missing =
    !getAsset(item.asset) ||
    Object.values(item.resources || {}).some((id) => !getAsset(id));
  if (missing && item.fileKey && GlobalVariables.cad?.getReferenceFile) {
    const stored = await GlobalVariables.cad
      .getReferenceFile(item.fileKey, atom.getContext())
      .catch(() => undefined);
    if (stored) {
      registerAsset(item.asset, stored.file, {
        name: item.name,
        mimeType: item.mimeType,
      });
      for (const [path, id] of Object.entries(item.resources || {})) {
        registerAsset(id, stored.resources?.[path], { name: path });
      }
    }
  }
  const asset = getAsset(item.asset);
  if (!asset) {
    throw new ToolError(
      ERROR_CODES.CONFLICT,
      `${item.name} isn't loaded in the page yet. Call wait_for_settle, then try again.`,
    );
  }
  return asset;
}

/** requireReference, for an image or PDF page: something with pixels. */
async function requireFlatPicture(ref, index, ctx) {
  const found = await requireReference(ref, index, ctx);
  if (found.item.kind === "model") {
    throw new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `${found.item.name} is a 3D model; this works on images and PDF pages. Measure a model from its bounding box in get_atom, or look at it with render_image.`,
    );
  }
  return found;
}

/** An image reference, for the tools that work in a photo's pixels. */
function requirePhoto(item) {
  if (item.kind !== "image") {
    throw new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `${item.name} is ${item.kind === "pdf" ? "a PDF page" : "a 3D model"}; this works on images (PNG and JPG photos).`,
    );
  }
  return item;
}

/** The photo's camera distance: the given one, else 1000 mm in project units. */
function photoDistance(distance) {
  if (distance !== undefined) return distance;
  return 1000 / (millimetersPerUnit(topLevel().unitsKey) || 1);
}

/** Longest side of the preview images get_reference returns, in pixels. */
const PREVIEW_PIXELS = 1568;

/** Most PDF text get_reference returns at once, in characters. */
const MAX_PDF_TEXT = 40000;

/**
 * A preview image of a reference for the agent to look at, scaled down to
 * PREVIEW_PIXELS: { base64, mimeType }.
 * @param {Blob|HTMLCanvasElement} source
 */
async function previewOf(source, mimeType) {
  const bitmap =
    source instanceof HTMLCanvasElement
      ? source
      : await createImageBitmap(source);
  const scale = Math.min(
    1,
    PREVIEW_PIXELS / Math.max(bitmap.width, bitmap.height),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return {
    base64: extractBase64FromDataURL(canvas.toDataURL(mimeType, 0.85)),
    mimeType,
  };
}

/** The text of a PDF's pages for get_reference, cut off at MAX_PDF_TEXT. */
async function readPdfText(assetId, pages) {
  let wanted;
  try {
    wanted = pages ? parsePageList(pages) : undefined;
  } catch (err) {
    throw new ToolError(ERROR_CODES.INVALID_PARAMS, err.message);
  }
  const { page_count, pages: read } = await pdfText(assetId, wanted);
  const text = [];
  let length = 0;
  let truncated = false;
  for (const { page, text: pageText } of read) {
    if (length + pageText.length > MAX_PDF_TEXT) {
      text.push({ page, text: pageText.slice(0, MAX_PDF_TEXT - length) });
      truncated = true;
      break;
    }
    text.push({ page, text: pageText });
    length += pageText.length;
  }
  // Not "text", which file results use for a text file's contents
  return {
    page_count,
    page_text: text,
    ...(truncated
      ? {
          text_truncated: `Text stops at ${MAX_PDF_TEXT} characters; ask for fewer pages to read the rest.`,
        }
      : {}),
  };
}

/** "1-3, 5" -> [1, 2, 3, 5]. */
export function parsePageList(text) {
  const pages = [];
  for (const part of String(text).split(",")) {
    const range = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!range) {
      throw new Error(`"${text}" isn't a list of pages, such as "1-3, 5".`);
    }
    const first = Number(range[1]);
    const last = Number(range[2] ?? range[1]);
    if (first < 1 || last < first || last - first > 500) {
      throw new Error(`"${part.trim()}" isn't a range of pages.`);
    }
    for (let page = first; page <= last; page++) pages.push(page);
  }
  return [...new Set(pages)];
}

/**
 * Upload a file the bridge read from the agent's disk to the project's
 * GitHub repository, as the editor's Load File button does, and load it in a
 * new Import atom. The file then opens with the project wherever it goes.
 */
function formatBytes(n) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

async function importLocalFile(
  { file_base64, file_name, molecule, x, y },
  ctx,
) {
  const name = String(file_name || "")
    .split(/[\\/]/)
    .pop();
  const type = importFileType(name);
  const node = GlobalVariables.currentAWSnode;
  // The editor registers the save hook only for a project the user can write
  if (
    !canSave() ||
    typeof GlobalVariables.uploadFile !== "function" ||
    !node?.owner
  ) {
    throw new ToolError(
      ERROR_CODES.CONFLICT,
      "Importing a file from disk uploads it to the project's GitHub repository, which needs the project open in the editor by a user who can write to it. Import it from a GitHub url instead.",
    );
  }
  const mol = resolveMolecule(molecule, ctx);
  assertEditableContainer(mol);
  const bytes = Uint8Array.from(atob(file_base64), (c) => c.charCodeAt(0));
  const repo = `${node.owner}/${node.repoName}`;
  const visibility =
    GlobalVariables.currentRepo?.private === false
      ? "The repository is public, so anyone can see the file."
      : "Anyone who can see the project can see the file.";
  const allowed = await agentBridge.askUser({
    title: "Upload a file from this computer?",
    message: `The AI agent wants to upload ${name} (${formatBytes(bytes.length)}) from your computer to ${repo}. ${visibility}`,
    allowLabel: "Upload",
    chat: ctx?.chat || null,
    progress: ctx?.progress || null,
  });
  if (!allowed) {
    throw new ToolError(
      ERROR_CODES.PERMISSION_DENIED,
      `The user didn't allow uploading ${name} to ${repo}. Don't try again unless they ask.`,
    );
  }
  const file = new File([bytes], name, {
    type: REFERENCE_TYPES[type]?.mimeType || "application/octet-stream",
  });

  const siblings = children(mol).filter((a) => a.atomType !== "Output");
  const maxX = siblings.reduce((m, a) => Math.max(m, Number(a.x) || 0), 0.1);
  const obj = {
    atomType: "Import",
    parent: mol,
    parentMolecule: mol,
    uniqueID: GlobalVariables.generateUniqueID(),
    x: x ?? Math.min(0.85, maxX + 0.08),
    y: y ?? 0.2 + (siblings.length % 6) * 0.12,
    type,
  };
  const placed = await mol.placeAtom(obj, false);
  const atom =
    (placed && placed.uniqueID === obj.uniqueID && placed) ||
    children(mol).find((a) => a.uniqueID === obj.uniqueID);
  if (!atom) {
    throw new ToolError(
      ERROR_CODES.INTERNAL_ERROR,
      `Could not place an Import atom for ${name}.`,
    );
  }
  GlobalVariables.pushUndoCommand(
    new AddAtomCommand(atom.uniqueID, mol, `Import ${name}`),
  );
  noteAdded(atom, mol, x, y);
  let uploaded;
  try {
    uploaded = await GlobalVariables.uploadFile(file, atom);
  } catch (err) {
    throw new ToolError(
      ERROR_CODES.INTERNAL_ERROR,
      `Uploading ${name} to ${node.owner}/${node.repoName} failed: ${err?.message || err}`,
    );
  }
  return {
    ...atomRef(atom),
    type: atom.atomType,
    file: `${node.owner}/${node.repoName}/${uploaded.fileName}`,
    file_type: type,
    uploaded: true,
  };
}

/** Run apply_edits' edits in order; the caller's undo group rolls back on failure. */
async function runBatch(edits, ctx, results) {
  for (let i = 0; i < edits.length; i++) {
    const { tool, arguments: args = {} } = edits[i] || {};
    if (!BATCHABLE_TOOLS.includes(tool)) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `Edit ${i + 1}: "${tool}" can't be used in apply_edits. Allowed: ${BATCHABLE_TOOLS.join(", ")}.`,
      );
    }
    validateArgs(TOOLS_BY_NAME[tool], args, `Edit ${i + 1} (${tool}): `);
    try {
      const result = await handlers[tool](args, ctx);
      if (
        (tool === "add_atom" ||
          tool === "add_github_molecule" ||
          tool === "import_file") &&
        result?.id
      ) {
        for (const handle of [args.ref, args.name]) {
          if (handle) batchAliases.set(String(handle), resolveAtom(result.id));
        }
      }
      results.push({ tool, result });
    } catch (err) {
      throw new ToolError(
        err.code ?? ERROR_CODES.INTERNAL_ERROR,
        `Edit ${i + 1} (${tool}) failed, so none of the ${edits.length} edits were applied: ${err.message}`,
      );
    }
  }
  return { applied: results.length, results };
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// ---------------------------------------------------------------------------
// Validation and dispatch
// ---------------------------------------------------------------------------

function typeMatches(schema, value) {
  if (!schema || !schema.type) return true;
  switch (schema.type) {
    case "string":
      // Atom IDs from older projects are numbers; accept them as references.
      return (
        typeof value === "string" ||
        (typeof value === "number" && Number.isFinite(value))
      );
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return !!value && typeof value === "object" && !Array.isArray(value);
    default:
      return true;
  }
}

/** Arguments the bridge adds on its own (never shown to the model). */
const BRIDGE_ADDED_ARGS = new Set([
  "compiled_code",
  "file_base64",
  "file_name",
]);

export function validateArgs(tool, args, prefix = "") {
  const schema = tool.inputSchema || {};
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new ToolError(
      ERROR_CODES.INVALID_PARAMS,
      `${prefix}arguments must be an object.`,
    );
  }
  for (const key of schema.required || []) {
    if (args[key] === undefined || args[key] === null) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${prefix}"${key}" is required.`,
      );
    }
  }
  const known = schema.properties || {};
  for (const key of Object.keys(args)) {
    if (!(key in known) && !BRIDGE_ADDED_ARGS.has(key)) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${prefix}unknown argument "${key}". Expected: ${Object.keys(known).join(", ") || "none"}.`,
      );
    }
  }
  for (const [key, prop] of Object.entries(known)) {
    const value = args[key];
    if (value === undefined) continue;
    if (!typeMatches(prop, value)) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${prefix}"${key}" must be a ${prop.type}.`,
      );
    }
    if (prop.enum && !prop.enum.includes(value)) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${prefix}"${key}" must be one of ${prop.enum.join(", ")}.`,
      );
    }
    if (typeof value === "number") {
      if (prop.minimum !== undefined && value < prop.minimum) {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          `${prefix}"${key}" must be at least ${prop.minimum}.`,
        );
      }
      if (prop.maximum !== undefined && value > prop.maximum) {
        throw new ToolError(
          ERROR_CODES.INVALID_PARAMS,
          `${prefix}"${key}" must be at most ${prop.maximum}.`,
        );
      }
    }
    if (
      Array.isArray(value) &&
      prop.minItems !== undefined &&
      value.length < prop.minItems
    ) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${prefix}"${key}" needs at least ${prop.minItems} item(s).`,
      );
    }
    if (
      typeof value === "string" &&
      prop.maxLength !== undefined &&
      value.length > prop.maxLength
    ) {
      throw new ToolError(
        ERROR_CODES.INVALID_PARAMS,
        `${prefix}"${key}" must be at most ${prop.maxLength} characters.`,
      );
    }
  }
}

function nameFor(ref) {
  try {
    return resolveAtom(ref, { allowEmpty: false }).name || String(ref);
  } catch {
    return String(ref);
  }
}

function describeEdit(name, args) {
  switch (name) {
    case "set_param":
      return `set ${args.param} on ${nameFor(args.atom)}`;
    case "set_input_selection":
      return `pick on ${args.input} of ${nameFor(args.atom)}`;
    case "set_code":
      return `edit code of ${nameFor(args.atom)}`;
    case "add_atom": {
      const what = args.name ? `${args.type} "${args.name}"` : args.type;
      return args.reason
        ? `add ${what} (${String(args.reason).slice(0, 80)})`
        : `add ${what}`;
    }
    case "add_github_molecule":
      return `import ${args.repo}`;
    case "import_file": {
      const name = String(args.file_name ?? args.path ?? args.url)
        .split(/[?#]/)[0]
        .split(/[\\/]/)
        .pop();
      try {
        return `import ${decodeURIComponent(name)}`;
      } catch {
        return `import ${name}`;
      }
    }
    case "reset_atom_names":
      return "restore standard atom names";
    case "arrange_atoms":
      return `arrange atoms in ${args.molecule ? nameFor(args.molecule) : "the open molecule"}`;
    case "set_project_description":
      return "update the project description";
    case "compute_cut_layout":
      return `${args.action === "reset" ? "reset" : "compute"} layout of ${nameFor(args.atom)}`;
    case "connect":
      return `connect ${nameFor(args.from)} to ${nameFor(args.to)}`;
    case "disconnect":
      return `disconnect ${args.input} on ${nameFor(args.atom)}`;
    case "delete_atoms":
      return `delete ${args.atoms.length} atom${args.atoms.length === 1 ? "" : "s"}`;
    case "apply_edits":
      return args.description;
    default:
      return name;
  }
}

/**
 * Run one tool call from the bridge.
 * @param {string} name
 * @param {object} args
 * @param {{ progress?: (p: object) => void, chat?: { id: string, label?: string } }} ctx
 *   chat: which chat called (each chat has its own bridge); its edits are
 *   marked with it, and its omitted molecule arguments use its open molecule.
 */
export async function runTool(name, args = {}, ctx = {}) {
  const tool = TOOLS_BY_NAME[name];
  const impl = handlers[name];
  if (!tool || !impl) {
    throw new ToolError(ERROR_CODES.METHOD_NOT_FOUND, `Unknown tool ${name}.`);
  }
  validateArgs(tool, args);
  if (tool.permission === "edit" && GlobalVariables.readOnlyReason) {
    throw new ToolError(
      ERROR_CODES.PERMISSION_DENIED,
      `Nothing was changed. ${GlobalVariables.readOnlyReason} Ask the user to do that, then try again.`,
    );
  }
  const chat = ctx.chat?.id ? ctx.chat : null;
  // Every tool sees, and edits, the project with that passed on
  passOnOpenMoleculeChange();

  if (
    tool.permission !== "edit" ||
    name === "undo" ||
    name === "save_project" ||
    name === "open_pull_request"
  ) {
    const result = await impl(args, ctx);
    if (name === "undo") notifyEdit({ tool: name, chat: chat?.label ?? null });
    return result;
  }

  const result = await withUndoGroup(
    describeEdit(name, args),
    () => withArranging(() => impl(args, ctx)),
    chat,
  );
  notifyEdit({ tool: name, chat: chat?.label ?? null });
  return result;
}

/**
 * Run an edit, then lay out the atoms the agent placed in the molecules it
 * changed, as part of the same undo step.
 */
async function withArranging(fn) {
  if (editedMolecules) return fn();
  editedMolecules = new Set();
  try {
    const result = await fn();
    arrangeEdited(editedMolecules);
    return result;
  } finally {
    editedMolecules = null;
  }
}

export const __test__ = {
  handlers,
  collectParams,
  withUndoGroup,
  fetchers,
  defaultMolecule,
};
