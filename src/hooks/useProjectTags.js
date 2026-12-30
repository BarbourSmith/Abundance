import { useEffect, useState } from "react";
import GlobalVariables from "../js/globalvariables.js";
import { useRendering } from "../contexts/index.js";
import { hideTag, shownTagsOf } from "../js/hiddenTags.js";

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

    // Show all of them, apart from the ones the user hid
    if (currentAvailableTags.length > 0) {
      setActiveTags(shownTagsOf(GlobalVariables.topLevelMolecule));
    }
  }, [GlobalVariables.topLevelMolecule?.projectAvailableTags]);

  const showTag = (tag, isActive) => {
    hideTag(GlobalVariables.topLevelMolecule, tag, !isActive);
    setActiveTags((prevActiveTags) => {
      const newActiveTags = new Set(prevActiveTags);
      if (isActive) {
        newActiveTags.add(tag);
      } else {
        newActiveTags.delete(tag);
      }
      return newActiveTags;
    });
  };

  return { tags, activeTags, showTag };
}
