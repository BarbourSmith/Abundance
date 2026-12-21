import Atom from "../prototypes/atom.js";
import Connector from "../prototypes/connector.js";
import AttachmentPoint from "../prototypes/attachmentpoint.js";
import { isFromNewerVersion } from "../js/unknownAtoms.js";
import GlobalVariables from "../js/globalvariables.js";
import { fetchGitHubFileContent } from "../js/githubFileUtils.js";
import { forgetGeometryChecks } from "../js/geometryCheck.js";
import {
  AddAtomCommand,
  DeleteAtomsCommand,
  ReplaceConnectionCommand,
} from "../js/undoCommands.js";

import { Octokit, getSignedInOctokit } from "../js/githubClient.js";
import {
  AFFILIATE_DISCLOSURE,
  affiliateUrl,
  compileParts,
  convertLinks,
  formatCost,
  formatSize,
  isSamePart,
  madeByOf,
  missingNote,
  noMaterialNote,
  partSections,
  sourceUrl,
  unusedParts,
  withExtras,
} from "../js/BOM";
import { clearHighlight, highlightPart } from "../js/partHighlight.js";
import { makeBomPdf } from "../js/bomPdf.js";
import { sectionPickedFor } from "../js/fileSection.js";
import { viewTagsOf } from "../utils/geometryFilterByTags.js";
import { convertToDisplayName } from "../js/projectNameUtils.js";

import { ObservableEntity, Status } from "../prototypes/observableEntity.js";
import {
  deferUnneeded,
  isUselessDownload,
  offeredSinks,
} from "../js/demand.js";
import { saveAs } from "file-saver";
import { extractBomList, walkAssembly } from "../worker/util";
import {
  MAX_SAVED_VALUE_LENGTH,
  noteDroppedValue,
} from "../js/savedValueLimit.js";

/**
 * This class creates the Molecule atom.
 */
export default class Molecule extends Atom {
  /**
   * The constructor function.
   * @param {object} values An array of values passed in which will be assigned to the class as this.x
   */
  constructor(values) {
    super(values);

    /**
     * A list of all of the atoms within this Molecule which should be drawn on the screen as objects.
     * @type {array}
     */
    this.nodesOnTheScreen = [];

    /**
     * The saved form of the atoms in this molecule that this version of the
     * app can't create, and of the wires to and from them.
     * @type {Array<object>}
     */
    this.unknownAtoms = [];
    this.unknownConnectors = [];

    /**
     * This atom's type
     * @type {string}
     */
    this.name = "Molecule";
    /**
     * A description of this atom
     * @type {string}
     */
    this.description =
      "Molecules provide an organizational structure to contain atoms. Double click on a molecule to enter it. Use the up arrow in the upper right hand corner of the screen to go up one level.";
    /**
     * This atom's type
     * @type {string}
     */
    this.atomType = "Molecule";
    /**
     * The color for the middle dot in the molecule
     * @type {string}
     */
    this.centerColor = "#949294";
    /**
     * A flag to indicate if this molecule is the top level molecule.
     * @type {boolean}
     */
    this.topLevel = false;
    /**
     * Whether this is the top level of an earlier version of the project,
     * loaded to look at (see js/versionSession.js). Not saved.
     * @type {boolean}
     */
    this.isPastVersion = false;
    /**
     * A flag to indicate if this molecule is currently processing.
     * @type {boolean}
     */
    this.processing = false; //Should be pulled from atom. Docs made me put this here

    /**
     * The total number of atoms contained in this molecule
     * @type {integer}
     */
    this.totalAtomCount = 1;
    /**
     * The total number of atoms contained in this molecule which are waiting to process
     * @type {integer}
     */
    this.toProcess = 0;
    /**
     * A flag to indicate if this molecule was waiting propagation. If it is it will take place
     *the next time we go up one level.
     * @type {number}
     */
    this.awaitingPropagationFlag = false;
    /**
     * A list of available units with corresponding scaling numbers.
     * @type {object}
     */
    this.units = { MM: "MM", Inches: "Inches", Unitless: "Unitless" };
    /**
     * The key of the currently selected unit.
     * @type {string}
     */
    this.unitsKey;
    /**
     * List of BOM items.
     * @type {array}
     */
    this.BOMlist;

    // Not an array until the design is computed: saving then leaves the BOM
    // file on GitHub alone
    this.compiledBom = {};

    /**
     * Compiled README content from child atoms.
     * @type {array}
     */
    this.compiledReadme = [];

    this.partToExport = null;

    /**
     * List of all available tags in project.
     * @type {array}
     */
    this.projectAvailableTags = [];

    this.addAllIOs([
      { name: "geometry or number", valueType: "geometry", type: "output" },
    ]);

    this.setValues(values);

    this.color;
  }

  // Returns a tuple of [READY_child_count, total_child_count]
  // Always computes total recursively to ensure progress bar never goes backwards
  getCompletionTuple() {
    // This walks every nested molecule, and it runs for every molecule node on
    // every canvas frame plus every progress refresh. The result only changes
    // when some entity's status changes (tracked by statusEpoch) or when atoms
    // are added or removed here, so cache it against both.
    const epoch = ObservableEntity.statusEpoch;
    const nodeCount = this.nodesOnTheScreen.length;
    const cached = this._completionCache;
    if (
      cached &&
      cached.epoch === epoch &&
      cached.nodeCount === nodeCount &&
      cached.status === this.status
    ) {
      return cached.tuple;
    }
    const tuple = this._computeCompletionTuple();
    this._completionCache = { epoch, nodeCount, status: this.status, tuple };
    return tuple;
  }

  _computeCompletionTuple() {
    let totalCount = 0;
    let readyCount = 0;

    this.nodesOnTheScreen.forEach((atom) => {
      const status = atom.getState().status;
      if (status === Status.DISABLED) {
        // Skip disabled children entirely (and their subtrees)
        return;
      }

      if (atom.atomType === "Molecule" || atom.atomType === "GitHubMolecule") {
        // Recurse into nested molecules to get consistent totals
        const [ready, total] = atom.getCompletionTuple();
        totalCount += total;
        readyCount += ready;
      } else {
        // Non-molecule atom counts as 1
        totalCount += 1;
        if (status === Status.READY) {
          readyCount += 1;
        }
      }
    });

    if (totalCount === 0) {
      return [1, 1]; // be nice about division by 0
    }

    if (this.status == Status.READY) {
      // If this atom is ready, skip to progress 100%
      return [totalCount, totalCount];
    }

    return [readyCount, totalCount];
  }

  /**
   * Add the center dot to the molecule
   */
  draw() {
    super.draw(); //Super call to draw the rest

    //draw the circle in the middle
    GlobalVariables.c.beginPath();
    GlobalVariables.c.fillStyle = this.centerColor;
    GlobalVariables.c.moveTo(
      GlobalVariables.widthToPixels(this.x),
      GlobalVariables.heightToPixels(this.y),
    );

    const [ready, total] = this.getCompletionTuple();

    GlobalVariables.c.arc(
      GlobalVariables.widthToPixels(this.x),
      GlobalVariables.heightToPixels(this.y),
      GlobalVariables.widthToPixels(this.radius) / 2,
      0,
      (ready / total) * Math.PI * 2,
      false,
    );
    GlobalVariables.c.closePath();
    GlobalVariables.c.fill();
  }

  /** Also reports broken geometry from anything inside this molecule. */
  geometryWarning() {
    const own = super.geometryWarning();
    if (own) return own;
    const inner = this.nodesOnTheScreen.find((node) => node.geometryWarning());
    return inner
      ? `Broken geometry inside "${inner.name}". Open this molecule and hover the orange atom to see what's wrong.`
      : null;
  }

  /**
   * @param {Function} setInputChanged - Rebuilds the panel
   * @param {object} [_octokit] - Unused here; passed by the panel
   * @param {Array} [_userScopes] - Unused here; passed by the panel
   * @param {object} [forkPanel] - For a forked project's top molecule: how it
   *   compares with its parent and what Sync and Open pull request do (see
   *   useForkStatus). Left out where those rows shouldn't show.
   */
  createInputParams(setInputChanged, _octokit, _userScopes, forkPanel) {
    let inputParams = { ...super.createInputParams(setInputChanged) };

    // The project's own name is the panel's title, and can't be changed here
    if (!this.topLevel) {
      inputParams["molecule name" + this.uniqueID] = {
        type: "string",
        value: this.name,
        label: "Molecule Name",
        disabled: this.atomType === "GitHubMolecule",
        onChange: (value) => {
          this.name = value;
        },
      };
    }
    if (GlobalVariables.currentAWSnode.parentRepo != null && this.topLevel) {
      // No "last reloaded" date here: the fork status (commits behind and
      // ahead of the parent) says whether a reload or sync is needed
      inputParams["Reload from Github"] = {
        type: "button",
        label: "Reload from Github",
        disabled: Boolean(forkPanel?.busy),
        onClick: () => {
          // Where the user can push to the fork, reset it to its parent on
          // GitHub (after asking), so the fork really matches it: copying the
          // parent's project in and saving it left the fork's history behind.
          if (forkPanel?.status?.canPush) {
            forkPanel.onReset();
            return;
          }
          // Rebuild the panel and recheck the status once reloaded
          this.reloadFork().then(() => {
            setInputChanged?.(Date.now());
            forkPanel?.refresh();
          });
        },
      };
      if (forkPanel) {
        Object.assign(inputParams, this.createForkStatusParams(forkPanel));
      }
    }
    return inputParams;
  }

  /**
   * The row showing how a fork compares with its parent, with Sync and Open
   * pull request buttons while they apply (see ForkStatusRow).
   */
  createForkStatusParams({ status, error, busy, onSync, onOpenPullRequest }) {
    return {
      "Fork Status": {
        type: "forkStatus",
        label: "Compared With Parent",
        parentName: status ? `${status.parentOwner}/${status.parentRepo}` : "",
        status,
        error,
        busy,
        onSync,
        onOpenPullRequest,
      },
    };
  }

  previewHandler(atom) {
    // Track preview state on the atom
    if (!atom._isPreviewing) {
      // Only one atom is previewed at a time; previewing this one replaces the
      // previous preview, so clear that atom's flag. Otherwise its next click
      // would restore the full model instead of previewing it.
      const replacePreview = () => {
        if (this._previewingAtom && this._previewingAtom !== atom) {
          this._previewingAtom._isPreviewing = false;
        }
        this._previewingAtom = atom;
        atom._isPreviewing = true;
      };
      // Handle Gcode atoms
      if (atom.atomType === "Gcode") {
        if (atom.gcodeString) {
          atom.sendToRender();
          replacePreview();
        } else {
          console.error("G-code is not available yet");
          const event = new CustomEvent("user-notification", {
            detail: { message: "G-code is not available yet" },
          });
          window.dispatchEvent(event);
          return;
        }
      }
      // Handle Export atoms
      else if (atom.atomType === "Export") {
        if (atom.value) {
          atom.sendToRender();
          replacePreview();
        } else {
          console.error("Export is not ready yet");
          const event = new CustomEvent("user-notification", {
            detail: { message: "Export is not ready yet" },
          });
          window.dispatchEvent(event);
          return;
        }
      }
    } else {
      // Send the top-level molecule to render and reset preview state
      if (
        GlobalVariables.topLevelMolecule &&
        typeof GlobalVariables.topLevelMolecule.sendToRender === "function"
      ) {
        GlobalVariables.topLevelMolecule.sendToRender();
      }
      atom._isPreviewing = false;
    }
    window.dispatchEvent(new CustomEvent("file-preview-changed"));
  }

  /** The Export or Gcode atom the 3D view shows instead of the model, if any. */
  previewedFile() {
    return this._previewingAtom?._isPreviewing ? this._previewingAtom : null;
  }

  /**
   * Recursively search for all Export and GCode atoms in this molecule and nested molecules
   * @param {array} exportList - Accumulator for export atoms
   * @param {array} gcodeList - Accumulator for gcode atoms
   */
  collectExportAndGcodeAtoms(exportList = [], gcodeList = []) {
    // Search current level
    this.nodesOnTheScreen.forEach((node) => {
      if (node.atomType === "Export") {
        exportList.push(node);
      } else if (node.atomType === "Gcode") {
        gcodeList.push(node);
      }
      // Recursively search inside nested molecules
      else if (
        node.atomType === "Molecule" &&
        node.collectExportAndGcodeAtoms
      ) {
        node.collectExportAndGcodeAtoms(exportList, gcodeList);
      }
    });

    return { exportList, gcodeList };
  }

  /** Go back to the model when a file is previewed. */
  stopPreview() {
    const atom = this.previewedFile();
    if (!atom) return;
    if (GlobalVariables.topLevelMolecule === this) this.previewHandler(atom);
    else atom._isPreviewing = false; // another project was opened
  }

  /** Show a file in the 3D view, or the model if it is already shown. */
  previewFile(atom, sheet) {
    const other = sheet !== undefined && sheet !== atom.previewSheet;
    if (other) atom.selectPreviewSheet(sheet);
    if (!other || !atom._isPreviewing) this.previewHandler(atom);
  }

  /**
   * The files to download, each atom's with the section of the parts list they
   * belong in.
   * @param {function} setInputChanged - Rebuilds the panel
   * @param {Set<string>} listed - The sections the list has
   * @returns {Array<{section: string|null, rows: object}>} null for a file of
   *   no one section
   */
  downloads(setInputChanged, listed) {
    const { exportList, gcodeList } = this.collectExportAndGcodeAtoms();
    return [...gcodeList, ...exportList].map((atom) => {
      atom.setInputChanged = setInputChanged;
      const picked = sectionPickedFor(atom);
      const section = listed.has(picked) ? picked : null;
      return {
        section,
        rows: atom.createDownloadRows(
          setInputChanged,
          (sheet) => this.previewFile(atom, sheet),
          !section,
        ),
      };
    });
  }

  /**
   * Run mode's "Make it": the parts list with each material's files in its
   * section, then any other files, and how to put it together.
   * @param {function} setInputChanged - Rebuilds the panel
   * @param {{isOwner?: boolean, readme?: string}} [options] - The owner also
   *   sees what is missing, which only they can fix
   */
  createMakeParams(setInputChanged, { isOwner = false, readme = "" } = {}) {
    const inSection = (rows) =>
      Object.fromEntries(
        Object.entries(rows).map(([key, row]) => [
          key,
          { ...row, inSection: true },
        ]),
      );
    const listed = new Set(
      partSections(this.partsList()).map(({ title }) => title),
    );
    const files = {};
    const otherFiles = {};
    this.downloads(setInputChanged, listed).forEach(({ section, rows }) => {
      const group = section ? (files[section] ??= {}) : otherFiles;
      Object.assign(group, inSection(rows));
    });

    const params = this.createBom(setInputChanged, {
      warnings: isOwner,
      afterParts: ({ title, madeBy }) => {
        if (files[title]) return files[title];
        if (!isOwner || madeBy === "Buy" || !this.fabrication) return {};
        return {
          [`${title} no file`]: {
            type: "note",
            inSection: true,
            value: "Visitors get no file for these. Add one in Fabrication.",
          },
        };
      },
      afterSections: Object.keys(otherFiles).length
        ? {
            "Other files": {
              type: "heading",
              label: listed.size ? "Other files" : "Files",
            },
            ...otherFiles,
          }
        : {},
    });
    if (!Object.keys(params).length) {
      params["Nothing to make"] = {
        type: "note",
        value: "This project has no parts list or files yet.",
      };
    }
    if (readme) {
      params["Put it together"] = { type: "heading", label: "Put it together" };
      params["Readme"] = {
        type: "markdown",
        value: readme,
        inSection: true,
        maxHeight: "none", // the panel scrolls instead
      };
    }
    return params;
  }

  async reloadFork() {
    const octokit =
      getSignedInOctokit() ??
      new Octokit({
        headers: { "X-GitHub-Api-Version": "2022-11-28" },
      });
    // Ask GitHub which repository this project was forked from. The index's
    // parentRepo field can be written by anyone, so it only decides whether
    // the button is shown, never where the replacement project comes from.
    const { owner, repoName } = GlobalVariables.currentAWSnode;
    const { data: repoData } = await octokit.request(
      "GET /repos/{owner}/{repo}",
      { owner, repo: repoName },
    );
    const parent = repoData.parent;
    if (!parent) {
      console.warn(
        `${owner}/${repoName} is not a fork on GitHub; nothing to reload.`,
      );
      return;
    }
    return this.replaceProjectFromGithub(octokit, {
      owner: parent.owner.login,
      repo: parent.name,
    });
  }

  /**
   * Replaces the open project with the project.abundance in a GitHub repo.
   * @param {object} octokit - Octokit instance to read the repo with
   * @param {object} source - owner, repo and optionally ref (a commit or branch)
   */
  async replaceProjectFromGithub(octokit, { owner, repo, ref }) {
    // Download and parse the new project before touching the open one, so a
    // failed download (large projects take a second request) leaves the
    // current project on screen instead of an empty canvas.
    const response = await octokit.rest.repos.getContent({
      owner,
      repo,
      path: "project.abundance",
      ...(ref ? { ref } : {}),
    });
    const rawFileContent = await fetchGitHubFileContent(response.data, {
      octokit,
    });
    const rawFile = await this.asyncJsonParse(rawFileContent);

    // Set loading flag before clearing atoms to prevent saves during the clear+reload window
    GlobalVariables.projectIsLoading = true;
    try {
      // Clear the nodesOnTheScreen array before deserialization to avoid
      // doubling. deleteNode removes the atom from this array, so loop over a
      // copy, or every other atom would be skipped.
      [...GlobalVariables.topLevelMolecule.nodesOnTheScreen].forEach((atom) => {
        atom.deleteNode();
      });
      GlobalVariables.topLevelMolecule.nodesOnTheScreen = [];
      // Reset ID counter to avoid collisions with existing IDs
      GlobalVariables.resetIdCounter(rawFile);
      // Older file versions are deserialized the same way, as on page load
      await GlobalVariables.topLevelMolecule.deserialize(rawFile, {
        lastReloadedFromGithubAt: Date.now(),
      });
      GlobalVariables.currentMolecule.selected = true;
    } finally {
      // Ensure flag is cleared even if deserialize fails
      // (deserialize's own .finally() also clears the flag when it runs)
      GlobalVariables.projectIsLoading = false;
    }
  }

  asyncJsonParse(str) {
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        try {
          resolve(JSON.parse(str));
        } catch (e) {
          reject(e);
        }
      }, 0); // Defer to next tick
    });
  }

  /**
   * Computes and returns an array of BOMEntry objects after looking at the tags of a geometry.*/
  async extractBomTags() {
    return extractBomList(this.value);
  }

  /**
   * Set the atom's response to a mouse click up. If the atom is moving this makes it stop moving.
   * @param {number} x - The X coordinate of the click
   * @param {number} y - The Y coordinate of the click
   */
  clickUp(x, y) {
    super.clickUp(x, y);
    GlobalVariables.currentMolecule.nodesOnTheScreen.forEach((atom) => {
      atom.isMoving = false;
    });
  }

  /**
   * Delineates bounds for selection box.
   */
  selectBox(x, y, xEnd, yEnd) {
    let xIn = Math.min(x, xEnd);
    let xOut = Math.max(x, xEnd);
    let yIn = Math.min(y, yEnd);
    let yOut = Math.max(y, yEnd);
    let xInPixels = GlobalVariables.widthToPixels(this.x);
    let yInPixels = GlobalVariables.heightToPixels(this.y);
    if (xInPixels >= xIn && xInPixels <= xOut) {
      if (yInPixels >= yIn && yInPixels <= yOut) {
        //this.isMoving = true
        this.selected = true;
      }
    }
  }

  /**
   * Handle double clicks by replacing the molecule currently on the screen with this one, esentially diving into it.
   * @param {number} x - The x coordinate of the click
   * @param {number} y - The y coordinate of the click
   *
   */
  doubleClick(x, y) {
    //returns true if something was done with the click
    x = GlobalVariables.pixelsToWidth(x);
    y = GlobalVariables.pixelsToHeight(y);

    var clickProcessed = false;

    var distFromClick = GlobalVariables.distBetweenPoints(x, this.x, y, this.y);

    if (distFromClick < this.radius * 2) {
      GlobalVariables.resetView();
      GlobalVariables.currentMolecule = this; //set this to be the currently displayed molecule
      this.enableAllChildren();

      /**
       * Deselects Atom
       * @type {boolean}
       */
      this.selected = false;
      clickProcessed = true;

      // update to the new current molecule's background mesh
      this.getOutputAtom()?.sendToRender();
    }

    return clickProcessed;
  }

  /**
   * Enables all child nodes in this molecule. Should be called for the currentMolecule
   * so onscreen nodes are always computed
   */
  enableAllChildren() {
    this.nodesOnTheScreen.forEach((atom) => {
      if (atom.status === Status.DISABLED && !isUselessDownload(atom)) {
        atom.enable();
      }
    });
  }

  /**
   * Enables child atoms in dependency order to ensure proper propagation chains.
   * Phase 1: Enable Input atoms first (they have no upstream connector dependencies)
   * Phase 2: Enable other atoms via recursive connector chain enabling
   *
   * This ensures:
   * - Input atoms become READY and can propagate variable references
   * - Other atoms can recursively enable through their connectors
   * - Dependency ordering emerges naturally from connector topology
   */
  enableAllChildrenInOrder() {
    // Phase 1: Enable Input atoms first (no upstream dependencies)
    this.nodesOnTheScreen.forEach((atom) => {
      if (atom.atomType === "Input" && atom.status === Status.DISABLED) {
        atom.enable();
      }
    });

    // Phase 2: Enable other atoms (recursively enable through connectors)
    this.nodesOnTheScreen.forEach((atom) => {
      if (atom.atomType !== "Input" && atom.status === Status.DISABLED) {
        atom.enable();
      }
    });
  }

  /**
   * Pushes serialized atoms into array if selected
   */
  copy() {
    this.nodesOnTheScreen.forEach((atom) => {
      if (atom.selected) {
        GlobalVariables.atomsSelected.push(
          atom.serialize({ x: 0.05, y: 0.05 }),
        );
      }
    });
  }

  /**
   * Enhanced copy that includes internal connectors between selected atoms
   */
  copyWithConnectors() {
    const selectedAtoms = [];
    const selectedAtomIDs = new Set();
    const internalConnectors = [];

    // First pass: collect selected atoms and their IDs. A molecule has one
    // Output, which stays where it is.
    this.nodesOnTheScreen.forEach((atom) => {
      if (atom.selected && atom.atomType !== "Output") {
        selectedAtoms.push(atom.serialize({ x: 0.05, y: 0.05 }));
        selectedAtomIDs.add(atom.uniqueID);
      }
    });

    // Early return if no atoms selected
    if (selectedAtoms.length === 0) {
      return;
    }

    // Second pass: collect connectors for selected atoms
    this.nodesOnTheScreen.forEach((atom) => {
      // Check all connectors for this atom's output (outbound)
      if (atom.output && atom.output.connectors) {
        atom.output.connectors.forEach((connector) => {
          const ap1ID = connector.attachmentPoint1?.parentMolecule?.uniqueID;
          const ap2ID = connector.attachmentPoint2?.parentMolecule?.uniqueID;
          const ap1Selected = selectedAtomIDs.has(ap1ID);
          const ap2Selected = selectedAtomIDs.has(ap2ID);
          // Include if both ends are selected, or if the input is a selected atom (inbound)
          if ((ap1Selected && ap2Selected) || ap2Selected) {
            internalConnectors.push(connector.serialize());
          }
        });
      }
    });

    // Store in a structured format that includes both atoms and connectors
    GlobalVariables.atomsSelected = selectedAtoms;
    GlobalVariables.connectorsSelected = internalConnectors;
  }

  /**
   * Place copies of atoms in this molecule, with their connections
   * @param {object} data - What was copied, as allAtoms and allConnectors. Its IDs are replaced.
   */
  async placeCopies(data) {
    this.remapIDs(data);
    await Promise.all(
      data.allAtoms.map((atom) => this.placeAtom(atom, true, undefined, true)),
    );
    data.allConnectors?.forEach((connector) =>
      this.placeConnector(connector, true),
    );
    // Enabled before it's connected, an Assembly or Fusion would delete all its
    // inputs but the first
    this.enableAllChildrenInOrder();
  }

  /**
   * Move selected atoms with their internal connectors into a new or existing molecule
   * @param {object} targetMolecule - The molecule to move atoms into (optional, creates new if not provided)
   */
  moveSelectedAtomsToMolecule(targetMolecule = null) {
    // Check if any atoms are selected
    const selectedCount = this.nodesOnTheScreen.filter(
      (atom) => atom.selected,
    ).length;
    if (selectedCount === 0) {
      return null;
    }

    // Copy atoms and connectors
    this.copyWithConnectors();

    if (GlobalVariables.atomsSelected.length === 0) {
      console.warn("No atoms could be copied for moving");
      return null;
    }

    // Create new molecule if not provided
    if (!targetMolecule) {
      // Calculate center position of selected atoms
      let avgX = 0,
        avgY = 0;
      GlobalVariables.atomsSelected.forEach((atom) => {
        avgX += atom.x;
        avgY += atom.y;
      });
      avgX /= GlobalVariables.atomsSelected.length;
      avgY /= GlobalVariables.atomsSelected.length;

      // Create new molecule
      const newMoleculeObj = {
        parentMolecule: this,
        x: avgX,
        y: avgY,
        parent: this,
        atomType: "Molecule",
        uniqueID: GlobalVariables.generateUniqueID(),
        name: "New Molecule",
      };

      // Place the new molecule
      this.placeAtom(newMoleculeObj, true)
        .then(() => {
          // Find the newly created molecule
          targetMolecule = this.nodesOnTheScreen.find(
            (atom) => atom.uniqueID === newMoleculeObj.uniqueID,
          );

          if (targetMolecule) {
            this.completeAtomMove(targetMolecule);
          } else {
            console.error("Failed to create target molecule");
          }
        })
        .catch((error) => {
          console.error("Error creating target molecule:", error);
        });
    } else {
      this.completeAtomMove(targetMolecule);
    }

    return targetMolecule;
  }

  /**
   * Complete the atom move operation by placing atoms and connectors in target molecule
   * @param {object} targetMolecule - The target molecule to place atoms into
   */
  completeAtomMove(targetMolecule) {
    // Remove copied atoms from current molecule, excluding the target molecule
    const copiedIDs = GlobalVariables.atomsSelected.map((a) => a.uniqueID);
    const atomsToRemove = this.nodesOnTheScreen.filter(
      (atom) => copiedIDs.includes(atom.uniqueID) && atom !== targetMolecule,
    );

    // Undo puts them back, with their connections
    const connectors = new Set(
      atomsToRemove.flatMap((atom) =>
        [...atom.inputs, atom.output].flatMap((ap) => ap?.connectors ?? []),
      ),
    );
    GlobalVariables.pushUndoCommand(
      new DeleteAtomsCommand(
        atomsToRemove.map((atom) => atom.serialize()),
        [...connectors].map((connector) => connector.serialize()),
        this,
      ),
    );

    // Delete atoms from current molecule (this also removes their connectors)
    atomsToRemove.forEach((atom) => {
      atom.deleteNode();
    });

    // Find the rightmost atom BEFORE moving (while positions are available)
    const rightmostAtomID = this.findRightmostAtomID(
      GlobalVariables.atomsSelected,
    );

    // Create structured data for the target molecule
    const moleculeData = {
      allAtoms: GlobalVariables.atomsSelected,
      allConnectors: GlobalVariables.connectorsSelected || [],
      fileTypeVersion: 1,
      rightmostAtomID, // Pass the rightmost atom ID to connect after moving
    };

    // Place atoms and connectors in target molecule
    targetMolecule
      .placeCopies(moleculeData)
      .then(() => {
        // Connect the rightmost atom (identified before moving) to the output
        targetMolecule.connectAtomByIDToOutput(moleculeData.rightmostAtomID);
      })
      .catch((error) => {
        console.warn("Error placing atoms or connectors:", error);
      });

    // Clear selection
    GlobalVariables.atomsSelected = [];
    GlobalVariables.connectorsSelected = [];
  }

  deleteAllAtoms() {
    // Remove all atoms from the molecule
    if (Array.isArray(this.nodesOnTheScreen)) {
      this.nodesOnTheScreen.length = 0;
    }
    // Optionally, clear any other related state or references here
  }

  /**
   * Performs undo operation with improved reliability and operation type awareness
   */
  async undo() {
    if (GlobalVariables.undoCommandStack.length === 0) {
      return null;
    }

    const command = GlobalVariables.undoCommandStack.pop();

    try {
      await command.undo();

      // Ensure current molecule is selected
      if (GlobalVariables.currentMolecule) {
        GlobalVariables.currentMolecule.selected = true;
      }

      return command;
    } catch (error) {
      console.error("Error during undo operation:", error);
      // If undo fails, we should try to maintain a consistent state
      // The nodes have already been deleted, so we need to handle this gracefully
    }
  }

  /**
   * Unselect this molecule
   */
  deselect() {
    this.selected = false;
  }

  /** The project's Fabrication canvas, once it has been opened. */
  get fabrication() {
    return this.nodesOnTheScreen?.find((atom) => atom.isFabrication);
  }

  compileBom() {
    return compileParts(extractBomList(this.value));
  }

  /**
   * The parts list, with the sizes of the parts to make once measured. Empty
   * until the design is computed.
   */
  partsList() {
    if (!Array.isArray(this.compiledBom)) return [];
    const design =
      this.measuredParts && this.measuredParts.value === this.value
        ? this.measuredParts.items
        : this.compiledBom;
    return withExtras(design, unusedParts(this).extras);
  }

  /**
   * Measure the parts to cut or print: those in the finished design as they
   * came out there, and extras as they are at their tag. This loads each of
   * them, so it runs when the list is shown or downloaded rather than on every
   * recompute.
   * @returns {Promise<import("../js/BOM").BOMEntry[]>} The parts list, with sizes
   */
  async measureParts() {
    const { value } = this;
    const entries = value ? extractBomList(value) : [];
    const measure = (shape) =>
      GlobalVariables.cad.measureParts(shape, this.getContext());
    if (
      entries.some((entry) => entry?.madeBy) &&
      this.measuredParts?.value !== value
    ) {
      const measures = await measure(value);
      // The design may have changed in the meantime
      if (this.value === value) {
        this.measuredParts = { value, items: compileParts(entries, measures) };
      }
    }
    for (const part of unusedParts(this).extras) {
      await part.untilComputed();
      const { value: shape } = part;
      if (
        part.status !== Status.READY ||
        !part.BOMitem.madeBy ||
        part.measured?.value === shape
      ) {
        continue;
      }
      // Its own entry is the last of those on the shape it tagged
      const measures = await measure(shape);
      part.measured = { value: shape, measure: measures[shape.bom.length - 1] };
    }
    return this.partsList();
  }

  formatBom() {
    // format and compile the BOM
    var bomHeader =
      "###### Note: Do not edit this file directly, it is automatically generated from the CAD model \n# Bill Of Materials \n |Part|Number Needed|Price|Source| \n |----|----------|-----|-----|";

    // Made parts are listed without sizes, which are only measured when asked
    // for, so that saving the same design always writes the same file.
    const top = GlobalVariables.topLevelMolecule;
    const items = withExtras(top.compiledBom, unusedParts(top).extras, {
      sizes: false,
    }).map((item) =>
      item.extra
        ? {
            ...item,
            BOMitemName: `${item.BOMitemName} (not shown in the model)`,
          }
        : item,
    );
    const [bomItems, madeItems] = [true, false].map((bought) =>
      items.filter((item) => (madeByOf(item) === "Buy") === bought),
    );
    var bomContent = bomHeader;
    var totalParts = 0;
    var totalCost = 0;
    if (bomItems.length > 0) {
      bomItems.forEach((item) => {
        totalParts += item.numberNeeded;
        totalCost += item.costUSD;
        bomContent =
          bomContent +
          "\n|" +
          item.BOMitemName +
          "|" +
          item.numberNeeded +
          "|$" +
          item.costUSD.toFixed(2) +
          "|" +
          convertLinks(item.source) +
          "|";
      });
    }
    // Round total cost to nearest penny
    totalCost = Math.round(totalCost * 100) / 100;
    bomContent =
      bomContent +
      "\n|" +
      "Total: " +
      "|" +
      totalParts +
      "|$" +
      totalCost.toFixed(2) +
      "|" +
      " " +
      "|";
    if (bomItems.some((item) => affiliateUrl(item.source))) {
      bomContent = bomContent + "\n\n_" + AFFILIATE_DISCLOSURE + "_";
    }
    partSections(madeItems).forEach(({ title, items }) => {
      bomContent += `\n\n## ${title}\n|Part|Number Needed|\n|----|----------|`;
      items.forEach((item) => {
        bomContent += `\n|${item.BOMitemName}|${item.numberNeeded}|`;
      });
    });
    return bomContent;
  }

  /** What may be wrong with a parts list, to show above it. */
  partsListWarnings(items) {
    const unpicked = (this.fabrication?.missingMaterials() ?? []).map(
      ({ madeBy, material }) =>
        material || `parts to ${madeBy.toLowerCase()} with no material`,
    );
    return [
      // Until the design is computed, nothing is known to be missing from it
      this.value ? missingNote(unusedParts(this).missing) : null,
      noMaterialNote(items),
      unpicked.length ? `Not in Fabrication: ${unpicked.join(", ")}` : null,
    ].filter(Boolean);
  }

  /**
   * The rows of the parts list panel.
   * @param {function} setInputChanged - Rebuilds the panel
   * @param {object} [options]
   * @param {boolean} [options.warnings] - Whether to say what may be wrong
   * @param {function} [options.afterParts] - The rows to end a section with
   * @param {object} [options.afterSections] - The rows to put under the list
   */
  createBom(
    setInputChanged,
    { warnings = true, afterParts = () => ({}), afterSections = {} } = {},
  ) {
    this.setInputChanged = setInputChanged;
    let bomParams = {};
    // Show this molecule’s parts list (top-level = full project; nested = local)
    const items = this.partsList();
    if (warnings) {
      this.partsListWarnings(items).forEach((value, i) => {
        bomParams[`Warning ${i}`] = { type: "note", value, warning: true };
      });
    }
    if (items.length > 0) {
      const units = GlobalVariables.topLevelMolecule?.unitsKey;
      partSections(items).forEach((section) => {
        bomParams[section.title] = { type: "heading", label: section.title };
        section.items.forEach((item, i) => {
          const bought = section.madeBy === "Buy";
          bomParams[`${section.title} ${i}`] = {
            type: "part",
            label: item.BOMitemName,
            quantity: item.numberNeeded,
            extra: item.extra,
            value: bought
              ? item.costUSD
                ? formatCost(item.costUSD)
                : ""
              : formatSize(item.size, units),
            sourceLink: (bought && sourceUrl(item.source)) || undefined,
            onHighlight: (on) =>
              on
                ? highlightPart(this, (entry) => isSamePart(entry, item), {
                    extra: item.extra,
                  })
                : clearHighlight(),
          };
        });
        const total = section.items.reduce((sum, i) => sum + i.costUSD, 0);
        if (total) {
          const unpriced = section.items.filter((i) => !i.costUSD).length;
          bomParams["Total"] = {
            type: "part",
            label: "Total",
            value: formatCost(total),
            total: true,
          };
          if (unpriced) {
            bomParams["Unpriced"] = {
              type: "note",
              inSection: true,
              value: `Without ${unpriced} ${unpriced === 1 ? "item that has" : "items that have"} no price yet`,
            };
          }
        }
        Object.assign(bomParams, afterParts(section));
      });
    }
    Object.assign(bomParams, afterSections);
    if (items.length > 0) {
      if (items.some((item) => affiliateUrl(item.source))) {
        bomParams["Affiliate Disclosure"] = {
          type: "note",
          value: AFFILIATE_DISCLOSURE,
        };
      }
      bomParams["Download as PDF"] = {
        type: "button",
        label: "Download as PDF",
        onClick: () => this.downloadBom(),
      };
    }
    return bomParams;
  }

  /**
   * Save the parts list in the side panel as a PDF, with the model as
   * it looks on screen and the input values the list was made with.
   */
  async downloadBom() {
    try {
      const { owner, repoName } = GlobalVariables.currentAWSnode;
      const project = convertToDisplayName(repoName);
      const part = this.topLevel ? null : convertToDisplayName(this.name);
      const settings = this.inputs
        .map((input) => [convertToDisplayName(input.name), input.getValue()])
        .filter(
          ([, value]) =>
            ["number", "string", "boolean"].includes(typeof value) &&
            value !== "",
        );
      const items = await this.measureParts().catch((err) => {
        console.warn("Making the parts list without sizes:", err);
        return this.partsList();
      });
      const pdf = await makeBomPdf({
        name: part ?? project,
        partOf: part && project,
        owner,
        url: `${window.location.origin}/run/${owner}/${repoName}`,
        items,
        settings,
        unitsKey: GlobalVariables.topLevelMolecule.unitsKey,
        picture: GlobalVariables.takeScreenshot?.(920, 690),
      });
      const name = [project, part, "Parts List"].filter(Boolean);
      saveAs(pdf, `${name.join(" - ")}.pdf`);
    } catch (err) {
      console.error("Error making the parts list PDF:", err);
      window.dispatchEvent(
        new CustomEvent("user-notification", {
          detail: { message: "The parts list PDF could not be made." },
        }),
      );
    }
  }

  /**
   * Extract all tags, and the names of the tagged parts, from the molecule's
   * current geometry and cache them in projectAvailableTags.
   * This is called once when the molecule becomes ready to avoid repeated worker calls.
   * @returns {Promise<void>}
   */
  async extractAndCacheTags() {
    try {
      if (this.value) {
        const tags = [];
        walkAssembly(this.value, (leaf) => {
          tags.push(...viewTagsOf(leaf));
        });
        this.projectAvailableTags = [...new Set(tags)];
      }
    } catch (err) {
      console.error("Error extracting tags:", err);
      this.projectAvailableTags = [];
    }
  }

  getOutputAtom() {
    return this.nodesOnTheScreen.find(
      (atom) => atom.atomType === "Output" && atom.parent === this,
    );
  }

  onChildError() {
    this.setError("An error occurred in a child atom.");
  }

  onUpstreamChange() {
    // No-op if this atom is disabled
    if (this.status === Status.DISABLED) {
      return;
    }

    const outputAtom = this.getOutputAtom();

    // Only the atoms the output needs are computed (see js/demand.js): the
    // output atom switches on what it uses, wired in or by name, and that in
    // turn what it uses. The output atom's news comes back here.
    if (outputAtom?.status === Status.DISABLED) {
      outputAtom.enable();
      return;
    }

    // If there's an upstream error in this context (ie the inputs to this molecule have an error),
    // Set upstream error status to indicate that the issue is not within this molecule.
    // An input that the output turned out not to need makes no difference.
    const hasErrorInputs = this.inputs.some((input) => {
      return (
        input.status === Status.ERROR || input.status === Status.UPSTREAM_ERROR
      );
    });

    if (hasErrorInputs && outputAtom?.status !== Status.READY) {
      this.setUpstreamError();
      return;
    }

    if (outputAtom) {
      const outputState = outputAtom.getState();
      if (outputState.status == Status.READY) {
        this.nonReplicadGeom = outputAtom.nonReplicadGeom;
        this.onOutputReady(outputState.value);
      } else {
        if (
          outputAtom.status == Status.UPSTREAM_ERROR ||
          outputAtom.status == Status.ERROR
        ) {
          // An internal terminal error is DEFINITIVE and must be surfaced
          // regardless of whether this molecule's own inputs have all settled.
          //
          // Checking this before the inputs-ready gate is essential: if the
          // molecule's inputs were not all ready at the instant the internal
          // error propagated to the output atom, the old code fell through to
          // `setWaiting()` below and discarded the error. A later input-ready
          // notification could then be missed/coalesced, leaving the molecule
          // stuck "waiting" forever while its output atom stays terminally
          // errored (worker idle, project never finishes loading).
          //
          // This is safe for healthy molecules: an errored output atom only
          // arises from a genuine internal ERROR (an unready molecule input
          // yields WAITING internally, not ERROR), and an errored molecule
          // input is already handled by the hasErrorInputs check above.
          this.onChildError();
        } else if (this.inputs.every((input) => input.status == Status.READY)) {
          // All inputs are ready but our output isn't yet.
          if (outputAtom.inputs[0]?.connectors.length == 0) {
            this.setWaiting(); // No connectors to our internal output means we're in a freshly initialized state.;
          } else {
            this.setProcessing();
          }
        } else {
          // Else set status to waiting since some of our inputs are not ready.
          this.setWaiting();
        }
        // Notify UI of status change to waiting
        if (this.onStatusChange) this.onStatusChange(this.getState().status);
      }
    } else {
      console.trace("Undefined output atom in onUpstreamChange");
      this.setError("got callback with undefined output atom");
    }
  }

  /**
   * Called when the internal output atom is ready. Subclasses override this
   * to transform the value before it becomes this molecule's output.
   * @param {object} value - The output atom's value
   */
  onOutputReady(value) {
    this.setOutputValue(value);
  }

  /**
   * Make value this molecule's output, then recompile the BOM, README, and tags.
   * @param {object} value - The molecule's output value
   */
  setOutputValue(value) {
    this.setReady(value);
    this.compiledBom = this.compileBom();
    this.fabrication?.partsChanged();
    if (this.setInputChanged) {
      this.setInputChanged(this.compiledBom);
    }
    // Compile README as well
    this.requestReadme()
      .then((readme) => {
        this.compiledReadme = readme;
        // Note: setInputChanged is not called for README as it's only used for BOM updates
      })
      .catch((err) => {
        console.warn("Error loading README:", err);
      });
    // Extract and cache tags once when molecule becomes ready
    this.extractAndCacheTags().catch((err) => {
      console.error("Error in extractAndCacheTags:", err);
    });
  }

  /**
   * Handle input value changes at the molecule level.
   * Called when a molecule's input atom changes value.
   * Propagates changes to child atoms that depend on that input (e.g., Equation, Code atoms).
   * This handles atoms whose variables include molecule-level inputs — whether they have zero
   * atom-level inputs OR a mix of atom-level and molecule-level inputs.
   * Also recursively propagates into nested child molecules so equations inside them receive updates.
   * @param {string} inputName - The name of the input that changed
   */
  propagateInputChange(inputName) {
    this.nodesOnTheScreen.forEach((atom) => {
      // Recursively propagate to child molecules so nested equations using ancestor inputs are also triggered
      if (
        (atom.atomType === "Molecule" || atom.atomType === "GitHubMolecule") &&
        typeof atom.propagateInputChange === "function"
      ) {
        atom.propagateInputChange(inputName);
      }

      // For Equation atoms: trigger if the equation uses the changed molecule-level input
      // AND that input is not already provided via an atom-level connector (which handles its own propagation).
      if (atom.atomType === "Equation") {
        const equationVariables = atom._extractVariablesFromEquation();
        if (
          equationVariables.includes(inputName) &&
          !atom.inputs.some(
            (input) => input.name === inputName && input.connectors.length > 0,
          ) &&
          atom.isEnabled()
        ) {
          atom.onUpstreamChange();
        }
      }
    });
  }

  propagateChange() {
    if (this == GlobalVariables.currentMolecule && !this.passingOn) {
      // This is the output of the currently focused molecule
      // don't dispatch changes upstream because those entities aren't
      // shown. They hear of it when the editor leaves this molecule, or when
      // an agent works on the project (see passOnHeldChange).
      this.selfSubscriber();
      return;
    }
    // What the atoms using this molecule last heard
    this.told = { status: this.status, value: this.value };
    super.propagateChange();
  }

  /**
   * Whether the atoms using this molecule haven't heard its current status
   * or result: it changed while it was open in the editor (see
   * propagateChange).
   * @returns {boolean}
   */
  hasHeldChange() {
    if (!this.parent || this.status === Status.DISABLED) return false;
    return (
      !this.told ||
      this.told.status !== this.status ||
      this.told.value !== this.value
    );
  }

  /**
   * Tell the atoms using this molecule what changed while it was open in the
   * editor, so they compute with its current result. Called when the editor
   * leaves it, and before an agent reads or waits on the project.
   * @returns {boolean} Whether there was a change to pass on
   */
  passOnHeldChange() {
    if (!this.hasHeldChange()) return false;
    const { status, value } = this;
    this.passingOn = true;
    try {
      if (status === Status.READY) {
        // Everything using this waits first, so an atom it reaches by two
        // paths computes once, with both changed (as setStatus does for a
        // new result)
        this.setWaiting();
        this.setReady(value);
      } else {
        this.propagateChange(); // It failed, or is still computing
      }
    } finally {
      this.passingOn = false;
    }
    return true;
  }

  changeUnits(newUnitsIndex) {
    this.unitsIndex = newUnitsIndex;
  }

  /**
   * Replace the currently displayed molecule with the parent of this molecule...moves the user up one level.
   */
  goToParentMolecule() {
    //Go to the parent molecule if there is one
    if (!GlobalVariables.currentMolecule.topLevel) {
      GlobalVariables.currentMolecule.nodesOnTheScreen.forEach((atom) => {
        atom.selected = false;
      });
      GlobalVariables.resetView();
      GlobalVariables.currentMolecule = GlobalVariables.currentMolecule.parent; //set parent this to be the currently displayed molecule
      GlobalVariables.currentMolecule.enableAllChildren();

      // What uses this molecule is shown now: tell it what changed in here.
      // Nothing recomputes if nothing changed, or an agent passed it on.
      this.passOnHeldChange();

      // What the molecule left behind has inside that nothing else needs
      // stops computing until it's opened again (see js/demand.js)
      deferUnneeded();

      this.selected = true;
      this.sendToRender();
      GlobalVariables.currentMolecule.getOutputAtom()?.sendToRender();
    }
  }

  async generateProjectThumbnail() {
    //Generate a thumbnail for the project
    return GlobalVariables.cad
      .generateDisplayMesh(
        GlobalVariables.topLevelMolecule.value,
        GlobalVariables.topLevelMolecule.getContext(),
      )
      .then((m) => {
        return m;
      });
  }

  /**
   * Check to see if any of this molecules children have contributions to make to the README file. Children closer to the top left will be applied first. TODO: No contribution should be made if it's just a title.
   */
  async requestReadme() {
    var sortableAtomsList = this.nodesOnTheScreen;
    sortableAtomsList = sortableAtomsList
      .filter(
        (atom) => atom.atomType == "Molecule" || atom.atomType == "Readme",
      )
      .sort(function (a, b) {
        return (
          GlobalVariables.distBetweenPoints(a.x, 0, a.y, 0) -
          GlobalVariables.distBetweenPoints(b.x, 0, b.y, 0)
        );
      });
    const promiseArray = sortableAtomsList.map((atom) => {
      return atom.requestReadme();
    });
    let finalReadMe = [];

    await Promise.all(promiseArray).then((values) => {
      values.forEach((value) => {
        // Skip undefined or null values
        if (!value) {
          return;
        }
        let text;
        if (value instanceof Array) {
          value.forEach((arrayItem) => {
            text = arrayItem.readMeText;
            finalReadMe.push({
              uniqueID: arrayItem.uniqueID,
              readMeText: text,
              svg: arrayItem.svg,
            });
          });
        } else {
          text = value.readMeText;
          if (value.svg) {
            // Generate a simple hash from the SVG content for cache-busting
            // This ensures the image URL changes when the SVG content changes
            const svgHash = value.svg
              .split("")
              .reduce((hash, char) => {
                const charCode = char.charCodeAt(0);
                return ((hash << 5) - hash + charCode) | 0;
              }, 0)
              .toString(36)
              .replace("-", "n"); // Replace negative sign with 'n'

            text = text.concat(
              " \n\n![readme](/readme" +
                value.uniqueID +
                ".svg?v=" +
                svgHash +
                ")\n\n",
            );
          }
          finalReadMe.push({
            uniqueID: value.uniqueID,
            readMeText: text,
            svg: value.svg,
          });
        }
      });
    });

    // Add heading for this molecule if there are any readme contributions
    // Skip heading for top-level molecule as project name is already added as H1
    if (finalReadMe.length > 0 && !this.topLevel) {
      // Insert heading at the beginning
      finalReadMe.unshift({
        uniqueID: this.uniqueID + "-heading",
        readMeText: `### ${this.name}`,
        svg: null,
      });
    }

    return finalReadMe;
  }

  /**
   * Generates and returns a object representation of this molecule and all of its children.
   */
  serialize(offset = { x: 0, y: 0 }) {
    var allAtoms = []; //An array of all the atoms contained in this molecule
    var allConnectors = []; //An array of all the connectors contained in this molecule

    this.nodesOnTheScreen.forEach((atom) => {
      //Store a representation of the atom
      allAtoms.push(atom.serialize());
      //Store a representation of the atom's connectors
      if (atom.output) {
        atom.output.connectors.forEach((connector) => {
          allConnectors.push(connector.serialize());
        });
      }
    });

    // Atoms this version can't create go back as they were
    allAtoms.push(...this.unknownAtoms);
    allConnectors.push(...this.unknownConnectors);

    var thisAsObject = super.serialize(offset); //Do the atom serialization to create an object, then add all the bits of this one to it
    thisAsObject.topLevel = this.topLevel;

    // Sort atoms by uniqueID for deterministic serialization (improves Git mergeability)
    // This ensures that load → save produces identical output, preventing false conflict markers
    allAtoms.sort((a, b) =>
      String(a.uniqueID || "").localeCompare(String(b.uniqueID || "")),
    );
    thisAsObject.allAtoms = allAtoms;

    // Sort connectors for consistent ordering. Connectors have no uniqueID, but
    // the source atom, target atom, and target input name identify each one.
    // Without this the order follows the in-memory atom order, which varies
    // between loads and makes noisy diffs.
    const connectorKey = (c) => [c.ap1ID, c.ap2ID, c.ap2Name].map(String);
    thisAsObject.allConnectors = allConnectors
      .filter((c) => c != null)
      .sort((a, b) => {
        const keyA = connectorKey(a);
        const keyB = connectorKey(b);
        for (let i = 0; i < keyA.length; i++) {
          if (keyA[i] !== keyB[i]) return keyA[i] < keyB[i] ? -1 : 1;
        }
        return 0;
      });

    // Check if there are Input atoms whose values aren't in ioValues
    // This handles cases where Input atoms exist but their attachment points weren't added to this.inputs
    const inputAtoms = this.nodesOnTheScreen.filter(
      (atom) => atom.atomType === "Input",
    );
    if (inputAtoms.length > 0) {
      // Get existing ioValues or create empty array
      const existingIoValues = thisAsObject.ioValues || [];
      const existingNames = new Set(existingIoValues.map((io) => io.name));

      const additionalIoValues = [];

      inputAtoms.forEach((inputAtom) => {
        // Skip if this input is already in ioValues
        if (existingNames.has(inputAtom.name)) {
          return;
        }

        // Get the value from the Input atom's parentAP if it exists
        const value = inputAtom.parentAP
          ? inputAtom.parentAP.getValue()
          : inputAtom.value;

        // Only save if value is a number or string
        // Don't check valueType - just check the actual value type
        // This allows Input atoms with type="geometry" to save number/string values
        if (typeof value !== "number" && typeof value !== "string") {
          return;
        }

        // Skip large strings
        if (
          typeof value === "string" &&
          value.length > MAX_SAVED_VALUE_LENGTH
        ) {
          noteDroppedValue(this.name, inputAtom.name, value.length);
          return;
        }

        // Skip undefined and null values
        if (value !== undefined && value !== null) {
          additionalIoValues.push({
            name: inputAtom.name,
            ioValue: value,
          });
        }
      });

      // Merge additional ioValues with existing ones
      if (additionalIoValues.length > 0) {
        thisAsObject.ioValues = [...existingIoValues, ...additionalIoValues];
      }
    }

    // Only include parentRepo if it exists
    if (this.parentRepo) {
      thisAsObject.parentRepo = this.parentRepo;
    }
    // When a forked project or GitHub molecule was last reloaded from GitHub
    if (this.lastReloadedFromGithubAt != null) {
      thisAsObject.lastReloadedFromGithubAt = this.lastReloadedFromGithubAt;
    }
    // Only include unitsKey if it exists
    if (this.unitsKey) {
      thisAsObject.unitsKey = this.unitsKey;
    }
    thisAsObject.fileTypeVersion = 1;
    // Note: compiledBom is not saved - it can be regenerated from geometry tags on load

    return thisAsObject;
  }

  /**
   * Load the children of this from a JSON representation
   * @param {object} json - A json representation of the molecule
   * @param {object} values - An array of values to apply to this molecule before de-serializing it's contents. Used by githubmolecules to set top level correctly
   */
  deserialize(json, values = {}, forceEnable = false) {
    //Find the target molecule in the list
    let promiseArray = [];
    this.unknownAtoms = [];
    this.unknownConnectors = [];

    // Save this value immutably to ensure we turn off 'projectIsLoading' if it gets set
    // to true here.
    const wasTopLevel = json.topLevel;

    // Set loading flag to block saves during deserialization of the top-level molecule
    if (wasTopLevel) {
      GlobalVariables.projectIsLoading = true;
    }

    //Try to place molecule's output
    this.placeAtom(
      {
        parentMolecule: this,
        x: 0.98,
        y: 0.5,
        parent: this,
        name: "Output",
        atomType: "Output",
        uniqueID: GlobalVariables.generateUniqueID(),
      },
      false,
    );
    this.setValues(json); //Grab the values of everything from the passed object
    this.setValues(values); //Over write those values with the passed ones where needed

    if (json.allAtoms) {
      json.allAtoms.forEach((atom) => {
        //Place the atoms
        const promise = this.placeAtom(atom, false);
        promiseArray.push(promise);
      });
    }
    return Promise.all(promiseArray)
      .then(() => {
        //Once all the atoms are placed we can finish
        this.setValues([]); //Call set values again with an empty list to trigger loading of IO values from memory

        if (this.topLevel) {
          GlobalVariables.totalAtomCount = GlobalVariables.numberOfAtomsToLoad;
        }

        //Place the connectors, skipping null/undefined
        if (json.allConnectors) {
          const unknownIds = new Set(
            this.unknownAtoms.map((atom) => atom.uniqueID),
          );
          json.allConnectors.forEach((connector) => {
            if (!connector) return;
            if (
              unknownIds.has(connector.ap1ID) ||
              unknownIds.has(connector.ap2ID)
            ) {
              this.unknownConnectors.push(connector);
            } else {
              this.placeConnector(connector, true);
            }
          });
        }

        // Reset variable name subscriptions now that all atoms are placed.
        this.nodesOnTheScreen.forEach((atom) => {
          atom.inputs.forEach((ap) => {
            ap.subscribeToVariablesInEquation(ap.currentEquation);
          });
        });

        const outputAtom = this.getOutputAtom();
        outputAtom.subscribe(
          () => {
            this.onUpstreamChange();
          },
          this.uniqueID,
          false,
        );

        // Subscribe molecule to README atom changes for automatic README recompilation
        // Issue: README atoms were not part of molecule's propagation chain
        // Solution: When a README atom's text changes (via setReady()), propagate that change
        // to trigger the molecule's requestReadme() and update compiledReadme.
        // This ensures that the README menu and the saved README
        // files stays in sync with the actual README atom values.
        this.nodesOnTheScreen.forEach((atom) => {
          if (atom.atomType === "Readme") {
            atom.subscribe(
              () => {
                // Recompile README content when any README atom changes
                this.requestReadme()
                  .then((readme) => {
                    this.compiledReadme = readme;
                    // Note: setInputChanged is not called here as it's only used for BOM updates
                    // README changes are reflected automatically in the README menu
                    // through the compiledReadme property
                  })
                  .catch((err) => {
                    console.warn(
                      `Error updating README after atom change in molecule ${this.uniqueID}, README atom ${atom.uniqueID}:`,
                      err,
                    );
                  });
              },
              `readme-subscription-${this.uniqueID}-${atom.uniqueID}`,
              false,
            );
          }
        });

        if (GlobalVariables.currentMolecule === this || forceEnable) {
          this.enable(); // Enable self and all child nodes upstream of output.
        }
        if (GlobalVariables.currentMolecule === this) {
          this.enableAllChildren(); // For the currently rendered molecule, also
          // enable all children visible on the screen
        }

        return this;
      })
      .finally(() => {
        // Always clear loading flag when deserialization completes or fails.
        // Use wasTopLevel (captured at entry) because setValues() may have changed this.topLevel.
        if (wasTopLevel) {
          GlobalVariables.projectIsLoading = false;
        }
      });
  }

  enable() {
    // Override default enable behavior. Instead of propagating to our inputs, the molecule
    // diverts enable calls into it's child tree of atoms.
    // The input atoms within our tree will push the enable call back up to the input
    // atoms at this level (ie to this.inputs).
    if (this.status !== Status.DISABLED) {
      return false;
    }
    this.setWaiting();
    this.getOutputAtom()?.enable();
    this.enableOfferedSinks();
    // An output atom that was already computing sends no news: catch up now
    if (this.status === Status.WAITING) {
      this.onUpstreamChange();
    }
    return true;
  }

  /**
   * What this molecule needs computed for its own result: its output atom.
   * Its inputs aren't on the list; the Input atoms inside that the output
   * uses switch on what's wired into them.
   */
  demandedDependencies() {
    const outputAtom = this.getOutputAtom();
    return outputAtom ? [outputAtom] : [];
  }

  /**
   * Switch on the Export, Gcode and Readme atoms this molecule offers (see
   * js/demand.js), so downloads and the README are computed whether or not
   * this molecule's output is used.
   */
  enableOfferedSinks() {
    offeredSinks(this).forEach((atom) => atom.enable());
  }

  disable() {
    this.setDisabled(false);
    this.nodesOnTheScreen.forEach((atom) => {
      atom.disable();
    });
  }

  /**
   * Get the list of all geometries used in this molecule and all sub-molecules in their current state.
   * Note that only values of "READY" status atoms are included.
   */
  deepGeomList() {
    // A deferred atom (see js/demand.js) keeps the shape it last computed, and
    // can compute again or (an Import) reuse it, so its shape is kept too
    const isShape = (value) =>
      !!value && typeof value === "object" && "geometry" in value;
    let geomList = [];
    this.nodesOnTheScreen.forEach((atom) => {
      if (atom.atomType === "Molecule" || atom.atomType === "GitHubMolecule") {
        // Recursively get geometries from sub-molecules, deferred ones too:
        // what they offer for download is computed
        const subGeomList = atom.deepGeomList();
        geomList = geomList.concat(subGeomList);
      } else if (atom.status !== Status.DISABLED) {
        // exclude null values and string or numeric values (eg: from input or equation atoms)
        if (atom.value && atom.value instanceof Object) {
          geomList.push(atom.value);
        }
      } else if (isShape(atom.value)) {
        geomList.push(atom.value);
      }
    });
    if (
      this.status === Status.READY ||
      (this.status === Status.DISABLED && isShape(this.value))
    ) {
      if (this.value) geomList.push(this.value);
    }
    return geomList;
  }
  //Only enabling the molecules was causing propagation issues, so now we are deserializing the molecule to recompute it.
  async recomputeAll(setRecomputeVisible, setRecomputeProgress) {
    // Serialize the current molecule state
    const snapshot = this.serialize({ x: 0, y: 0 }, setRecomputeProgress);
    // Block saves during the clear+reload window to prevent saving an empty project.
    // This must be set before deleteAllAtoms() because clearCache() below is async,
    // creating a window where nodesOnTheScreen would be empty without the guard.
    GlobalVariables.projectIsLoading = true;
    // Remove all atoms from the molecule
    this.deleteAllAtoms();

    try {
      // Clear CAD cache
      const context = this.getContext();
      await GlobalVariables.cad.clearCache(context);
      // The mesh worker, the 3D view and the geometry check remember shapes
      // by id. A shape stored broken can come back different under the same
      // id, so they forget this project's shapes too. Each mesh worker runs
      // one task at a time, so by the time they have forgotten them any mesh
      // already requested is in the view's cache, which is cleared last.
      if (GlobalVariables.meshWorkers) {
        await GlobalVariables.meshWorkers.forgetProject(context.project);
      } else {
        await GlobalVariables.pool?.exec("forgetProject", [context.project]);
      }
      await forgetGeometryChecks(context.project);
      GlobalVariables.displayScheduler?.cache.clear();
      GlobalVariables.partMeshes?.cache.forgetProject(context.project);
    } catch (err) {
      // If cache clear fails before deserialize runs, ensure the flag is cleared
      GlobalVariables.projectIsLoading = false;
      throw err;
    }
    // Re-deserialize the molecule from the snapshot.
    // deserialize() sets and clears projectIsLoading itself via its own .finally() block.
    await this.deserialize(snapshot);
    setRecomputeProgress(100); // Update progress to indicate completion
    setRecomputeVisible(false); // Hide the progress bar after recompute is done
  }

  /**
   * Loads a project into this GitHub molecule from GitHub based on the passed GitHub object.
   * This function is async and execution time depends on project complexity and network speed.
   * @param {object} gitObj - An object containing the GitHub repository information (owner, repoName, etc).
   * @param {object} oldObject - (Optional) The previous atom object to recover IO values from.
   * @param {object} oldParentObjectConnectors - (Optional) Connectors from the parent object to remap.
   * @param {object} position - (Optional) The position to place the loaded molecule at. If not provided, it will use oldObject's position or default to (0.5, 0.6).
   * @param {object} authorizedUser - (Optional) An authenticated Octokit instance for accessing private repositories.
   */
  async loadGithubMoleculeByName(
    gitObj,
    oldObject = {},
    oldParentObjectConnectors = [],
    position,
    authorizedUser,
    userScopes,
  ) {
    let octokit;
    if (authorizedUser) {
      octokit = authorizedUser;
    } else {
      octokit = new Octokit({
        headers: { "X-GitHub-Api-Version": "2022-11-28" },
      });
    }
    if (
      gitObj.privateRepo &&
      (!authorizedUser || !userScopes.includes("repo"))
    ) {
      throw new Error(
        "Authentication with 'repo' scope is required to access private repositories.",
      );
    }
    try {
      await octokit
        .request("GET /repos/{owner}/{repo}/contents/project.abundance", {
          owner: gitObj.owner,
          repo: gitObj.repoName,
        })
        .then(async (response) => {
          const rawFileContent = await fetchGitHubFileContent(response.data, {
            octokit,
          });

          let rawFile;
          try {
            rawFile = await this.asyncJsonParse(rawFileContent);
          } catch (err) {
            console.error("Failed to parse project.abundance:", err);
            return;
          }
          let rawFileWithNewIds = this.remapIDs(rawFile);
          rawFileWithNewIds.atomType = "GitHubMolecule";

          //content will be base64 encoded
          let valuesToOverwriteInLoadedVersion = {};
          let newMoleculeUniqueID = GlobalVariables.generateUniqueID();

          //If there are stored io values to recover
          if (oldObject.ioValues != undefined) {
            // Use position parameter if provided, otherwise use oldObject position, otherwise use this position
            let xPos = position
              ? position.x
              : oldObject.x !== undefined
                ? oldObject.x
                : this.x;
            let yPos = position
              ? position.y
              : oldObject.y !== undefined
                ? oldObject.y
                : this.y;

            valuesToOverwriteInLoadedVersion = {
              uniqueID: newMoleculeUniqueID,
              x: xPos,
              y: yPos,
              parentRepo: gitObj,
              topLevel: false,
              ioValues: oldObject.ioValues,
              lastReloadedFromGithubAt: Date.now(),
            };
          } else {
            let xPos = position
              ? position.x
              : oldObject.x !== undefined
                ? oldObject.x
                : 0.5;
            let yPos = position
              ? position.y
              : oldObject.y !== undefined
                ? oldObject.y
                : 0.6;

            valuesToOverwriteInLoadedVersion = {
              uniqueID: newMoleculeUniqueID,
              parentRepo: gitObj,
              x: xPos,
              y: yPos,
              topLevel: false,
              lastReloadedFromGithubAt: Date.now(),
            };
          }
          // New imports scale to the project's units; a reloaded molecule
          // keeps its setting, which is off for ones saved without it.
          valuesToOverwriteInLoadedVersion.scaleToProjectUnits =
            oldObject.uniqueID === undefined ||
            oldObject.scaleToProjectUnits === true;
          // TODO: Tristan debug
          GlobalVariables.currentMolecule
            .placeAtom(
              rawFileWithNewIds,
              false,
              valuesToOverwriteInLoadedVersion,
            )
            .then((placedAtom) => {
              // Keep the parts, edges, and faces picked on the old copy. Every
              // atom in the new one has a new ID, so match by name and type.
              placedAtom.nodesOnTheScreen.forEach((atom) =>
                atom.restoreSelection?.(
                  oldObject.allAtoms?.find(
                    (old) =>
                      old.atomType === "Input" &&
                      (old.name ?? "Input") === atom.name &&
                      old.type === atom.type,
                  ),
                ),
              );
              oldParentObjectConnectors.forEach((connector) => {
                if (connector.ap1ID == oldObject.uniqueID) {
                  connector.ap1ID = newMoleculeUniqueID;
                  this.parent.placeConnector(connector, true);
                }
                if (connector.ap2ID == oldObject.uniqueID) {
                  connector.ap2ID = newMoleculeUniqueID;
                  this.parent.placeConnector(connector, true);
                }
              });
              // Once placed and connected, enable
              placedAtom.enable();
            });
        });
    } catch (error) {
      console.error("Error during API call:", error);
      throw new Error("Failed to load GitHub molecule: " + error.message);
    }
  }

  /** Gives new unique IDs to all atoms in a json object and remaps the connections with the attachment points */
  remapIDs(json) {
    let idPairs = {};

    // Helper function to recursively process nested atoms
    const processNestedAtoms = (obj) => {
      if (obj.allAtoms) {
        obj.allAtoms.forEach((atom) => {
          let oldID = atom.uniqueID;
          let newID = GlobalVariables.generateUniqueID();
          idPairs[oldID] = newID;
          atom.uniqueID = newID;

          // Recursively process any nested atoms (e.g., within GitHubMolecules)
          processNestedAtoms(atom);
        });
      }
    };

    // Always ensure the main atom/molecule gets a new ID if it doesn't already have one assigned
    if (json.uniqueID && !json.uniqueID.toString().startsWith("temp-new-")) {
      let oldMainID = json.uniqueID;
      let newMainID = GlobalVariables.generateUniqueID();
      idPairs[oldMainID] = newMainID;
      json.uniqueID = newMainID;
    }

    // Process all nested atoms recursively
    processNestedAtoms(json);

    // Helper function to recursively process connectors
    const processConnectors = (obj) => {
      if (obj.allConnectors) {
        obj.allConnectors.forEach((connector) => {
          if (connector.ap1ID && idPairs[connector.ap1ID]) {
            connector.ap1ID = idPairs[connector.ap1ID];
          }
          if (connector.ap2ID && idPairs[connector.ap2ID]) {
            connector.ap2ID = idPairs[connector.ap2ID];
          }
          // Also remap connector's own uniqueID if it exists
          if (connector.uniqueID) {
            connector.uniqueID = GlobalVariables.generateUniqueID();
          }
        });
      }

      // Process connectors in nested atoms recursively
      if (obj.allAtoms) {
        obj.allAtoms.forEach((atom) => processConnectors(atom));
      }
    };

    // Handle all connectors recursively
    processConnectors(json);

    // Remap rightmostAtomID if it exists
    if (json.rightmostAtomID && idPairs[json.rightmostAtomID]) {
      json.rightmostAtomID = idPairs[json.rightmostAtomID];
    }

    return json;
  }

  /**
   * Override the addIO function from atom.js.
   *
   * molecule.js holds a list of inputs but we don't want to subscribe to them here.
   * Instead we just keep the list and Input type atom within this molecule
   * subscribes to the relevant APs (which provide either user entered values or
   * values from a higher-order molecule).
   *
   * Constructs a new AP and returns it, does not subscribe to changes.
   * The caller is responsible for calling updateIO and removeIO on `this` as needed.
   */
  addIO(
    name,
    valueType,
    defaultValue = undefined,
    type = "input",
    options = {},
  ) {
    return this._addIOWithoutSubscribing(
      name,
      valueType,
      defaultValue,
      type,
      options,
    );
  }

  /**
   * Delete this molecule and everything in it.
   */
  deleteNode(backgroundClickAfter = true, deletePath = true, silent = false) {
    //make a copy of the nodes on the screen array since we will be modifying it
    const copyOfNodesOnTheScreen = [...this.nodesOnTheScreen];

    copyOfNodesOnTheScreen.forEach((atom) => {
      atom.deleteNode(backgroundClickAfter, deletePath, silent);
    });
    super.deleteNode(backgroundClickAfter, deletePath, silent);
  }

  /**
   * Finds selected atoms with geometry outputs
   * @returns {Array} Array of atoms that are selected and have geometry outputs
   */
  findSelectedAtomsWithGeometryOutput() {
    return this.nodesOnTheScreen.filter((atom) => {
      return (
        atom.selected && atom.output && atom.output.valueType === "geometry"
      );
    });
  }

  /**
   * Finds the first available geometry input on an atom
   * @param {object} atom - The atom to search for geometry inputs
   * @returns {object|null} The first available geometry input or null if none found
   */
  findFirstAvailableGeometryInput(atom) {
    if (!atom.inputs) return null;

    return (
      atom.inputs.find((input) => {
        return input.valueType === "geometry" && input.connectors.length === 0;
      }) || null
    );
  }

  /**
   * Finds the output atom inside this molecule
   * @returns {object|null} The output atom, if present
   */
  findOutputAtom() {
    return (
      this.nodesOnTheScreen.find((atom) => atom.atomType === "Output") || null
    );
  }

  /**
   * Finds the rightmost atom whose output is compatible with the provided input
   * @param {Array} atoms - Candidate atoms to consider
   * @param {object} targetInput - The input attachment point to connect to
   * @returns {object|null} The rightmost compatible atom, if present
   */
  findRightmostCompatibleOutputAtom(atoms, targetInput) {
    if (!Array.isArray(atoms) || !targetInput) {
      return null;
    }

    return atoms.reduce((rightmostAtom, atom) => {
      if (
        !atom?.output ||
        !AttachmentPoint.areTypesCompatible(atom.output, targetInput)
      ) {
        return rightmostAtom;
      }

      if (!rightmostAtom) {
        return atom;
      }

      // During placement/loading an atom can exist before its output
      // attachment point is present or before its x position is computed, so
      // fall back to the atom position.
      const atomX = atom.output?.x ?? atom.x;
      const rightmostX = rightmostAtom.output?.x ?? rightmostAtom.x;

      return atomX > rightmostX ? atom : rightmostAtom;
    }, null);
  }

  /**
   * Finds the rightmost atom by X position and returns its uniqueID
   * @param {Array} atoms - Candidate atoms to search
   * @returns {string|null} The uniqueID of the rightmost atom, or null if none found
   */
  findRightmostAtomID(atoms) {
    if (!Array.isArray(atoms) || atoms.length === 0) {
      return null;
    }

    const rightmostAtom = atoms.reduce((rightmost, atom) => {
      if (!rightmost) {
        return atom;
      }

      const atomX = atom.x ?? 0;
      const rightmostX = rightmost.x ?? 0;

      return atomX > rightmostX ? atom : rightmost;
    });

    return rightmostAtom?.uniqueID || null;
  }

  /**
   * Connects a specific atom (by ID) to this molecule's output
   * @param {string} atomID - The uniqueID of the atom to connect
   */
  connectAtomByIDToOutput(atomID) {
    if (!atomID) {
      return;
    }

    const outputAtom = this.findOutputAtom();
    if (!outputAtom) {
      return;
    }

    const outputInput = this.findFirstAvailableGeometryInput(outputAtom);
    if (!outputInput) {
      return;
    }

    // Find the atom by ID in the current molecule
    const sourceAtom = this.nodesOnTheScreen.find(
      (atom) => atom.uniqueID === atomID,
    );
    if (!sourceAtom) {
      return;
    }

    if (!sourceAtom.output) {
      return;
    }

    // Check type compatibility
    if (!AttachmentPoint.areTypesCompatible(sourceAtom.output, outputInput)) {
      return;
    }

    this.placeConnector({
      ap1ID: sourceAtom.uniqueID,
      ap2ID: outputAtom.uniqueID,
      ap2Name: outputInput.name,
    });
  }

  /**
   * Auto-creates connector from selected atom with geometry output to new atom with geometry input
   * @param {object} newAtom - The newly placed atom
   */
  async autoCreateConnector(newAtom) {
    // Find selected atoms with geometry outputs
    const selectedGeometryAtoms = this.findSelectedAtomsWithGeometryOutput();

    if (selectedGeometryAtoms.length === 0) {
      return; // No selected atoms with geometry outputs
    }

    // Find first available geometry input on the new atom
    let geometryInput = this.findFirstAvailableGeometryInput(newAtom);

    if (!geometryInput) {
      return; // New atom doesn't have an available geometry input
    }
    // If no free geometry input is found, fall back to any geometry input to allow replacement
    // placeConnector will handle replacing the existing connection if types are compatible
    if (!geometryInput && newAtom.inputs) {
      geometryInput =
        newAtom.inputs.find((input) => input.valueType === "geometry") || null;
    }
    // Use the first selected atom with geometry output (could be enhanced to be smarter)
    const sourceAtom = selectedGeometryAtoms[0];

    // Create connector using the existing placeConnector logic
    this.placeConnector({
      ap1ID: sourceAtom.uniqueID,
      ap2ID: newAtom.uniqueID,
      ap2Name: geometryInput.name,
    });
  }

  /**
   * Places a new atom inside the molecule
   * @param {object} newAtomObj - An object defining the new atom to be placed
   * @param {boolean} unlock - A flag to indicate if this atom should spawn in the unlocked state.
   * @param {object} values - Optional values to overwrite in the loaded atom
   * @param {boolean} isCopy - If true, leave connecting and enabling the atom to placeCopies
   */
  async placeAtom(newAtomObj, unlock, values, isCopy = false) {
    try {
      //If the input has a name and is a copy, we need to make sure it is unique so that the constructors adds IO
      if (GlobalVariables.isReferencableByName(newAtomObj) && unlock) {
        newAtomObj.name = GlobalVariables.incrementVariableName(
          newAtomObj.name ? newAtomObj.name : newAtomObj.atomType,
          this,
        );
      }
      // Capture undo command for user-initiated atom additions (unlock=true means user action)
      // Pushed after the atom object is created so we have its uniqueID
      let addUndoAtomRef = null;
      if (
        unlock &&
        this === GlobalVariables.currentMolecule &&
        !GlobalVariables.isUndoing
      ) {
        addUndoAtomRef = newAtomObj; // will use uniqueID once atom is created
      }

      GlobalVariables.numberOfAtomsToLoad =
        GlobalVariables.numberOfAtomsToLoad + 1; //Indicate that one more atom needs to be loaded

      let promise = null;

      /* Fallback for deprecated join atom */
      if (newAtomObj.atomType == "Join") {
        newAtomObj.atomType = newAtomObj.unionType;
      }

      const isKnown = Object.values(GlobalVariables.availableTypes).some(
        (type) => type.atomType == newAtomObj.atomType,
      );
      if (!isKnown) {
        console.warn(
          `"${this.name}" contains an atom of unknown type "${newAtomObj.atomType}"`,
        );
        if (!unlock && isFromNewerVersion(newAtomObj.atomType)) {
          this.unknownAtoms.push(newAtomObj);
        }
      }

      const creatorType = newAtomObj.isFabrication
        ? "Fabrication"
        : newAtomObj.atomType;
      for (var key in GlobalVariables.availableTypes) {
        if (GlobalVariables.availableTypes[key].atomType == creatorType) {
          newAtomObj.parent = this;
          var atom = new GlobalVariables.availableTypes[key].creator(
            newAtomObj,
          );
          //If this is a molecule, de-serialize it
          if (
            atom.atomType == "Molecule" ||
            atom.atomType == "GitHubMolecule"
          ) {
            atom = await atom.deserialize(
              newAtomObj,
              values,
              unlock && !isCopy,
            );
          }

          //reassign the name of the Inputs to preserve linking
          if (
            GlobalVariables.isReferencableByName(atom) &&
            typeof newAtomObj.name !== "undefined"
          ) {
            // For copied inputs (when unlock=true), apply name deduplication
            if (unlock) {
              atom.name = GlobalVariables.incrementVariableName(
                newAtomObj.name,
                this,
              );
            } else {
              atom.name = newAtomObj.name; // Preserve exact name for normal loading
            }
            atom.type = newAtomObj.type;

            atom.draw(); //The poling happens in draw :roll_eyes:
          } else if (GlobalVariables.isReferencableByName(atom)) {
            atom.name = GlobalVariables.incrementVariableName(atom.name, this);
          }
          //If this is an output, check to make sure there are no existing outputs, and if there are delete the existing one because there can only be one
          if (atom.atomType == "Output") {
            //Check for existing outputs
            this.nodesOnTheScreen.forEach((atom) => {
              if (atom.atomType == "Output") {
                atom.deleteOutputAtom(false); //Remove them
              }
            });
          }

          // Add the atom to the list to display
          this.nodesOnTheScreen.push(atom);

          // Push AddAtomCommand now that the atom's uniqueID is known
          if (addUndoAtomRef !== null) {
            GlobalVariables.pushUndoCommand(
              new AddAtomCommand(atom.uniqueID, this, `Add ${atom.atomType}`),
            );
          }

          if (unlock) {
            const flowCanvas = document.querySelector("#flow-canvas");
            if (!flowCanvas) {
              console.warn("Flow canvas element not found");
              return;
            }
            // Only auto-create connectors for manual atom creation, not for paste operations
            if (!isCopy) {
              this.autoCreateConnector(atom);
            }
            atom.selected = true; // TODO: this feels hacky. probably should forward to it's children?
            if (!isCopy) {
              atom.enable(); // Enable the atom after placing it
            }
            this.makeActiveAtom(flowCanvas, atom);
          }
        }
      }
      return promise ? promise : Promise.resolve(atom);
    } catch (err) {
      console.error("Unable to place entity...");
      console.warn(newAtomObj);
      console.warn(err);
      return Promise.resolve();
    }
  }
  /** Force mouse events for activeAtom selection that triggers menu */
  makeActiveAtom(flowCanvas, atom) {
    // Trigger layout reflow to ensure getBoundingClientRect returns current values
    void flowCanvas.offsetHeight;

    const rect = flowCanvas.getBoundingClientRect();
    const clientX = rect.left + GlobalVariables.widthToPixels(atom.x);
    const clientY = rect.top + GlobalVariables.heightToPixels(atom.y);

    const down = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 0,
      buttons: 1,
    });
    flowCanvas.dispatchEvent(down);

    const up = new MouseEvent("mouseup", {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 0,
      buttons: 0,
    });
    flowCanvas.dispatchEvent(up);

    const click = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 0,
    });
    flowCanvas.dispatchEvent(click);
  }
  /**
   * Places a new connector within the molecule
   * @param {object} connectorObj - An object representation of the connector specifying its inputs and outputs.
   * @param {boolean} isRestored - True to put back a connection that was already there, or a copy of one. This keeps the picks on its input and isn't a step to undo.
   */
  placeConnector(connectorObj, isRestored = false) {
    if (!connectorObj) {
      console.warn("placeConnector called with null or undefined connectorObj");
      return;
    }
    var outputAttachmentPoint = false;
    var inputAttachmentPoint = false;

    this.nodesOnTheScreen.forEach((atom) => {
      //Check each atom on the screen
      if (atom.uniqueID == connectorObj.ap1ID) {
        //When we have found the output atom
        outputAttachmentPoint = atom.output;
      }
      if (atom.uniqueID == connectorObj.ap2ID) {
        //When we have found the input atom
        atom.inputs.forEach((input) => {
          //Check each of its inputs
          if (
            input.name == connectorObj.ap2Name ||
            input.oldNames?.includes(connectorObj.ap2Name)
          ) {
            inputAttachmentPoint = input; //Until we find the one with the right name
          }
        });
      }
    });

    if (inputAttachmentPoint?.noConnections) {
      console.warn(
        `Input "${inputAttachmentPoint.name}" does not accept connections`,
      );
      return;
    }

    if (outputAttachmentPoint && inputAttachmentPoint) {
      //If we have found the output and input

      // Check if there are existing connections to the input and if they should be replaced
      if (inputAttachmentPoint.connectors.length > 0) {
        // Check type compatibility before replacement
        if (
          AttachmentPoint.areTypesCompatible(
            outputAttachmentPoint,
            inputAttachmentPoint,
          )
        ) {
          // Push undo command before replacing connection (but not during load or undo execution)
          if (!GlobalVariables.isUndoing && !GlobalVariables.projectIsLoading) {
            const oldConnectors = inputAttachmentPoint.connectors.map((c) => ({
              ap1ID: c.attachmentPoint1.parentMolecule.uniqueID,
              ap2ID: c.attachmentPoint2.parentMolecule.uniqueID,
              ap2Name: c.attachmentPoint2.name,
            }));
            GlobalVariables.pushUndoCommand(
              new ReplaceConnectionCommand(
                oldConnectors,
                {
                  ap1ID: connectorObj.ap1ID,
                  ap2ID: connectorObj.ap2ID,
                  ap2Name: connectorObj.ap2Name,
                },
                this,
              ),
            );
          }

          // Remove existing connections
          const connectorsToRemove = [...inputAttachmentPoint.connectors];
          connectorsToRemove.forEach((existingConnector) => {
            existingConnector.deleteSelf(true); // silent deletion
          });
        } else {
          console.warn("Cannot place connector: incompatible types");
          return;
        }
      } else if (
        !isRestored &&
        !GlobalVariables.isUndoing &&
        !GlobalVariables.projectIsLoading
      ) {
        // Fresh connection to an empty input — push undo so it can be removed
        GlobalVariables.pushUndoCommand(
          new ReplaceConnectionCommand(
            [],
            {
              ap1ID: connectorObj.ap1ID,
              ap2ID: connectorObj.ap2ID,
              ap2Name: connectorObj.ap2Name,
            },
            this,
          ),
        );
      }

      // Ensure attachment points have correct positions during project loading
      // Update output attachment point position
      outputAttachmentPoint.y = outputAttachmentPoint.parentMolecule.y;
      if (outputAttachmentPoint.parentMolecule.atomType == "Input") {
        outputAttachmentPoint.x = outputAttachmentPoint.parentMolecule.tipX;
      } else {
        outputAttachmentPoint.x =
          outputAttachmentPoint.parentMolecule.x +
          outputAttachmentPoint.parentMolecule.radius;
      }
      [outputAttachmentPoint.x, outputAttachmentPoint.y] =
        GlobalVariables.constrainToCanvasBorders(
          outputAttachmentPoint.x,
          outputAttachmentPoint.y,
        );

      // Update input attachment point position
      inputAttachmentPoint.y = inputAttachmentPoint.parentMolecule.y;
      inputAttachmentPoint.x =
        inputAttachmentPoint.parentMolecule.x -
        inputAttachmentPoint.parentMolecule.radius;
      [inputAttachmentPoint.x, inputAttachmentPoint.y] =
        GlobalVariables.constrainToCanvasBorders(
          inputAttachmentPoint.x,
          inputAttachmentPoint.y,
        );

      new Connector({
        atomType: "Connector",
        attachmentPoint1: outputAttachmentPoint,
        attachmentPoint2: inputAttachmentPoint,
        isRestored,
      });
    } else {
      console.warn("Unable to place connector");
    }
  }

  logState() {
    const state = {};
    this.nodesOnTheScreen.forEach((atom) => {
      if (atom.atomType == "Molecule" || atom.atomType == "GitHubMolecule") {
        state[atom.uniqueID] = atom.logState();
      } else {
        state[atom.uniqueID] = {
          type: atom.atomType,
          status: atom.status,
          value: atom.value,
          subs: Object.keys(atom.subscribers),
        };
      }
    });
    return state;
  }

  /**
   * Get the path from the top-level molecule to the current molecule
   * @returns {string[]} Array of molecule names representing the path
   */
  getMoleculePath() {
    const path = [];
    let currentMolecule = GlobalVariables.currentMolecule;

    // Build path from current molecule back to top level
    while (currentMolecule && !currentMolecule.topLevel) {
      path.unshift(currentMolecule.name);
      currentMolecule = currentMolecule.parent;
    }

    // Add the top level molecule name if it exists
    if (currentMolecule && currentMolecule.topLevel) {
      path.unshift(currentMolecule.name);
    }

    return path;
  }

  /**
   * Navigate to a specific molecule path
   * @param {string[]} moleculePath - Array of molecule names representing the path
   */
  navigateToMoleculePath(moleculePath) {
    // Start from the top level molecule
    GlobalVariables.currentMolecule = GlobalVariables.topLevelMolecule;

    // If the path is empty or only contains the top level, we're done
    if (moleculePath.length <= 1) {
      GlobalVariables.currentMolecule.enableAllChildren();
      return;
    }

    // Navigate through the path (skip the first element which is the top level)
    for (let i = 1; i < moleculePath.length; i++) {
      const targetMoleculeName = moleculePath[i];
      let foundMolecule = null;

      // Look for a molecule with the target name in the current molecule's nodes
      if (GlobalVariables.currentMolecule.nodesOnTheScreen) {
        foundMolecule = GlobalVariables.currentMolecule.nodesOnTheScreen.find(
          (atom) =>
            (atom.atomType === "Molecule" ||
              atom.atomType === "GitHubMolecule") &&
            atom.name === targetMoleculeName,
        );
      }

      if (foundMolecule) {
        // Navigate into this molecule
        GlobalVariables.currentMolecule = foundMolecule;
        GlobalVariables.currentMolecule.enableAllChildren();
      } else {
        // If we can't find a molecule in the path, stop at the current level
        console.warn(
          `Cannot find molecule "${targetMoleculeName}" in path, stopping navigation at current level`,
        );
        break;
      }
    }
  }
}
