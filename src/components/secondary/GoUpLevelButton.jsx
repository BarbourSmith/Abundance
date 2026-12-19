import GlobalVariables from "../../js/globalvariables.js";
import { useAppState } from "../../contexts/index.js";
import MenuIcon from "../icons/MenuIcons.jsx";

/** Goes up to the parent molecule. Sits in the editor's top bar. */
const GoUpLevelButton = () => {
  const { setActiveAtom } = useAppState();
  return (
    <button
      id="go-up-button"
      type="button"
      className="top-bar-button"
      aria-label="Go up a level"
      title="Go up a level"
      onClick={() => {
        GlobalVariables.currentMolecule.goToParentMolecule();
        setActiveAtom(GlobalVariables.currentMolecule);
      }}
    >
      <MenuIcon name="arrowUp" />
    </button>
  );
};

export default GoUpLevelButton;
