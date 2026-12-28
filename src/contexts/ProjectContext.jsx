import React, {
  createContext,
  useContext,
  useState,
  useRef,
  useCallback,
} from "react";
import GlobalVariables from "../js/globalvariables.js";
import { meshKey } from "../js/displayScheduler.js";
import { fetchGitHubFileContent } from "../js/githubFileUtils.js";
import { hasUserSetThumbnail } from "../js/userThumbnail.js";
import { encodeProjectContentForGitHub } from "../js/projectContentCodec.js";
import {
  hasProjectChanges,
  serializeProjectForChangeDetection,
} from "../js/projectSaveBaseline.js";
import Molecule from "../molecules/molecule.js";
import { isModelComputing, sweepCacheWhenIdle } from "../js/modelActivity.js";
import { isNamedVersion } from "../js/projectVersions.js";
import { openBranchRef, setOpenBranch } from "../js/projectBranches.js";
import { licenses } from "../js/licenseOptions.js";
import { useAuth } from "./AuthContext.jsx";
import { useAppState } from "./AppStateContext.jsx";
import { useNavigate } from "react-router-dom";
import { toGitHubDescription } from "../agent/tools.js";
import {
  generateMeshPNG,
  extractBase64FromDataURL,
} from "../js/meshPNGGenerator.js";
import {
  MAX_SAVED_VALUE_LENGTH,
  takeDroppedValues,
} from "../js/savedValueLimit.js";
import {
  fetchFullProjectNode,
  githubAuthHeaders,
  isRestrictedNode,
  withGitHubToken,
} from "../js/indexApi.js";
import { unknownAtomsMessage } from "../js/unknownAtoms.js";
import { isTimeout, isWorthRetrying } from "../js/patientFetch.js";
import ProjectLoadError from "../components/secondary/ProjectLoadError.jsx";

const ProjectContext = createContext();

// How long to wait for the index to answer before offering to try again
const LOOKUP_TIMEOUT_MS = 20000;

// Counts project loads, so one that a later load has replaced can tell. It's
// shared by every route's provider.
let latestLoad = 0;

/** What to tell the user about a project that couldn't be opened. */
function lookupErrorMessage(error) {
  if (isTimeout(error)) {
    return "The server took too long to answer.";
  }
  if (error instanceof TypeError || error.cause instanceof TypeError) {
    return "Couldn't reach the server. Check your internet connection.";
  }
  return error.message;
}

// Autosave waits at most this many intervals for the model to finish computing
const MAX_DEFERRED_AUTOSAVES = 3;

/**
 * Context provider for project-level operations and state.
 * Centralizes project loading, saving, and CAD operations.
 */
export function ProjectProvider({ children, cad, loadProject }) {
  const [size, setSize] = useState(5);
  const {
    authRedirectHandler,
    authorizedUserOcto,
    isReauthentication,
    setIsReauthentication,
    isReturningFromMode,
    setIsReturningFromMode,
  } = useAuth();
  const { setNotification } = useAppState();

  // Phase 2: Loading orchestration state
  const [loadingProject, setLoadingProject] = useState(false);
  const [currentProject, setCurrentProject] = useState(null); // AWS node object
  const [projectSource, setProjectSource] = useState(null); // 'github' | 'localStorage-recovery-failed-save' | 'localStorage-unsaved-work'
  const [loadError, setLoadError] = useState(null); // { owner, repoName, message }
  const previousProjectKey = useRef(null); // Track project changes

  // Keep a ref to the current authorizedUserOcto so saveProject always uses the latest value
  const octokitRef = useRef(authorizedUserOcto);

  // Update ref whenever authorizedUserOcto changes
  React.useEffect(() => {
    octokitRef.current = authorizedUserOcto;
  }, [authorizedUserOcto]);

  // Track current save progress to prevent regression
  const currentSaveProgress = useRef(0);

  // How many autosaves in a row were put off because the model was computing
  const deferredAutosaves = useRef(0);

  // Prevent concurrent save operations from racing on GitHub file SHAs.
  const saveInProgress = useRef(false);

  // Settles when the save that's running, or the last one, is over.
  const lastSave = useRef(Promise.resolve());
  const waitForSave = useCallback(() => lastSave.current, []);

  // Values already reported as too large to save, so autosave doesn't repeat
  // the same warning every interval.
  const reportedDroppedValues = useRef(new Set());

  // Serialize the project and tell the user about any value that was too
  // large to go into the project file, since it will be gone on reload.
  const serializeProject = () => {
    takeDroppedValues();
    const json = GlobalVariables.topLevelMolecule.serialize();
    const dropped = takeDroppedValues().filter(({ atomName, key }) => {
      const id = `${atomName}\u0000${key}`;
      if (reportedDroppedValues.current.has(id)) return false;
      reportedDroppedValues.current.add(id);
      return true;
    });
    if (dropped.length > 0) {
      const names = dropped
        .map(
          ({ atomName, key, length }) =>
            `${atomName} → ${key} (${length.toLocaleString()} characters)`,
        )
        .join(", ");
      setNotification(
        `Not saved, too large: ${names}. Values over ${MAX_SAVED_VALUE_LENGTH.toLocaleString()} characters are left out of the project file and reset to their defaults when it reloads.`,
        "warning",
      );
    }
    return json;
  };

  var navigate = useNavigate();

  /**
   * The text to display at the top of the bill of materials.
   * @type {string}
   */
  var bomHeader =
    "###### Note: Do not edit this file directly, it is automatically generated from the CAD model \n# Bill Of Materials \n |Part|Number Needed|Price|Source| \n |----|----------|-----|-----|";
  /**
   * The text to display at the top of the ReadMe file.
   * @type {string}
   */
  var readmeHeader =
    "###### Note: Do not edit this file directly, it is automatically generated from the CAD model";

  /**
   * Create a new project or exports current molecule to github and navigate to new project create page
   * * @param {string} name - Project Name
   * @param {array} topics - Array of topics
   * @param {string} description - Project Description
   * @param {object} molecule - If there's an existing molecule to export
   * @param {boolean} exporting - If exporting a molecule
   *
   */
  /**
   * Generate preview.html content for social media previews
   * @param {string} projectName - Name of the project
   * @param {string} projectDescription - Project description
   * @param {string} owner - GitHub owner
   * @param {string} repo - GitHub repo name
   * @returns {string} Base64-encoded HTML string
   */
  const generatePreviewHtml = (
    projectName,
    projectDescription,
    owner,
    repo,
  ) => {
    const previewUrl = `https://abundance.maslowcnc.com/run/${owner}/${repo}`;
    const projectImageUrl = `https://raw.githubusercontent.com/${owner}/${repo}/main/project.png`;

    const previewHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <meta property="og:title" content="${projectName}" />
  <meta property="og:description" content="${projectDescription.substring(0, 160)}" />
  <meta property="og:image" content="${projectImageUrl}" />
  <meta property="og:url" content="${previewUrl}" />
  <meta property="og:type" content="website" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${projectName}" />
  <meta name="twitter:description" content="${projectDescription.substring(0, 160)}" />
  <meta name="twitter:image" content="${projectImageUrl}" />
  <title>${projectName}</title>
</head>
<body>
  <p>Loading project...</p>
</body>
</html>`;

    return window.btoa(previewHtml);
  };

  /**
   * Centralized function for loading projects from any source (GitHub or localStorage)
   * Detects whether to use localStorage based on reauthentication/return flags
   * Handles all loading logic in one place
   *
   * `branch` is the branch to open the project on (null for the default one),
   * given by the editor, whose project's owner may have switched branches.
   * Everything else leaves it out: a project still open from the editor is
   * shown as it is, and one loaded afresh comes from the default branch.
   *
   * FLOW:
   * 1. Determine load source (fresh URL vs recovery from localStorage)
   * 2. If recovering from localStorage, deserialize atoms into memory
   * 3. Fetch project metadata from AWS (or use cached copy for reauthentication)
   * 4. Call App.jsx loadProject() to fetch project.abundance from GitHub
   * 5. Clean up localStorage after successful load
   */
  const loadProjectManager = useCallback(
    async (owner, repoName, { branch } = {}) => {
      const projectKey = `${owner}/${repoName}`;
      const thisLoad = ++latestLoad;
      const isSuperseded = () => thisLoad !== latestLoad;
      const recovering = isReauthentication;

      try {
        setLoadingProject(true);
        setLoadError(null);

        // ===== STEP 1: Determine load source =====
        // When users navigate back from edit/create mode or reauthenticate,
        // we want to restore their unsaved work from localStorage instead of
        // fetching fresh from GitHub. This check detects that scenario.
        let loadSource = "fresh-url"; // Default: always load fresh

        if (isReauthentication) {
          // After reauthentication completes, load a saved version of the project
          // that was stored before the auth redirect (atoms are serialized in memory)
          loadSource = "reauthentication";
          setIsReauthentication(false); // Clear flag after using
          setIsReturningFromMode(false); // Also clear return flag since reauthentication supersedes it
        } else if (isReturningFromMode) {
          // User returned from edit/create mode back to this project
          // Project should already be loaded in memory from the previous edit/create mode
          loadSource = "return";
          setIsReturningFromMode(false); // Clear flag after using
        }

        // ===== STEP 1b: Handle project switching during return =====
        // If user is returning but the project URL changed (e.g., /run/A/B → /run/C/D),
        // treat it as a fresh load, not a recovery of unsaved work from project A.
        // Only skip loading entirely if we're returning to the exact same project.
        if (loadSource === "return" && GlobalVariables.currentAWSnode) {
          const currentProjectKey = `${GlobalVariables.currentAWSnode.owner}/${GlobalVariables.currentAWSnode.repoName}`;
          const inMemory = GlobalVariables.topLevelMolecule;
          // The editor names the branch it wants, which may not be the one
          // open: run mode, opened by its link, loads the default branch
          const onWantedBranch =
            branch === undefined ||
            (GlobalVariables.currentBranch ?? null) === branch;
          if (
            currentProjectKey === projectKey &&
            inMemory &&
            (inMemory.loadedProjectKey ?? projectKey) === projectKey &&
            onWantedBranch
          ) {
            // Same project - skip loading entirely
            setLoadingProject(false);

            return;
          } else {
            // Different project - convert to fresh load
            loadSource = "fresh-url";
          }
        }
        // The project is read from this branch and saved to it. One still
        // open from before (above) stays on the branch it was opened on.
        setOpenBranch(branch ?? null);

        //if loading a new project, reset the view
        GlobalVariables.resetView();

        // ===== STEP 2: Recover from localStorage if applicable =====
        // If this is a reauthentication or return, check localStorage for
        // unsaved atoms that the user was editing. This lets us restore
        // their work after they reauthenticate or return from another view.
        if (loadSource !== "fresh-url") {
          let savedProjectJson = null;

          // For reauthentication, check pendingProjectSave first
          if (loadSource === "reauthentication") {
            const pendingProjectSave =
              localStorage.getItem("pendingProjectSave");
            if (pendingProjectSave) {
              savedProjectJson = pendingProjectSave;
            }
          }

          // If no pending save, check for regular unsaved project
          if (!savedProjectJson) {
            savedProjectJson = localStorage.getItem(
              `unsavedProject_${projectKey}`,
            );
          }

          if (savedProjectJson) {
            try {
              const savedProject = JSON.parse(savedProjectJson);
              console.log("reauth localStorage recovery");

              // Determine recovery type for UI display
              if (savedProject.source === "reauthentication-recovery") {
                setProjectSource("localStorage-recovery-reauthentication");
              } else {
                setProjectSource("localStorage-unsaved-work");
              }

              // ===== STEP 2b: Deserialize recovered atoms =====
              // Restore the user's unsaved work into GlobalVariables.topLevelMolecule
              // This happens BEFORE we fetch project.abundance from GitHub,
              // so if the GitHub fetch fails (e.g., 403), we don't lose their work.
              const projectData =
                savedProject.deserializedProject || savedProject;
              GlobalVariables.resetIdCounter(projectData);

              // Create fresh molecule instance
              GlobalVariables.topLevelMolecule = new Molecule({
                owner: owner,
                repoName: repoName,
              });
              GlobalVariables.lastSavedProject = null;
              GlobalVariables.currentMolecule =
                GlobalVariables.topLevelMolecule;
              await GlobalVariables.topLevelMolecule.deserialize(projectData);

              // NOTE: Don't clean up localStorage here - wait until after loadProject completes.
              // If loadProject fails, we want to keep the recovery data in localStorage
              // so the user can retry on the next load attempt.

              // Continue to fetch AWS node and call loadProject to populate currentRepo and metadata
              // (don't return early - fall through to GitHub load path)
            } catch (error) {
              console.error("Error loading from localStorage:", error);
              // Fall through to GitHub load if localStorage parsing fails
              loadSource = "fresh-url";
            }
          } else if (loadSource !== "fresh-url") {
            // No recovery data found for reauthentication or return - treat as fresh load
            // so that GitHub load happens below
            loadSource = "fresh-url";
          }
        }

        // ===== STEP 3: Fetch or use cached AWS project metadata =====
        // The AWS node contains project info (owner, description, topics, etc.)
        // For reauthentication, we already have it in memory, so skip the fetch.
        // For fresh loads, fetch from AWS Lambda endpoint.
        let awsNode = null;
        if (
          loadSource === "reauthentication" &&
          GlobalVariables.currentAWSnode
        ) {
          // Reuse cached AWS node during reauthentication
          awsNode = GlobalVariables.currentAWSnode;
        } else {
          // Load fresh from AWS (default for fresh URLs, fallback for localStorage failures)
          const awsNodeResponse = await fetch(
            `https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/fetchSingleRepo?owner=${owner}&repoName=${repoName}`,
            {
              headers: await githubAuthHeaders(),
              signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
            },
          );

          if (!awsNodeResponse.ok) {
            const error = new Error(
              awsNodeResponse.status === 404
                ? `Project not found: ${owner}/${repoName}`
                : `Couldn't load the project's details (error ${awsNodeResponse.status})`,
            );
            error.status = awsNodeResponse.status;
            throw error;
          }

          const awsData = await awsNodeResponse.json();
          if (!awsData.item) {
            throw new Error(`Project not found: ${owner}/${repoName}`);
          }
          awsNode = awsData.item;
        }

        // Another project was opened, or this one again, in the meantime
        if (isSuperseded()) return;

        // ===== STEP 4: Store AWS metadata globally =====
        // Cache the AWS node so we can reuse it on reauthentication
        // without fetching again. This is critical because the 403 error
        // happens when App.jsx calls loadProject(), and we want to retry
        // with the same project metadata and new authentication token.
        GlobalVariables.currentAWSnode = awsNode;
        setCurrentProject(awsNode);

        // ===== STEP 5: Initialize molecule instance =====
        // If loadSource !== "fresh-url", we already deserialized atoms
        // into topLevelMolecule in Step 2b. For fresh loads, create an
        // empty molecule that App.jsx loadProject() will populate.
        if (loadSource === "fresh-url") {
          // The index may store the name in a different case than the URL
          GlobalVariables.topLevelMolecule = new Molecule({
            owner: awsNode.owner || owner,
            repoName: awsNode.repoName || repoName,
          });
          GlobalVariables.currentMolecule = GlobalVariables.topLevelMolecule;
        }

        // ===== STEP 6: Fetch project.abundance file from GitHub =====
        // This calls App.jsx loadProject() which handles:
        // - Fetching project.abundance from GitHub (with octokit auth)
        // - Parsing the code and executing it
        // - Handling 403 errors (triggers reauthentication flow)
        // - Creating the final rendered 3D geometry
        //
        // SKIP for reauthentication recovery: We already have the atoms deserialized
        // from Step 2b (the recovery snapshot). Loading from GitHub would overwrite
        // them with the old version (since the save that failed didn't commit to GitHub).
        if (loadSource !== "reauthentication") {
          Promise.resolve(loadProject(awsNode, octokitRef.current)).catch(
            (error) => {
              console.error("Error loading project file:", error);
              if (isSuperseded() || !isWorthRetrying(error)) return;
              setLoadError({
                owner,
                repoName,
                branch,
                message: lookupErrorMessage(error),
              });
            },
          );
          // Mark source as GitHub only if we actually loaded from GitHub
          setProjectSource("github");
        }

        // Update previous project key for tracking
        previousProjectKey.current = projectKey;

        // ===== STEP 7: Clean up localStorage =====
        // After successful load, remove any recovered work from localStorage
        // so we don't accidentally restore stale atoms if the user navigates
        // away and comes back later. Fresh project loads are now canonical.
        try {
          const keysToRemove = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith("unsavedProject_")) {
              keysToRemove.push(key);
            }
          }
          keysToRemove.forEach((key) => localStorage.removeItem(key));
          localStorage.removeItem("pendingProjectSave");
          console.log(
            "Cleared old unsaved projects from localStorage after load",
          );
        } catch (error) {
          console.warn("Error cleaning up localStorage:", error);
        }

        setLoadingProject(false);
        console.log("Project loaded successfully:", projectKey);
      } catch (error) {
        // ===== ERROR HANDLING =====
        // Errors here are typically:
        // - AWS fetch failures (project not found, network issues)
        // - JSON parsing errors (corrupt localStorage)
        // Note: 403 errors from GitHub are caught in App.jsx loadProject()
        //       and trigger reauthentication, not a failure here.
        console.error("Error loading project:", error);
        if (isSuperseded()) return;

        // Trying again must still recover the work saved before signing in
        if (recovering) setIsReauthentication(true);
        setLoadError({
          owner,
          repoName,
          branch,
          message: lookupErrorMessage(error),
        });
        setLoadingProject(false);
      }
    },
    [
      isReauthentication,
      isReturningFromMode,
      setIsReauthentication,
      setIsReturningFromMode,
      loadProject,
    ],
  );

  const createProject = async (
    authorizedUserOcto,
    [name, topics, description, license, units],
    molecule,
    exporting,
    setNewProjectBar,
  ) => {
    let githubMoleculeUsedList = [];
    if (molecule !== undefined && exporting) {
      githubMoleculeUsedList = await searchGithubMolecules(
        GlobalVariables.topLevelMolecule,
      );
      GlobalVariables.topLevelMolecule = molecule;
      GlobalVariables.topLevelMolecule.enableAllChildren();
      molecule.topLevel = true;
    } else {
      GlobalVariables.topLevelMolecule = new Molecule({
        x: 0,
        y: 0,
        topLevel: true,
        name: name,
        atomType: "Molecule",
        uniqueID: GlobalVariables.generateUniqueID(),
        unitsKey: units,
      });
    }
    GlobalVariables.currentMolecule = GlobalVariables.topLevelMolecule;

    // Create the repo
    let result;
    let errors = [];
    try {
      result = await authorizedUserOcto.request("POST /user/repos", {
        name: name,
        description: toGitHubDescription(description),
        headers: {
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
    } catch (err) {
      window.alert(
        "Error creating project. That name might be taken already. Please try again with a different name.",
      );
      return null;
    }
    setNewProjectBar(10);
    let currentRepoName = result.data.name;
    let currentUser = GlobalVariables.currentUser;

    // Check if the repo name was changed by GitHub
    if (currentRepoName !== name) {
      errors.push(
        `Project name was changed from "${name}" to "${currentRepoName}" to comply with GitHub requirements.`,
      );
    }

    // Update the top molecule name to match the project name
    if (GlobalVariables.topLevelMolecule) {
      GlobalVariables.topLevelMolecule.name = currentRepoName;
    }

    var jsonRepOfProject = serializeProject();
    jsonRepOfProject.filetypeVersion = 1;
    const projectContent = window.btoa(
      GlobalVariables.toBinaryStr(JSON.stringify(jsonRepOfProject, null, 4)),
    );
    let topicString = topics.join(" ");
    let searchField = (
      result.data.name +
      " " +
      result.data.owner.login +
      " " +
      description +
      " " +
      topicString
    ).toLowerCase();
    let newProjectBody = {
      owner: result.data.owner.login,
      description: description,
      ranking: result.data.stargazers_count,
      searchField: searchField,
      repoName: result.data.name,
      forks: result.data.forks_count,
      topics: topics,
      html_url: result.data.html_url,
      privateRepo: result.data.private,
      parentRepo: null,
      readme:
        "https://raw.githubusercontent.com/" +
        result.data.full_name +
        "/master/README.md?sanitize=true",
      contentURL:
        "https://raw.githubusercontent.com/" +
        result.data.full_name +
        "/master/project.abundance?sanitize=true",
      githubMoleculesUsed: githubMoleculeUsedList,
      svgURL:
        "https://raw.githubusercontent.com/" +
        result.data.full_name +
        "/master/project.svg?sanitize=true",
      dateCreated: result.data.created_at,
    };

    // Post new project to AWS database
    const apiUrl =
      "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage//post-new-project";
    const awsErrorMessage =
      `Project "${currentRepoName}" was created on GitHub but could not be registered in Abundance. ` +
      `Visit your GitHub profile to delete the failed repo and try creating the project again. If the problem persists, let us know.`;
    try {
      const postProjectResponse = await fetch(apiUrl, {
        method: "POST",
        body: JSON.stringify(await withGitHubToken(newProjectBody)),
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      });
      if (!postProjectResponse.ok) {
        // HTTP error — retry once before giving up
        const retryResponse = await fetch(apiUrl, {
          method: "POST",
          body: JSON.stringify(await withGitHubToken(newProjectBody)),
          headers: {
            "Content-type": "application/json; charset=UTF-8",
          },
        });
        if (!retryResponse.ok) {
          throw new Error(awsErrorMessage);
        }
      }
    } catch (fetchError) {
      // Network-level error (CORS, DNS, timeout) or re-thrown HTTP error above
      throw new Error(awsErrorMessage);
    }
    GlobalVariables.currentAWSnode = newProjectBody;

    // Add to user table
    const apiUpdateUserUrl =
      "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/USER-TABLE";
    await fetch(apiUpdateUserUrl, {
      method: "POST",
      body: JSON.stringify(
        await withGitHubToken({
          user: GlobalVariables.currentUser,
          attributeUpdates: { numProjectsOwned: 1 },
          updateType: "SET",
        }),
      ),
      headers: {
        "Content-type": "application/json; charset=UTF-8",
      },
    });

    // Create the project files sequentially
    await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
      owner: currentUser,
      repo: currentRepoName,
      path: "project.abundance",
      message: "Initialize repo",
      content: projectContent,
    });
    setNewProjectBar(20);

    let content = window.btoa(bomHeader);
    await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
      owner: currentUser,
      repo: currentRepoName,
      path: "BillOfMaterials.md",
      message: "initialize BOM",
      content: content,
    });
    setNewProjectBar(30);

    content = window.btoa(readmeHeader);
    await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
      owner: currentUser,
      repo: currentRepoName,
      path: "README.md",
      message: "initialize README",
      content: content,
    });
    setNewProjectBar(40);

    await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
      owner: currentUser,
      repo: currentRepoName,
      path: "project.svg",
      message: "SVG Picture",
      content: "",
    });
    setNewProjectBar(50);

    await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
      owner: currentUser,
      repo: currentRepoName,
      path: ".gitattributes",
      message: "Create gitattributes",
      content: window.btoa(
        "project.png linguist-generated=true merge=ours\nproject.svg linguist-generated=true merge=ours\n",
      ),
    });
    setNewProjectBar(60);

    await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
      owner: currentUser,
      repo: currentRepoName,
      path: "data.json",
      message: "Data file",
      content: "",
    });
    setNewProjectBar(80);

    await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
      owner: currentUser,
      repo: currentRepoName,
      path: "LICENSE.txt",
      message: "Establish license",
      content: window.btoa(GlobalVariables.toBinaryStr(licenses[license])),
    });
    setNewProjectBar(90);

    // Generate and commit preview.html for social media previews
    try {
      const projectName = currentRepoName;
      const projectDescription =
        description || `Check out ${currentRepoName} in Abundance`;
      npm;
      // Generate base64-encoded preview.html
      const base64PreviewHtml = generatePreviewHtml(
        projectName,
        projectDescription,
        currentUser,
        currentRepoName,
      );

      await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
        owner: currentUser,
        repo: currentRepoName,
        path: "preview.html",
        message: "Initialize project preview metadata",
        content: base64PreviewHtml,
      });
      console.log("preview.html created successfully");
    } catch (err) {
      console.error("Error creating preview.html:", err);
      // Non-critical failure - continue anyway
    }

    // Set topics with error handling
    try {
      await authorizedUserOcto.rest.repos.replaceAllTopics({
        owner: currentUser,
        repo: currentRepoName,
        names: topics,
      });
    } catch (err) {
      console.error("Error setting topics:", err);
      errors.push(
        "Some project tags could not be added. GitHub requires tags to be lowercase, contain only letters, numbers, and hyphens, and be 50 characters or less.",
      );
    }

    // Display any errors or warnings to the user
    if (errors.length > 0) {
      window.alert(
        "Project created successfully!\n\nNote:\n" + errors.join("\n"),
      );
    }

    // All done, return the AWS node
    return GlobalVariables.currentAWSnode;
  };

  /** forkProject takes care of making the octokit request for the authenticated user to make a copy of a not owned repo */
  const forkProject = async function (
    authorizedUserOcto,
    setForkBarVisible,
    setForkProgress,
    setRedirectType,
  ) {
    var owner = GlobalVariables.currentAWSnode.owner;
    var repo = GlobalVariables.currentAWSnode.repoName;
    try {
      if (owner === GlobalVariables.currentUser) {
        // Prevent forking your own project
        console.warn("You cannot fork your own project.");
        navigate(
          `/${GlobalVariables.currentAWSnode.owner}/${GlobalVariables.currentAWSnode.repoName}`,
        );
        return;
      }

      setForkBarVisible(true);
      setForkProgress(0);

      // Get original repo info
      const result = await authorizedUserOcto.request(
        "GET /repos/{owner}/{repo}",
        {
          owner: owner,
          repo: repo,
        },
      );
      setForkProgress(5);

      // Create the fork
      await authorizedUserOcto.rest.repos.createFork({
        owner: owner,
        repo: repo,
      });
      setForkProgress(50);

      // Poll for the fork to be available under the new user
      const forkOwner = GlobalVariables.currentUser;
      const forkRepo = result.data.name;
      let forkData = null;
      let attempts = 0;
      const maxAttempts = 10;
      const delay = (ms) => new Promise((res) => setTimeout(res, ms));
      while (attempts < maxAttempts) {
        try {
          const forkResult = await authorizedUserOcto.request(
            "GET /repos/{owner}/{repo}",
            {
              owner: forkOwner,
              repo: forkRepo,
            },
          );
          forkData = forkResult.data;
          break;
        } catch (err) {
          // Not ready yet
          await delay(1500);
          attempts++;
        }
      }
      if (!forkData) {
        throw new Error("Forked repository not found after waiting.");
      }

      // Prepare forkedNodeBody with fork's metadata
      let searchField = (forkData.name + " " + forkOwner).toLowerCase();
      let forkedNodeBody = {
        owner: forkOwner,
        ranking: forkData.stargazers_count,
        description: forkData.description,
        searchField: searchField,
        repoName: forkData.name,
        forks: forkData.forks_count,
        topics: forkData.topics || [],
        readme:
          "https://raw.githubusercontent.com/" +
          forkOwner +
          "/" +
          forkData.name +
          "/master/README.md?sanitize=true",
        contentURL:
          "https://raw.githubusercontent.com/" +
          forkOwner +
          "/" +
          forkData.name +
          "/master/project.abundance?sanitize=true",
        githubMoleculesUsed: [],
        parentRepo: owner + "/" + repo,
        svgURL:
          "https://raw.githubusercontent.com/" +
          forkOwner +
          "/" +
          forkData.name +
          "/master/project.svg?sanitize=true",
        dateCreated: forkData.created_at,
        html_url: "https://github.com/" + forkOwner + "/" + forkData.name,
      };

      setForkProgress(75);
      const apiUrl =
        "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage//post-new-project";
      await fetch(apiUrl, {
        method: "POST",
        body: JSON.stringify(await withGitHubToken(forkedNodeBody)),
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      });

      setForkProgress(100);
      GlobalVariables.currentAWSnode = forkedNodeBody;
      setRedirectType && setRedirectType(null);
      setTimeout(() => {
        setForkBarVisible && setForkBarVisible(false);
      }, 1000);

      navigate(`/${forkOwner}/${forkData.name}`);
    } catch (error) {
      console.error("Error during forking the repository:", error);
      setNotification(
        error?.message || "Error forking the repository. Please try again.",
      );
      setRedirectType && setRedirectType(null);
      setForkBarVisible && setForkBarVisible(false);
    }
  };

  const searchGithubMolecules = (molecule) => {
    return new Promise((resolve, reject) => {
      try {
        const githubMoleculeUsedList = [];

        function recursiveSearch(molecule) {
          // Check if the molecule has nodes
          if (
            !molecule.nodesOnTheScreen ||
            !Array.isArray(molecule.nodesOnTheScreen)
          ) {
            return;
          }
          // Iterate through each node in the molecule
          molecule.nodesOnTheScreen.forEach((node) => {
            if (node.atomType === "GitHubMolecule") {
              // Add to the githubMoleculeUsedList if atomType is "Github molecule"
              if (node.parentRepo == null) return; // Safety check if parentRepo is null
              githubMoleculeUsedList.push({
                owner: node.parentRepo.owner,
                repoName: node.parentRepo.repoName,
              });
            } else if (node.atomType === "Molecule") {
              // Recursively search inside the nodes of this molecule
              recursiveSearch(node);
            }
          });
        }

        // Start the recursive search
        recursiveSearch(molecule);

        // Resolve the promise with the list of Github molecules
        resolve(githubMoleculeUsedList);
      } catch (error) {
        // Reject the promise if an error occurs
        reject(error);
      }
    });
  };

  /**
   * Duplicate the current project by creating a new repository
   * @param {object} authorizedUserOcto - Authenticated Octokit instance
   * @param {function} setDuplicateProjectBar - Progress bar callback
   * @param {string} customName - Custom name for the duplicated project (optional)
   * @param {function} setErrorNotification - Callback to set error notification message
   * @returns {object} The new project AWS node or null on error
   */
  const duplicateProject = async (
    authorizedUserOcto,
    setDuplicateProjectBar,
    customName = null,
  ) => {
    try {
      const currentRepo = GlobalVariables.currentRepo;
      const currentUser = GlobalVariables.currentUser;

      if (!currentRepo || !currentUser) {
        setNotification(
          "Cannot duplicate project: No active project or user not authenticated.",
        );
        return null;
      }

      // Use custom name or generate new project name with "-copy" suffix
      let newRepoName = customName || currentRepo.name + "-copy";

      // Check if name already exists and increment if needed (only if using default name)
      if (!customName) {
        let nameExists = true;
        let counter = 1;
        while (nameExists) {
          try {
            await authorizedUserOcto.request("GET /repos/{owner}/{repo}", {
              owner: currentUser,
              repo: newRepoName,
            });
            // If we get here, repo exists, so try with a counter
            newRepoName = currentRepo.name + "-copy-" + counter;
            counter++;
          } catch (err) {
            // 404 means repo doesn't exist, so we can use this name
            if (err.status === 404) {
              nameExists = false;
            } else {
              throw err;
            }
          }
        }
      }

      setDuplicateProjectBar(5);

      // Create the new repository
      let newRepo;
      try {
        newRepo = await authorizedUserOcto.request("POST /user/repos", {
          name: newRepoName,
          description: currentRepo.description || "",
          headers: {
            "X-GitHub-Api-Version": "2022-11-28",
          },
        });
      } catch (err) {
        setNotification(
          "Error creating duplicate project. The project name might be taken.",
        );
        return null;
      }

      setDuplicateProjectBar(10);

      // Get all files from the current repository
      const filesToCopy = [
        "project.abundance",
        "BillOfMaterials.md",
        "README.md",
        "project.svg",
        ".gitattributes",
        "data.json",
        "LICENSE.txt",
      ];

      let copiedFiles = 0;
      const totalFiles = filesToCopy.length;

      // Copy each file from the original repo to the new repo
      for (const filePath of filesToCopy) {
        try {
          // Get file content from current repo
          const fileResponse = await authorizedUserOcto.request(
            "GET /repos/{owner}/{repo}/contents/{path}",
            {
              owner: currentRepo.owner.login,
              repo: currentRepo.name,
              path: filePath,
              ...openBranchRef(),
            },
          );

          let fileContent;
          if (
            !fileResponse.data.content ||
            fileResponse.data.content.length === 0
          ) {
            // Handle large files using download_url
            const contentResponse = await fetch(fileResponse.data.download_url);
            const rawContent = await contentResponse.text();
            fileContent = window.btoa(GlobalVariables.toBinaryStr(rawContent));
          } else {
            // Use the base64 content directly
            fileContent = fileResponse.data.content.replace(/\n/g, "");
          }

          // Create file in new repo
          await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
            owner: currentUser,
            repo: newRepo.data.name,
            path: filePath,
            message: `Copy ${filePath} from ${currentRepo.name}`,
            content: fileContent,
          });

          copiedFiles++;
          const progress = 10 + Math.floor((copiedFiles / totalFiles) * 70);
          setDuplicateProjectBar(progress);
        } catch (err) {
          console.error(`Error copying file ${filePath}:`, err);
          // Continue with other files even if one fails
        }
      }

      setDuplicateProjectBar(85);

      // Update the top molecule name in project.abundance to match the new project name
      try {
        // Get the current project.abundance file from the new repo
        const projectFileResponse = await authorizedUserOcto.request(
          "GET /repos/{owner}/{repo}/contents/{path}",
          {
            owner: currentUser,
            repo: newRepo.data.name,
            path: "project.abundance",
          },
        );

        let projectFileContent;
        projectFileContent = await fetchGitHubFileContent(
          projectFileResponse.data,
          { octokit: authorizedUserOcto },
        );

        // Parse the JSON
        const projectData = JSON.parse(projectFileContent);

        // Update the top molecule name to match the new project name
        if (projectData && projectData.name) {
          projectData.name = newRepo.data.name;
        }

        // Convert back to base64
        const updatedContent = window.btoa(
          GlobalVariables.toBinaryStr(JSON.stringify(projectData, null, 4)),
        );

        // Update the file in the new repo
        await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
          owner: currentUser,
          repo: newRepo.data.name,
          path: "project.abundance",
          message: `Update top molecule name to ${newRepo.data.name}`,
          content: updatedContent,
          sha: projectFileResponse.data.sha,
        });

        console.warn(
          `Updated top molecule name to ${newRepo.data.name} in duplicated project`,
        );
      } catch (err) {
        console.error("Error updating top molecule name:", err);
        // Continue even if this fails - project is still functional
      }

      setDuplicateProjectBar(90);

      // Copy topics if they exist
      if (currentRepo.topics && currentRepo.topics.length > 0) {
        try {
          await authorizedUserOcto.rest.repos.replaceAllTopics({
            owner: currentUser,
            repo: newRepo.data.name,
            names: currentRepo.topics,
          });
        } catch (err) {
          console.error("Error copying topics:", err);
        }
      }

      setDuplicateProjectBar(93);

      // Ensure GlobalVariables.topLevelMolecule is up to date by loading the duplicated project.abundance
      try {
        const projectFileResponse = await authorizedUserOcto.request(
          "GET /repos/{owner}/{repo}/contents/{path}",
          {
            owner: currentUser,
            repo: newRepo.data.name,
            path: "project.abundance",
          },
        );
        let projectFileContent;
        projectFileContent = await fetchGitHubFileContent(
          projectFileResponse.data,
          { octokit: authorizedUserOcto },
        );
        // Parse and update topLevelMolecule
        const projectData = JSON.parse(projectFileContent);
        GlobalVariables.topLevelMolecule = new Molecule(projectData);
      } catch (err) {
        console.error(
          "Error updating GlobalVariables.topLevelMolecule for AWS node:",
          err,
        );
      }

      // Populate githubMoleculesUsed using searchGithubMolecules
      let githubMoleculeUsedList = [];
      try {
        githubMoleculeUsedList = await searchGithubMolecules(
          GlobalVariables.topLevelMolecule,
        );
      } catch (err) {
        console.error("Error searching GitHub molecules for AWS node:", err);
      }

      // Create AWS node for the new project
      const newProjectBody = {
        owner: currentUser,
        description: newRepo.data.description || "",
        ranking: 0,
        searchField: (
          newRepo.data.name +
          " " +
          currentUser +
          " " +
          (newRepo.data.description || "")
        ).toLowerCase(),
        repoName: newRepo.data.name,
        forks: 0,
        topics: currentRepo.topics || [],
        html_url: newRepo.data.html_url,
        parentRepo: null,
        readme:
          "https://raw.githubusercontent.com/" +
          newRepo.data.full_name +
          "/master/README.md?sanitize=true",
        contentURL:
          "https://raw.githubusercontent.com/" +
          newRepo.data.full_name +
          "/master/project.abundance?sanitize=true",
        githubMoleculesUsed: githubMoleculeUsedList,
        svgURL:
          "https://raw.githubusercontent.com/" +
          newRepo.data.full_name +
          "/master/project.svg?sanitize=true",
        dateCreated: newRepo.data.created_at,
      };

      // Post new project to AWS database
      const apiUrl =
        "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/post-new-project";
      const postProjectResponse = await fetch(apiUrl, {
        method: "POST",
        body: JSON.stringify(await withGitHubToken(newProjectBody)),
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      });
      if (postProjectResponse.status !== 200) {
        throw new Error(
          `Failed to post new project: ${postProjectResponse.status}`,
        );
      }

      // Update user table
      const apiUpdateUserUrl =
        "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/USER-TABLE";
      const updateUserResponse = await fetch(apiUpdateUserUrl, {
        method: "POST",
        body: JSON.stringify(
          await withGitHubToken({
            user: currentUser,
            attributeUpdates: { numProjectsOwned: 1 },
            updateType: "SET",
          }),
        ),
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      });
      if (!updateUserResponse.ok) {
        throw new Error(
          `Failed to update user table: ${updateUserResponse.status}`,
        );
      }

      setDuplicateProjectBar(100);

      return newProjectBody;
    } catch (err) {
      console.error("Error duplicating project:", err);
      setNotification("Error duplicating project. Please try again.", "error");

      return null;
    }
  };

  /**
   * Rename an existing project by updating GitHub repository and AWS entry
   * @param {object} authorizedUserOcto - Authenticated Octokit instance
   * @param {string} newName - New name for the project
   * @param {function} setRenameProgress - Progress callback (0-100)
   * @returns {object|null} Updated AWS node or null on error
   */
  const renameProject = async (
    authorizedUserOcto,
    newName,
    setRenameProgress = () => {},
  ) => {
    try {
      const currentUser = GlobalVariables.currentUser;
      const currentAWSnode = GlobalVariables.currentAWSnode;
      const oldRepoName = currentAWSnode.repoName;
      const oldOwner = currentAWSnode.owner;

      if (!authorizedUserOcto || !currentUser) {
        window.alert("Missing required data for renaming project.");
        return null;
      }

      // Check if new name is the same as current
      if (newName === oldRepoName) {
        setNotification(
          "New project name is the same as the current name.",
          "warning",
        );
        return null;
      }

      setRenameProgress(10);

      // Rename the GitHub repository
      try {
        await authorizedUserOcto.rest.repos.update({
          owner: currentUser,
          repo: oldRepoName,
          name: newName,
        });
      } catch (err) {
        console.error("Error renaming GitHub repository:", err);
        setNotification(
          "Error renaming repository on GitHub. The name might already be taken or invalid. Please try a different name.",
          "error",
        );
        return null;
      }

      setRenameProgress(50);

      // Update project entry in AWS
      const updateKeysUrl =
        "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/update-project-keys";
      const updatedSearchField = (
        newName +
        " " +
        currentAWSnode.owner +
        " " +
        (currentAWSnode.description || "") +
        " " +
        currentAWSnode.topics?.join(" " || "")
      ).toLowerCase();

      const updateKeysResponse = await fetch(updateKeysUrl, {
        method: "POST",
        body: JSON.stringify(
          await withGitHubToken({
            oldOwner: oldOwner,
            oldRepoName: oldRepoName,
            newOwner: currentAWSnode.owner,
            newRepoName: newName,
            searchField: updatedSearchField,
            html_url: `https://github.com/${currentAWSnode.owner}/${newName}`,
            readMe: `https://raw.githubusercontent.com/${currentAWSnode.owner}/${newName}/master/README.md?sanitize=true`,
            contentURL: `https://raw.githubusercontent.com/${currentAWSnode.owner}/${newName}/master/project.abundance?sanitize=true`,
            svgURL: `https://raw.githubusercontent.com/${currentAWSnode.owner}/${newName}/master/project.svg?sanitize=true`,
          }),
        ),
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      });

      setRenameProgress(70);

      const updatedAWSnode = await updateKeysResponse.json();
      setRenameProgress(75);

      // Update the top molecule name in project.abundance to match the new project name
      try {
        // Get the current project.abundance file
        const projectFileResponse = await authorizedUserOcto.request(
          "GET /repos/{owner}/{repo}/contents/{path}",
          {
            owner: currentUser,
            repo: newName,
            path: "project.abundance",
          },
        );

        let projectFileContent;
        projectFileContent = await fetchGitHubFileContent(
          projectFileResponse.data,
          { octokit: authorizedUserOcto },
        );

        // Parse the JSON
        const projectData = JSON.parse(projectFileContent);

        // Update the top molecule name to match the new project name
        if (projectData && projectData.name) {
          projectData.name = newName;
        }

        // Convert back to base64
        const updatedContent = window.btoa(
          GlobalVariables.toBinaryStr(JSON.stringify(projectData, null, 4)),
        );

        // Update the file in the repo
        await authorizedUserOcto.rest.repos.createOrUpdateFileContents({
          owner: currentUser,
          repo: newName,
          path: "project.abundance",
          message: `Update top molecule name to ${newName}`,
          content: updatedContent,
          sha: projectFileResponse.data.sha,
        });
      } catch (err) {
        console.error("Error updating top molecule name:", err);
        // Continue even if this fails - project is still functional
      }

      setRenameProgress(90);
      // Update global variables
      GlobalVariables.currentAWSnode = updatedAWSnode;
      GlobalVariables.currentRepoName = newName;
      // Update the in-memory top molecule name to reflect the rename
      if (GlobalVariables.topLevelMolecule) {
        GlobalVariables.topLevelMolecule.name = newName;
      }
      /*if (GlobalVariables.currentRepo) {
          GlobalVariables.currentRepo.name = newName;
        }*/

      setRenameProgress(100);
      return updatedAWSnode;
    } catch (err) {
      console.error("Error renaming project:", err);
      window.alert(
        "An error occurred while renaming the project. Please try again.",
      );
      return null;
    }
  };

  /**
   * Validates if the current GitHub token is still valid
   */
  const validateGitHubToken = async (octokit) => {
    try {
      await octokit.request("GET /user");
      return true;
    } catch (error) {
      console.warn("GitHub token validation failed:", error.message);
      return false;
    }
  };

  /**
   * Handles authentication errors by redirecting to re-authentication
   */
  const handleAuthenticationError = (error, saveType, currentProjectRep) => {
    console.error("Authentication error during save:", error);

    // Show user-friendly error message
    setNotification(
      `Save failed due to expired login. You will be redirected to re-authenticate.`,
      "error",
    );
    setTimeout(() => {
      authRedirectHandler({
        authType: "reauth",
        currentProjectRep,
        returnTo: `/${GlobalVariables.currentAWSnode.owner}/${GlobalVariables.currentAWSnode.repoName}`,
      });
    }, 2000);
  };

  /**
   * Generate a PNG thumbnail for the project from the mesh
   */
  const generateProjectThumbnail = async () => {
    // Generate a PNG thumbnail for the project
    if (GlobalVariables.topLevelMolecule.value == null) {
      console.warn(
        "No top level molecule value found for thumbnail generation.",
      );
      return null;
    }

    try {
      const value = GlobalVariables.topLevelMolecule.value;
      const context = GlobalVariables.topLevelMolecule.getContext();
      // Low-priority job; reuses the displayed mesh when it is already cached.
      const meshTask = GlobalVariables.displayScheduler
        ? GlobalVariables.displayScheduler.run(
            "generateDisplayMesh",
            [value, context],
            meshKey(value, context),
          )
        : GlobalVariables.pool
            .proxy()
            .then((worker) => worker.generateDisplayMesh(value, context));
      const mesh = await meshTask.then((result) => result.mesh);

      if (!mesh) {
        console.warn("No mesh generated for thumbnail");
        return null;
      }

      // Generate PNG from mesh
      const pngDataUrl = await generateMeshPNG(mesh);
      console.log("Generated project thumbnail PNG data URL:", pngDataUrl);
      return pngDataUrl;
    } catch (error) {
      console.error("Error generating project thumbnail:", error);
      return null;
    }
  };

  /**
   * Create a commit as part of saving. Identical trees are successful no-ops:
   * skip AWS (which updates dateModified), but let saveProject refresh its baseline.
   */
  const createCommit = async function (
    octokit,
    { owner, repo, base, changes },
    updateSaveProgress,
    saveType = "Auto Save",
    setErrorNotification,
    finalPNG,
  ) {
    try {
      updateSaveProgress(35);
      if (!base) {
        const repoResponse = await octokit.request(
          "GET /repos/{owner}/{repo}",
          {
            owner: owner,
            repo: repo,
          },
        );

        let htmlURL = repoResponse.data.html_url;
        const privateRepo = repoResponse.data.private
          ? repoResponse.data.private
          : false;
        updateSaveProgress(40);

        // A project whose owner switched branches saves to that branch
        const defaultBranch = repoResponse.data.default_branch;
        const openBranch = GlobalVariables.currentBranch;
        const onDefaultBranch = !openBranch || openBranch === defaultBranch;
        base = onDefaultBranch ? defaultBranch : openBranch;

        // Keep the GitHub repository's description in step with the project's.
        // GitHub rejects control characters and anything over its length
        // limit, so collapse newlines and clip older, longer descriptions.
        const description = toGitHubDescription(
          GlobalVariables.currentAWSnode.description,
        );
        if (
          description &&
          description !== (repoResponse.data.description || "")
        ) {
          try {
            await octokit.rest.repos.update({ owner, repo, description });
          } catch (err) {
            // Non-critical: the project itself still saves.
            console.error("Error updating the GitHub description:", err);
          }
        }

        updateSaveProgress(50);

        // Commit every file in one commit through the Git Data API
        // (blobs → tree → commit → ref). The Contents API makes one commit per
        // file, including empty commits for files that haven't changed, and
        // can't handle files over ~1 MB.
        const commitViaGitDataApi = async () => {
          const files = Object.entries(changes.files);
          let processed = 0;

          // 1. Create blobs for each non-null file and build the tree entries.
          // Blobs don't depend on the branch head, so they survive a retry.
          const treeEntries = [];
          for (const [path, fileContent] of files) {
            if (fileContent == null) {
              // Signal deletion by including the path with sha: null.
              treeEntries.push({
                path,
                mode: "100644",
                type: "blob",
                sha: null,
              });
            } else {
              // PNG content is already base64-encoded from the canvas
              const blobResponse = await octokit.rest.git.createBlob({
                owner,
                repo,
                content: fileContent,
                encoding: path === "project.png" ? "base64" : "utf-8",
              });
              treeEntries.push({
                path,
                mode: "100644",
                type: "blob",
                sha: blobResponse.data.sha,
              });
            }

            processed += 1;
            updateSaveProgress(
              50 + Math.floor((processed / Math.max(files.length, 1)) * 20),
            );
          }

          const projectEntry = treeEntries.find(
            ({ path }) => path === "project.abundance",
          );
          const projectSha = projectEntry?.sha;

          const maxAttempts = 3;
          for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            // 2. Resolve the current HEAD commit and its tree. GitHub lets the
            // browser cache this for 60 seconds, which would hand a save made
            // within a minute of the last one the old head, and every retry
            // would be rejected as not a fast forward.
            const refResponse = await octokit.rest.git.getRef({
              owner,
              repo,
              ref: `heads/${base}`,
              request: {
                fetch: (url, options) =>
                  fetch(url, { ...options, cache: "no-store" }),
              },
            });
            const currentCommitSha = refResponse.data.object.sha;
            const commitResponse = await octokit.rest.git.getCommit({
              owner,
              repo,
              commit_sha: currentCommitSha,
            });
            const currentTreeSha = commitResponse.data.tree.sha;

            // The version history lists the commits that change the project
            // file. A version named with nothing new to save has to be one, so
            // its file ends in a line break or not, whichever GitHub's doesn't.
            if (isNamedVersion(changes.commit)) {
              const savedTree = await octokit.rest.git.getTree({
                owner,
                repo,
                tree_sha: currentTreeSha,
              });
              const savedSha = savedTree.data.tree.find(
                ({ path }) => path === "project.abundance",
              )?.sha;
              projectEntry.sha = projectSha;
              if (savedSha === projectSha) {
                const blob = await octokit.rest.git.createBlob({
                  owner,
                  repo,
                  content: `${changes.files["project.abundance"]}\n`,
                  encoding: "utf-8",
                });
                projectEntry.sha = blob.data.sha;
              }
            }

            // 3. Create a new tree that extends the current tree with our changes.
            const newTreeResponse = await octokit.rest.git.createTree({
              owner,
              repo,
              tree: treeEntries,
              base_tree: currentTreeSha,
            });

            // Nothing differs from what's on GitHub: don't make an empty commit.
            if (newTreeResponse.data.sha === currentTreeSha) {
              return { committed: false };
            }

            // 4. Create the commit.
            const newCommitResponse = await octokit.rest.git.createCommit({
              owner,
              repo,
              message: changes.commit,
              tree: newTreeResponse.data.sha,
              parents: [currentCommitSha],
            });

            // 5. Fast-forward the branch ref to the new commit. If the branch
            // moved since step 2, rebuild on the new head and try again.
            try {
              await octokit.rest.git.updateRef({
                owner,
                repo,
                ref: `heads/${base}`,
                sha: newCommitResponse.data.sha,
                force: false,
              });
              return { committed: true };
            } catch (error) {
              if (
                (error?.status === 409 || error?.status === 422) &&
                attempt < maxAttempts
              ) {
                continue;
              }
              throw error;
            }
          }
        };

        const result = await commitViaGitDataApi();

        updateSaveProgress(80);
        if (!result.committed) {
          console.log("Project already matches GitHub. AWS update skipped.");
          return result;
        }

        // The index describes the project as everyone sees it, which is its
        // default branch
        if (!onDefaultBranch) {
          console.log(`Saved to the ${base} branch. Index update skipped.`);
          return result;
        }

        // A restricted record has no description or topics. Saving from it
        // would blank them in the index, so load the full record first, and
        // if that still isn't possible, leave the index as it is this time.
        if (isRestrictedNode(GlobalVariables.currentAWSnode)) {
          const fullNode = await fetchFullProjectNode(owner, repo);
          if (!fullNode) {
            console.warn(
              "Project committed to GitHub. Index update skipped: its details couldn't be loaded.",
            );
            return result;
          }
          GlobalVariables.currentAWSnode = fullNode;
        }

        const githubMoleculeUsedList = await searchGithubMolecules(
          GlobalVariables.topLevelMolecule,
        );

        // Extract Input atoms from the molecule
        const projectInputs = GlobalVariables.topLevelMolecule.nodesOnTheScreen
          .filter((atom) => atom.atomType === "Input")
          .map((inputAtom) => ({
            name: inputAtom.name || "Unnamed",
            type: inputAtom.type || "number",
          }));

        /*aws dynamo update-item lambda, also updates dateModified on aws side*/
        const apiUpdateUrl =
          "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/update-item";
        let topicString = GlobalVariables.currentAWSnode.topics.join(" ");
        let searchField = (
          repo +
          " " +
          owner +
          " " +
          GlobalVariables.currentAWSnode.description +
          " " +
          topicString
        ).toLowerCase();

        const attributeUpdates = {
          ranking: 0,
          privateRepo: privateRepo,
          html_url: htmlURL,
          searchField: searchField,
          githubMoleculesUsed: githubMoleculeUsedList,
          description: GlobalVariables.currentAWSnode.description,
          topics: GlobalVariables.currentAWSnode.topics,
          projectInputs: projectInputs,
        };

        // Only update pngURL if user hasn't manually set a thumbnail
        if (finalPNG && !GlobalVariables.currentAWSnode.userSetAsThumbnail) {
          const pngUrl = `https://raw.githubusercontent.com/${owner}/${repo}/main/project.png`;
          attributeUpdates.pngURL = pngUrl;
          attributeUpdates.userSetAsThumbnail = false; // Reset userSetAsThumbnail to false since we're updating the thumbnail
        } else if (GlobalVariables.currentAWSnode.userSetAsThumbnail) {
          // Record it for thumbnails found only in GitHub's history
          attributeUpdates.userSetAsThumbnail = true;
        }

        const updateResponse = await fetch(apiUpdateUrl, {
          method: "POST",
          body: JSON.stringify(
            await withGitHubToken({
              owner: owner,
              repoName: repo,
              attributeUpdates: attributeUpdates,
            }),
          ),
          headers: {
            "Content-type": "application/json; charset=UTF-8",
          },
        });
        if (!updateResponse.ok) {
          throw new Error(
            `Project committed to GitHub, but AWS metadata update failed: ${updateResponse.status} ${updateResponse.statusText}`,
          );
        }

        console.warn("Project saved on git and aws updated");
        return result;
      }
    } catch (error) {
      console.error("Error during commit creation:", error);

      // Check if this is an authentication error
      if (error.status === 401 || error.message.includes("Bad credentials")) {
        const projectRep = JSON.stringify({
          atoms: jsonRepOfProject,
          timestamp: Date.now(),
          source: "reauthentication-recovery",
          lastSaveAttempt: null,
          deserializedProject: jsonRepOfProject,
        });
        handleAuthenticationError(error, saveType, projectRep);
      } else {
        // Handle other errors
        if (setErrorNotification) {
          setErrorNotification(
            `Save failed: ${error.message || "Unknown error occurred"}`,
          );
        }
        updateSaveProgress(0); // Reset save progress
      }

      throw error; // Re-throw to let calling function handle it
    }
  };

  /**
   * Saves project by making a commit to the Github repository.
   * @param {Function} setSaveProgress - Function to update save progress
   * @param {string} typeSave - Type of save operation
   * @param {boolean} forceSave - If true, bypasses the "no changes" check
   * @param {object} meshRef - Reference to the mesh (deprecated, kept for backwards compatibility)
   * @param {Function} setErrorNotification - Function to set error notifications (optional)
   * @param {Function} onSaveStart - Callback invoked only if changes are detected and save will proceed
   */
  const saveProject = useCallback(
    async (
      setSaveProgress,
      typeSave,
      forceSave = false,
      meshRef = null,
      setErrorNotification = null,
      onSaveStart = null,
    ) => {
      // Create a wrapper for setSaveProgress that prevents regression
      // This ensures the progress bar never goes backwards
      // Exception: always allow resetting to 0 (intentional error/reset state)
      const updateSaveProgress = (newProgress) => {
        // Always allow explicit reset to 0
        if (newProgress === 0) {
          currentSaveProgress.current = 0;
          setSaveProgress(0);
          return;
        }
        // For normal updates, only allow progression forward
        if (newProgress >= currentSaveProgress.current) {
          currentSaveProgress.current = newProgress;
          setSaveProgress(newProgress);
        }
      };

      let saveLockAcquired = false;
      let saveIsOver;
      try {
        // Reset progress tracker for this save operation
        currentSaveProgress.current = 0;

        if (saveInProgress.current) {
          if (typeSave === "Auto Save") {
            return;
          }

          const message =
            "Save already in progress. Please wait for it to finish.";
          setNotification(message, "warning");
          return;
        }

        saveInProgress.current = true;
        saveLockAcquired = true;
        lastSave.current = new Promise((resolve) => {
          saveIsOver = resolve;
        });

        // A fork sync is replacing the project on GitHub and will reopen it;
        // saving the old project now would undo the sync
        if (GlobalVariables.forkSyncInProgress) {
          if (typeSave !== "Auto Save") {
            setNotification(
              "Save blocked: syncing with the original project. Try again once it has reloaded.",
              "error",
            );
          }
          return;
        }

        // Block the save if the project is still loading/deserializing to prevent
        // saving an incomplete project structure that would wipe out atoms on load
        if (GlobalVariables.projectIsLoading) {
          if (typeSave !== "Auto Save") {
            setNotification(
              "Save blocked: project is still loading. Please wait for the project to finish loading before saving.",
              "error",
            );
          }
          return;
        }

        // A project opened from GitHub starts as an empty placeholder that its
        // project file is loaded into. If that load never finished (it
        // failed, or the page reloaded part way), saving would commit the
        // empty placeholder over the project on GitHub.
        const topMolecule = GlobalVariables.topLevelMolecule;
        const openProjectKey = `${GlobalVariables.currentAWSnode?.owner}/${GlobalVariables.currentAWSnode?.repoName}`;
        if (
          !topMolecule?.topLevel &&
          topMolecule?.loadedProjectKey !== openProjectKey
        ) {
          if (typeSave !== "Auto Save") {
            setNotification(
              "Save blocked: this project hasn't loaded. Reload the page to load it before saving.",
              "error",
            );
          }
          return;
        }

        // Autosave waits while the model is computing: mid-compute, wired input
        // values are missing, so a save would commit a broken snapshot. An atom
        // that never finishes mustn't block saving forever, so it waits at most
        // MAX_DEFERRED_AUTOSAVES intervals.
        if (typeSave === "Auto Save") {
          if (
            isModelComputing() &&
            deferredAutosaves.current < MAX_DEFERRED_AUTOSAVES
          ) {
            deferredAutosaves.current += 1;
            return;
          }
          deferredAutosaves.current = 0;
        }

        //We only want to save if something has actually changed since the last save
        var jsonRepOfProject = serializeProject();

        // Add filetypeVersion before change detection so it's consistent
        jsonRepOfProject.filetypeVersion = 1;

        //Don't save again if nothing has changed since the project was
        //loaded or last committed (unless forceSave is true)
        const projectKey = `${GlobalVariables.currentAWSnode?.owner}/${GlobalVariables.currentAWSnode?.repoName}`;
        const currentSerialized = serializeProjectForChangeDetection(
          GlobalVariables.topLevelMolecule,
          jsonRepOfProject,
        );
        const lastSaved = GlobalVariables.lastSavedProject;
        // The BOM is compiled once the model is ready. Until then there is
        // none, and the BOM file on GitHub is left alone.
        const bomContent = Array.isArray(
          GlobalVariables.topLevelMolecule.compiledBom,
        )
          ? GlobalVariables.topLevelMolecule.formatBom()
          : null;
        const hasChanges = hasProjectChanges(
          lastSaved,
          projectKey,
          currentSerialized,
          bomContent,
        );
        if (!forceSave && !hasChanges) {
          console.warn("No changes detected since last save. Save skipped.");
          return;
        }

        // Saving is off while parts of the project can't be built
        const unknownAtoms = unknownAtomsMessage(topMolecule);
        if (unknownAtoms) {
          setNotification(`Not saved. ${unknownAtoms}`, "error", 15000);
          return;
        }

        // Invoke the onSaveStart callback if provided - this is called only if we pass the change detection
        if (onSaveStart && typeof onSaveStart === "function") {
          onSaveStart();
        }

        // First validate the GitHub token
        if (authorizedUserOcto) {
          const isTokenValid = await validateGitHubToken(authorizedUserOcto);
          if (!isTokenValid) {
            const projectRep = JSON.stringify({
              atoms: jsonRepOfProject,
              timestamp: Date.now(),
              source: "reauthentication-recovery",
              lastSaveAttempt: null,
              deserializedProject: jsonRepOfProject,
            });
            handleAuthenticationError(
              new Error("GitHub token has expired"),
              typeSave,
              projectRep,
            );
            return;
          }
        }

        updateSaveProgress(5); //Set the state to 5% to show the progress bar

        let finalPNG = null;
        // Generate a PNG thumbnail for user saves, unless the user set their own
        if (
          typeSave !== "Auto Save" &&
          !(await hasUserSetThumbnail(
            octokitRef.current,
            GlobalVariables.currentUser,
            GlobalVariables.currentAWSnode.repoName,
          ))
        ) {
          finalPNG = await generateProjectThumbnail().catch((error) => {
            console.error(
              "Error generating final project thumbnail PNG: ",
              error,
            );
          });
        }
        console.log("Final PNG generated for save:", finalPNG);

        updateSaveProgress(10);
        // Reuse the already serialized project data instead of serializing again
        const rawProjectContent = JSON.stringify(jsonRepOfProject, null, 2);
        const encodedProject = encodeProjectContentForGitHub(rawProjectContent);
        const projectContent = encodedProject.content;
        var readmeHeader =
          "###### Note: Do not edit this file directly, it is automatically generated from the CAD model";

        var readmeContent =
          readmeHeader +
          "\n\n" +
          "# " +
          GlobalVariables.currentAWSnode.repoName +
          "\n\n![](/project.png)\n\n";

        // Automatically document top-level molecule inputs
        if (
          GlobalVariables.topLevelMolecule &&
          GlobalVariables.topLevelMolecule.inputs &&
          GlobalVariables.topLevelMolecule.inputs.length > 0
        ) {
          readmeContent += "## Inputs\n\n";
          GlobalVariables.topLevelMolecule.inputs.forEach((input) => {
            readmeContent += `- **${input.name}** (${input.valueType})\n`;
          });
          readmeContent += "\n\n";
        }

        updateSaveProgress(20);

        let readMeRequestResult =
          await GlobalVariables.topLevelMolecule.requestReadme();

        let readMeTextArray = " ";

        readMeRequestResult.forEach((item) => {
          readMeTextArray = readMeTextArray.concat(item["readMeText"]) + "\n\n";
        });
        readmeContent = readmeContent + "\n\n" + readMeTextArray + "\n\n";

        /** File object to commit */
        let filesObject = {
          "README.md": readmeContent,
          "project.abundance": projectContent,
        };
        if (bomContent != null) {
          filesObject["BillOfMaterials.md"] = bomContent;
        }

        /* add any new SVGs to the project change files*/
        const readmeSVGs = readMeRequestResult;
        let backupProjectSVG;
        if (readmeSVGs) {
          readmeSVGs.forEach((item) => {
            if (item.svg != null) {
              filesObject["readme" + item.uniqueID + ".svg"] = item.svg;
              backupProjectSVG = item.svg;
            }
          });
        }

        // Helper function to check if an SVG is valid and has content
        const isValidSVG = (svg) => {
          if (!svg) return false;
          // Check if SVG is empty (has no paths or other content between svg tags)
          // An empty SVG looks like: <svg viewBox="..." xmlns="..."></svg>
          const hasContent =
            svg.includes("<path") ||
            svg.includes("<circle") ||
            svg.includes("<rect") ||
            svg.includes("<line") ||
            svg.includes("<polygon") ||
            svg.includes("<polyline");
          return hasContent;
        };

        // Add auto-generated PNG thumbnail if available (unless user has manually set one)
        if (finalPNG && !GlobalVariables.currentAWSnode.userSetAsThumbnail) {
          const pngBase64 = extractBase64FromDataURL(finalPNG);
          filesObject["project.png"] = pngBase64;
        }
        // Only update project SVG thumbnail if a valid one has been generated
        // (keeping existing SVG logic for backwards compatibility)
        const thumbnailToUse =
          finalPNG && !GlobalVariables.currentAWSnode.userSetAsThumbnail
            ? finalPNG
            : backupProjectSVG && isValidSVG(backupProjectSVG)
              ? backupProjectSVG
              : null;
        if (thumbnailToUse && isValidSVG(thumbnailToUse)) {
          filesObject["project.svg"] = thumbnailToUse;
        }
        // If no valid thumbnail was generated, don't include project.svg in the commit
        // This preserves the existing thumbnail in the repository

        // Add .gitattributes to prevent merge conflicts on binary thumbnails
        // merge=ours means Git always keeps the local version, preventing conflicts in PRs
        filesObject[".gitattributes"] =
          "project.png linguist-generated=true merge=ours\nproject.svg linguist-generated=true merge=ours\n";

        updateSaveProgress(30);

        // Use the current authorizedUserOcto from ref, not closure or parameter
        const result = await createCommit(
          octokitRef.current,
          {
            owner: GlobalVariables.currentUser,
            repo: GlobalVariables.currentAWSnode.repoName,
            changes: {
              files: filesObject,
              commit: typeSave ? typeSave : "Auto Save",
            },
          },
          updateSaveProgress,
          typeSave,
          setErrorNotification,
          finalPNG,
        );

        // Record the authored snapshot captured before the request, so edits
        // made while saving remain detectable. Failed saves don't advance it.
        GlobalVariables.lastSavedProject = {
          projectKey,
          json: currentSerialized,
          bom:
            bomContent ??
            (lastSaved?.projectKey === projectKey ? lastSaved.bom : undefined),
        };

        if (typeSave !== "Auto Save") {
          // Sweep is best-effort and can take a long time (up to a minute). Don't await, just let it run
          // in the background and mark save as completed.
          sweepCacheWhenIdle(GlobalVariables.topLevelMolecule);
        }

        updateSaveProgress(100);
        return result;
      } catch (error) {
        console.error("Error during project save:", error);
        // The createCommit function already handles authentication errors,
        // so we only need to handle other types of errors here
        if (
          !error.message.includes("Bad credentials") &&
          error.status !== 401
        ) {
          setNotification(
            `Save failed: ${error.message || "Unknown error occurred"}`,
            "error",
          );
        }

        // Reset progress on error (guard allows 0 anytime as intentional reset)
        updateSaveProgress(0);
      } finally {
        if (saveLockAcquired) {
          saveInProgress.current = false;
          saveIsOver();
        }
      }
    },
    [],
  );

  const value = {
    size,
    setSize,
    cad,
    loadProject,
    loadProjectManager,
    createProject,
    duplicateProject,
    forkProject,
    renameProject,
    searchGithubMolecules,
    saveProject,
    waitForSave,
    // Phase 2: Loading orchestration exports
    loadingProject,
    setLoadingProject,
    currentProject,
    setCurrentProject,
    projectSource,
    setProjectSource,
    loadError,
    setLoadError,
    previousProjectKey,
    setIsReauthentication,
    setIsReturningFromMode,
  };
  return (
    <ProjectContext.Provider value={value}>
      {children}
      {loadError && (
        <ProjectLoadError
          projectKey={`${loadError.owner}/${loadError.repoName}`}
          message={loadError.message}
          onRetry={() =>
            loadProjectManager(loadError.owner, loadError.repoName, {
              branch: loadError.branch,
            })
          }
        />
      )}
    </ProjectContext.Provider>
  );
}

/**
 * The ProjectContext, or null outside a ProjectProvider (the version history
 * page has none), for components that work with or without one.
 */
export function useOptionalProject() {
  return useContext(ProjectContext) ?? null;
}

/**
 * Hook to use the ProjectContext
 */
export function useProject() {
  const context = useContext(ProjectContext);
  if (!context) {
    throw new Error("useProject must be used within a ProjectProvider");
  }
  return context;
}
