import { useMemo } from "react";
import GlobalVariables from "../js/globalvariables.js";
import { useRendering } from "../contexts/index.js";
import { setViewFilter, viewFilterOf, viewListOf } from "../js/viewFilter.js";

/**
 * The parts and tags of the open project, and which of them are shown.
 * @returns {{list: object, filter: object, setFilter: function}} The list from
 *   viewListOf, and a ViewFilter
 */
export function useViewFilter() {
  const { setViewFilter: showFilter } = useRendering();
  const top = GlobalVariables.topLevelMolecule;
  // The tags are replaced each time the project has computed
  const list = useMemo(
    () => viewListOf(top?.value),
    [top, top?.projectAvailableTags],
  );

  return {
    list,
    filter: viewFilterOf(top),
    setFilter: (filter) => {
      setViewFilter(top, filter);
      showFilter(filter);
    },
  };
}
