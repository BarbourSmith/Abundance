import React, { useState, useRef, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import GlobalVariables from "../../js/globalvariables.js";
import { useAuth } from "../../contexts/AuthContext.jsx";
import { safeGitHubUrl } from "../../js/safeUrl.js";
import "../../styles/PRNotificationIcon.css";

/**
 * PRNotificationIcon displays pull requests across user's projects
 * Always shows the bell and dropdown refresh, with a count badge for open PRs
 *
 * @param {Array} allProjects - All project nodes to scan for PRs
 */
function PRNotificationIcon({ allProjects = [] }) {
  const navigate = useNavigate();
  const [showDropdown, setShowDropdown] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const dropdownRef = useRef(null);
  const buttonRef = useRef(null);

  const { githubToken } = useAuth();

  // Collect all PRs from all projects
  const allPRs = (() => {
    const prs = [];
    allProjects.forEach((project) => {
      if (project.pullRequests && Array.isArray(project.pullRequests)) {
        project.pullRequests.forEach((pr) => {
          prs.push({
            ...pr,
            projectName: project.repoName,
            projectOwner: project.owner,
          });
        });
      }
    });
    return prs.sort((a, b) => b.id - a.id); // Most recent first (by ID as proxy)
  })();

  const totalCount = allPRs.length;
  const recentPRs = allPRs.slice(0, 3);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target) &&
        buttonRef.current &&
        !buttonRef.current.contains(event.target)
      ) {
        setShowDropdown(false);
      }
    };

    if (showDropdown) {
      document.addEventListener("mousedown", handleClickOutside);
      return () =>
        document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [showDropdown]);

  const handlePRClick = (pr) => {
    // Navigate to PR comparison page
    // Format: /pull/{baseOwner}/{baseRepo}/{headOwner}/{headRepo}?owner={currentUser}
    // base = target project, head = source project with the PR
    // owner param grants merge permissions if user is the base project owner
    navigate(
      `/pull/${pr.projectOwner}/${pr.projectName}/${pr.owner}/${pr.repo}?owner=${pr.projectOwner}&pull_number=${pr.pullRequestNumber}`,
    );
    setShowDropdown(false);
  };

  const handleRefresh = async () => {
    if (isRefreshing) return;

    setIsRefreshing(true);
    try {
      // TODO: Call check-user-prs Lambda to refresh PRs for current user's projects
      console.log(
        "Refreshing pull requests for user:",
        GlobalVariables.currentUser,
      );

      const response = await fetch(
        "https://hg5gsgv9te.execute-api.us-east-2.amazonaws.com/abundance-stage/check-user-prs",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${githubToken}`,
          },
          body: JSON.stringify({ user: GlobalVariables.currentUser }),
        },
      );
      const data = await response.json();
      console.log("Refresh response data:", data);
      // Update allProjects or trigger parent component refresh

      // Simulate a small delay to show the loading state
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } catch (error) {
      console.error("Error refreshing pull requests:", error);
    } finally {
      setIsRefreshing(false);
    }
  };

  return (
    <>
      {/* Bell Icon Button */}
      <div className="pr-bell">
        <button
          ref={buttonRef}
          onClick={() => setShowDropdown(!showDropdown)}
          className="pr-bell-button"
          title={`${totalCount} pull request${totalCount !== 1 ? "s" : ""}`}
        >
          {/* Bell Icon SVG */}
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
            <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
          </svg>

          {/* Count Badge */}
          {totalCount > 0 && (
            <span className="pr-bell-count">
              {totalCount > 99 ? "99+" : totalCount}
            </span>
          )}
        </button>

        {/* Dropdown Menu */}
        {showDropdown && (
          <div ref={dropdownRef} className="pr-menu">
            {/* Dropdown Header */}
            <div className="pr-menu-header">
              <span>Recent Pull Requests ({totalCount} total)</span>
              <button
                onClick={handleRefresh}
                disabled={isRefreshing}
                title="Refresh pull requests"
                className="pr-refresh"
              >
                {isRefreshing ? (
                  <span className="pr-refresh-spinner">↻</span>
                ) : (
                  "↻"
                )}
              </button>
            </div>

            {/* Recent PRs List */}
            <div className="pr-menu-list">
              {recentPRs.length > 0 ? (
                recentPRs.map((pr, idx) => (
                  <div
                    key={`${pr.owner}-${pr.repo}-${pr.branch}-${idx}`}
                    onClick={() => handlePRClick(pr)}
                    className="pr-item"
                  >
                    <div className="pr-item-title">
                      {pr.projectName || pr.repo}
                    </div>
                    <div className="pr-item-repo">
                      {pr.owner}/{pr.repo}
                    </div>
                    <div className="pr-item-branch">
                      Branch:{" "}
                      <span className="pr-branch-name">{pr.branch}</span>
                    </div>
                  </div>
                ))
              ) : (
                <div className="pr-empty">No pull requests</div>
              )}
            </div>

            {/* Footer with "View All" Link */}
            {totalCount > 3 && (
              <div className="pr-menu-footer">
                <button
                  onClick={() => {
                    setShowDropdown(false);
                    setShowModal(true);
                  }}
                  className="pr-link-button"
                >
                  View All ({totalCount})
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Full List Modal */}
      {showModal && (
        <div className="pr-modal-backdrop" onClick={() => setShowModal(false)}>
          <div onClick={(e) => e.stopPropagation()} className="pr-modal">
            {/* Modal Header */}
            <div className="pr-modal-header">
              <h3>All Pull Requests ({totalCount})</h3>
              <button
                onClick={() => setShowModal(false)}
                className="pr-modal-close"
              >
                ✕
              </button>
            </div>

            {/* Modal Content */}
            <div className="pr-modal-body">
              {allPRs.map((pr, idx) => (
                <div
                  key={`${pr.owner}-${pr.repo}-${pr.branch}-${idx}`}
                  onClick={() => handlePRClick(pr)}
                  className="pr-item"
                >
                  <div className="pr-item-title">
                    {pr.projectName || pr.repo}
                  </div>
                  <div className="pr-item-repo">
                    {pr.owner}/{pr.repo}
                  </div>
                  <div className="pr-item-branch">
                    <span>
                      Branch:{" "}
                      <span className="pr-branch-name">{pr.branch}</span>
                    </span>
                    {safeGitHubUrl(pr.url) && (
                      <a
                        href={safeGitHubUrl(pr.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="pr-modal-link"
                      >
                        View on GitHub ↗
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default PRNotificationIcon;
