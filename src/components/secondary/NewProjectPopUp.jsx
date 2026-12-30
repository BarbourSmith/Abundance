import { useState, useRef } from "react";
import { licenses } from "../../js/licenseOptions.js";
import GlobalVariables from "../../js/globalvariables.js";
import { useNavigate } from "react-router-dom";
import CreatableSelect from "react-select/creatable";
import topics from "../../js/maslowTopics.js";
import { useProject } from "../../contexts/index.js";
import { convertToGithubName } from "../../js/projectNameUtils.js";
import { MAX_PROJECT_DESCRIPTION_LENGTH } from "../../agent/tools.js";

import AppWindow, { Row, tagSelectProps } from "./AppWindow.jsx";

// Helper function to validate project name
const validateProjectName = (name) => {
  const errors = [];

  if (!name || name.trim() === "") {
    errors.push("Project name cannot be empty");
    return errors;
  }

  // Convert spaces to underscores for GitHub compatibility
  const githubName = convertToGithubName(name);

  // Check for invalid characters (GitHub allows alphanumeric, dots, underscores, and hyphens)
  if (!/^[a-zA-Z0-9._-]+$/.test(githubName)) {
    errors.push(
      "Project name can only contain letters, numbers, dots, underscores, and hyphens",
    );
  }

  // Check if starts/ends with hyphen
  if (githubName.startsWith("-") || githubName.endsWith("-")) {
    errors.push("Project name cannot start or end with a hyphen");
  }

  // Check length
  if (githubName.length > 100) {
    errors.push("Project name must be 100 characters or less");
  }

  return errors;
};

// Helper function to validate and sanitize topics
const validateTopics = (topics) => {
  const errors = [];
  const sanitized = [];

  topics.forEach((topic) => {
    const topicValue = topic.value || topic;

    // Convert to lowercase (GitHub requirement)
    const lowerTopic = topicValue.toLowerCase();

    // Check for spaces
    if (lowerTopic.includes(" ")) {
      errors.push(`Tag "${topicValue}" contains spaces (they will be removed)`);
    }

    // Remove spaces and special characters, keep only letters, numbers, and hyphens
    const cleaned = lowerTopic.replace(/[^a-z0-9-]/g, "");

    // Check if starts with hyphen
    if (cleaned.startsWith("-")) {
      errors.push(`Tag "${topicValue}" cannot start with a hyphen`);
      return;
    }

    // Check length
    if (cleaned.length > 50) {
      errors.push(`Tag "${topicValue}" is too long (max 50 characters)`);
      return;
    }

    // Check if anything remains after cleaning
    if (cleaned.length === 0) {
      errors.push(`Tag "${topicValue}" contains only invalid characters`);
      return;
    }

    if (cleaned !== topicValue) {
      errors.push(`Tag "${topicValue}" should be changed to "${cleaned}"`);
    }

    sanitized.push(cleaned);
  });

  return { errors, sanitized };
};

/**
 * The form for a new project, or for exporting the open molecule to a project
 * of its own (`exporting`).
 */
const NewProjectPopUp = ({ setExportPopUp, authorizedUserOcto, exporting }) => {
  const navigate = useNavigate();
  const projectRef = useRef();
  const projectTopicRef = useRef();
  const projectDescriptionRef = useRef();
  const projectLicenseRef = useRef();
  const projectUnitsRef = useRef();
  const [pending, setPending] = useState(false); // useFormStatus(); in the future
  const [validationErrors, setValidationErrors] = useState([]);

  //Progress bar for creating a new project
  const [newProjectBar, setNewProjectBar] = useState(0);
  const { createProject } = useProject();

  /* Validate project name field */
  const validateNameField = () => {
    const projectName = projectRef.current.value.replace(/\//g, "");
    const nameErrors = validateProjectName(projectName);
    if (nameErrors.length > 0) {
      setValidationErrors(nameErrors);
    } else {
      setValidationErrors([]);
    }
  };

  /* Validate topic field */
  const validateTopicField = () => {
    const projectTopicArray = projectTopicRef.current.getValue();
    const projectTopic = [];
    projectTopicArray.forEach((topic) => {
      projectTopic.push(topic[`value`]);
    });
    const topicValidation = validateTopics(projectTopic);
    if (topicValidation.errors.length > 0) {
      setValidationErrors(topicValidation.errors);
    } else {
      setValidationErrors([]);
    }
  };

  /* Handle key press in form fields */
  const handleKeyDown = (e, fieldType) => {
    if (e.key === "Enter") {
      // The tag list adds its highlighted tag on Enter, unless we cancel it
      const tagField = fieldType === "topic" && projectTopicRef.current;
      if (tagField?.props.menuIsOpen && tagField.state.focusedOption) return;

      e.preventDefault(); // Prevent form submission on Enter

      // Validate the specific field
      if (fieldType === "name") {
        validateNameField();
      } else if (fieldType === "topic") {
        validateTopicField();
      }
    }
  };

  /* Handles form submission for create new/ export project form */
  const handleSubmit = async (e) => {
    e.preventDefault();

    const projectName = projectRef.current.value.replace(/\//g, "");
    const projectTopicArray = projectTopicRef.current.getValue();
    const projectDescription = projectDescriptionRef.current.value;
    const projectLicense = projectLicenseRef.current.value;
    const projectUnits = projectUnitsRef.current.value;

    // Validate project name
    const nameErrors = validateProjectName(projectName);

    // Validate and sanitize topics
    const projectTopic = [];
    projectTopicArray.forEach((topic) => {
      projectTopic.push(topic[`value`]);
    });
    const topicValidation = validateTopics(projectTopic);

    // Collect all validation errors
    const allErrors = [...nameErrors, ...topicValidation.errors];

    if (allErrors.length > 0) {
      setValidationErrors(allErrors);
      return; // Do not proceed with submission
    }

    // Clear any previous validation errors
    setValidationErrors([]);
    setPending(true);

    // Convert project name for GitHub (spaces to underscores)
    const githubProjectName = convertToGithubName(projectName);

    if (GlobalVariables.currentMolecule) {
      var molecule = GlobalVariables.currentMolecule;
    }
    // Calls the create new project function and creates a new github repo with user input
    createProject(
      authorizedUserOcto,
      [
        githubProjectName,
        topicValidation.sanitized.length > 0
          ? topicValidation.sanitized
          : projectTopic,
        projectDescription,
        projectLicense,
        projectUnits,
      ],
      molecule,
      exporting,
      setNewProjectBar,
    )
      .then((project) => {
        setPending(false);
        if (!project) {
          setValidationErrors([
            "The project couldn't be created. The name may be taken, so try a different one.",
          ]);
          return;
        }
        setExportPopUp(false);
        navigate(
          `/${GlobalVariables.currentAWSnode.owner}/${GlobalVariables.currentAWSnode.repoName}`,
        );
      })
      .catch((error) => {
        console.error("Error creating project:", error);
        setPending(false);
        setValidationErrors([
          error?.message ||
            "Something went wrong while creating the project. Please try again.",
        ]);
      });
  };

  return (
    <AppWindow
      id="new-project"
      title={exporting ? "Export molecule to GitHub" : "New project"}
      onClose={() => setExportPopUp(false)}
      single
    >
      <form className="app-window-main" onSubmit={handleSubmit}>
        <div className="app-window-body">
          {validationErrors.length > 0 && (
            <div className="app-window-errors" role="alert">
              <strong>Check these first</strong>
              <ul>
                {validationErrors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </div>
          )}
          <Row label="Name" htmlFor="project-name">
            <input
              id="project-name"
              name="Project Name"
              type="text"
              autoComplete="off"
              data-autofocus
              ref={projectRef}
              required
              onKeyDown={(e) => handleKeyDown(e, "name")}
            />
          </Row>
          <Row label="Description" htmlFor="new-project-description">
            <input
              id="new-project-description"
              type="text"
              autoComplete="off"
              maxLength={MAX_PROJECT_DESCRIPTION_LENGTH}
              ref={projectDescriptionRef}
            />
          </Row>
          <Row label="Tags" htmlFor="new-project-tags">
            <CreatableSelect
              inputId="new-project-tags"
              defaultValue={[]}
              isMulti
              name="Project Topics"
              options={topics}
              ref={projectTopicRef}
              onKeyDown={(e) => handleKeyDown(e, "topic")}
              {...tagSelectProps}
            />
          </Row>
          <Row label="Units" htmlFor="new-project-units">
            <select id="new-project-units" ref={projectUnitsRef}>
              <option value="MM">MM</option>
              <option value="Inches">Inches</option>
              <option value="Unitless">Unitless</option>
            </select>
          </Row>
          <Row label="License" htmlFor="license-options">
            <select id="license-options" ref={projectLicenseRef}>
              {Object.keys(licenses).map((license) => (
                <option key={license} value={license}>
                  {license}
                </option>
              ))}
            </select>
          </Row>
        </div>
        <div className="app-window-foot">
          <button
            type="submit"
            className="app-window-button app-window-button-primary"
            disabled={pending}
          >
            {pending
              ? `${exporting ? "Exporting" : "Creating"}… ${newProjectBar}%`
              : exporting
                ? "Export to GitHub"
                : "Create project"}
          </button>
        </div>
      </form>
    </AppWindow>
  );
};

export default NewProjectPopUp;
