import React from "react";
import { useNavigate } from "react-router-dom";
import GlobalVariables from "../../js/globalvariables.js";
import { useAppState, useAuth, useRendering } from "../../contexts/index.js";
import GoUpLevelButton from "./GoUpLevelButton.jsx";
import CanvasSwitch from "./CanvasSwitch.jsx";
import RegisteredMark from "./RegisteredMark.jsx";
import MenuIcon from "../icons/MenuIcons.jsx";
import { useSetTopBarSlot } from "../../contexts/TopBarContext.jsx";

import "../../styles/TopBar.css";

const displayName = (molecule) =>
  molecule.topLevel && GlobalVariables.currentAWSnode?.repoName
    ? GlobalVariables.currentAWSnode.repoName
    : molecule.name;

/**
 * The open molecule and its parents. Clicking a parent goes up to it, and the
 * arrow after the path goes up one level.
 */
function MoleculePath() {
  const { setActiveAtom } = useAppState();

  const path = [];
  let molecule = GlobalVariables.currentMolecule;
  while (molecule) {
    path.unshift(displayName(molecule));
    molecule = molecule.parent;
  }

  const goUpTo = (name) => {
    while (
      GlobalVariables.currentMolecule &&
      !GlobalVariables.currentMolecule.topLevel &&
      GlobalVariables.currentMolecule.name !== name
    ) {
      GlobalVariables.currentMolecule.goToParentMolecule(name);
      setActiveAtom(GlobalVariables.currentMolecule);
    }
  };

  return (
    <nav
      id="molecule-path-link-div"
      className="top-bar-path"
      aria-label="Open molecule"
    >
      {path.map((name, index) => (
        <React.Fragment key={index}>
          {index > 0 && (
            <span className="top-bar-slash" aria-hidden="true">
              /
            </span>
          )}
          {index < path.length - 1 ? (
            <button
              type="button"
              className="top-bar-crumb"
              onClick={() => goUpTo(name)}
            >
              {name}
            </button>
          ) : (
            <span className="top-bar-crumb" aria-current="page">
              {name}
            </span>
          )}
        </React.Fragment>
      ))}
      {/* The switch beside the path leaves the Fabrication canvas */}
      {path.length > 1 && !GlobalVariables.currentMolecule.isFabrication && (
        <GoUpLevelButton />
      )}
    </nav>
  );
}

/**
 * The bar across the top of the app: the logo, the open molecule's path,
 * the status area (progress, notifications) and the buttons, passed as children.
 * `tag` says how the project is open when it can't be edited, and `onLeave`
 * replaces what the logo does. `project`, its name and owner, goes in the place
 * of the path where the project can't be opened up. Outside the editor,
 * `showName` puts Abundance's lettering there, with `back` after it. `branch`
 * names the branch the project is open on when it isn't the default one, and
 * with `onBranchClick` it's a button. With `setExpandedMenu`, which opens a side
 * menu, the bar has the switch between the design and its fabrication.
 */
export default function TopBar({
  tag,
  showPath = true,
  showName = false,
  project,
  back,
  branch,
  onBranchClick,
  onLeave,
  setExpandedMenu,
  children,
}) {
  const { userScopes } = useAuth();
  const { computingLabel } = useRendering();
  const setSlot = useSetTopBarSlot();
  const navigate = useNavigate();
  const privateAccess = !!userScopes?.includes("repo");

  return (
    <header className="top-bar">
      <button
        type="button"
        className="top-bar-logo"
        onClick={onLeave ?? (() => navigate("/"))}
        aria-label="Back to projects"
        title={
          privateAccess
            ? "Authenticated with private repository access"
            : undefined
        }
      >
        <img
          className={privateAccess ? "logo-private-scope" : undefined}
          src={
            import.meta.env.VITE_APP_PATH_FOR_PICS + "/imgs/abundance_logo.png"
          }
          alt=""
        />
      </button>
      {showName ? (
        <span className="top-bar-name">
          <img
            src={
              import.meta.env.VITE_APP_PATH_FOR_PICS +
              "/imgs/abundance_lettering.png"
            }
            alt="Abundance"
          />
          <RegisteredMark />
        </span>
      ) : project ? (
        <div className="top-bar-path">
          <h1 className="top-bar-crumb top-bar-project" title={project.name}>
            {project.name}
          </h1>
          <span className="top-bar-owner">by {project.owner}</span>
        </div>
      ) : (
        showPath && <MoleculePath />
      )}
      {back}
      {setExpandedMenu && <CanvasSwitch setExpandedMenu={setExpandedMenu} />}
      {branch &&
        (onBranchClick ? (
          <button
            type="button"
            className="top-bar-tag top-bar-branch"
            title={`You're working on the "${branch}" branch. Open the version history to switch.`}
            onClick={onBranchClick}
          >
            <MenuIcon name="branch" size={12} />
            <span>{branch}</span>
          </button>
        ) : (
          <span className="top-bar-tag top-bar-branch" title="Branch">
            <MenuIcon name="branch" size={12} />
            <span>{branch}</span>
          </span>
        ))}
      {tag && <span className="top-bar-tag">{tag}</span>}
      <div className="top-bar-status">
        {computingLabel && !showName && (
          <span className="top-bar-computing" title={computingLabel}>
            {computingLabel}
          </span>
        )}
        <div className="top-bar-slot" ref={setSlot} />
      </div>
      {children}
    </header>
  );
}

/** A notification, shown in the top bar. */
export function TopBarNotice({ type, children }) {
  return (
    <div
      className={`top-bar-notice top-bar-notice-${type}`}
      role={type === "error" ? "alert" : "status"}
      tabIndex={0}
    >
      <span>{children}</span>
    </div>
  );
}
