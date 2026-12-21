import { useEffect, useState } from "react";
import GlobalVariables from "../js/globalvariables.js";
import { useRendering } from "../contexts/index.js";

/**
 * The tags the project's parts have, and which are shown. Also shows every
 * tag of a project that was just opened: parts with a tag that isn't active
 * are hidden, so a view of the model needs this even without a list of tags.
 * @returns {{tags: string[], activeTags: Set<string>, showTag: function}}
 */
export function useProjectTags() {
  const { activeTags, setActiveTags } = useRendering();
  const [tags, setTags] = useState([]);

  // Sync available tags from molecule and keep activeTags in sync
  useEffect(() => {
    // Get available tags from cached molecule
    const currentAvailableTags =
      GlobalVariables.topLevelMolecule?.projectAvailableTags || [];
    setTags(currentAvailableTags);

    // Sync activeTags to match available tags (add new ones, remove old ones)
    if (currentAvailableTags.length > 0) {
      const availableTagsSet = new Set(currentAvailableTags);
      const updatedActiveTags = new Set(availableTagsSet);

      const tagsToAdd = currentAvailableTags.filter(
        (tag) => !activeTags.has(tag),
      );
      const tagsToRemove = Array.from(activeTags).filter(
        (tag) => !availableTagsSet.has(tag),
      );

      if (tagsToAdd.length > 0 || tagsToRemove.length > 0) {
        setActiveTags(updatedActiveTags);
      } else if (activeTags.size === 0) {
        // First load: initialize with all available tags
        setActiveTags(availableTagsSet);
      }
    }
  }, [GlobalVariables.topLevelMolecule?.projectAvailableTags]);

  const showTag = (tag, isActive) =>
    setActiveTags((prevActiveTags) => {
      const newActiveTags = new Set(prevActiveTags);
      if (isActive) {
        newActiveTags.add(tag);
      } else {
        newActiveTags.delete(tag);
      }
      return newActiveTags;
    });

  return { tags, activeTags, showTag };
}
