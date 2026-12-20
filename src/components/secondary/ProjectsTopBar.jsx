import React from "react";
import { Link, useNavigate } from "react-router-dom";
import MenuIcon from "../icons/MenuIcons.jsx";
import BarMenu from "./BarMenu.jsx";
import TopBar from "./TopBar.jsx";

const FORUM_URL = "https://forums.maslowcnc.com/c/software-issues/abundance/41";

/**
 * The bar across the top of the projects page.
 * @prop {string?} user - Who is signed in, if anyone
 * @prop {{ name: string, path: string }?} openProject - The project to go back to
 * @prop {function} onShowTab - Shows a tab of the page, by its key
 * @prop {function} onNewProject, onLogIn, onLogOut, onBackToProject
 */
export default function ProjectsTopBar({
  user,
  openProject,
  onShowTab,
  onNewProject,
  onLogIn,
  onLogOut,
  onBackToProject,
}) {
  const navigate = useNavigate();

  const helpMenu = () => [
    {
      label: "User guide",
      icon: "book",
      onClick: () => navigate("/user-guide"),
    },
    {
      label: "Frequently asked questions",
      icon: "help",
      onClick: () => onShowTab("faq"),
    },
    {
      label: "Maslow forums",
      icon: "forum",
      onClick: () => window.open(FORUM_URL, "_blank", "noopener"),
      external: true,
    },
  ];

  const accountMenu = () => [
    { heading: `Signed in as ${user}` },
    { label: "Log out", icon: "logOut", onClick: onLogOut },
  ];

  return (
    <TopBar
      showName
      onLeave={() => onShowTab(user ? "owned" : "featured")}
      back={
        openProject && (
          <Link
            className="top-bar-back"
            to={openProject.path}
            onClick={onBackToProject}
            aria-label={`Back to ${openProject.name}`}
            title={`Back to ${openProject.name}`}
          >
            <MenuIcon name="back" size={16} />
            <span>Back to {openProject.name}</span>
          </Link>
        )
      }
    >
      {user ? (
        <button type="button" className="top-bar-action" onClick={onNewProject}>
          <MenuIcon name="plus" size={16} />
          New project
        </button>
      ) : (
        <button type="button" className="top-bar-action" onClick={onLogIn}>
          Log in
        </button>
      )}
      <BarMenu label="Help" items={helpMenu}>
        <MenuIcon name="help" />
      </BarMenu>
      {user && (
        <BarMenu label="Account" items={accountMenu}>
          <MenuIcon name="user" />
        </BarMenu>
      )}
    </TopBar>
  );
}
