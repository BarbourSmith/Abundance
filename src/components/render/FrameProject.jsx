import { useEffect, useLayoutEffect, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { useRendering } from "../../contexts/RenderingContext.jsx";
import GlobalVariables from "../../js/globalvariables.js";
import {
  fitsWell,
  growToReferences,
  look,
  lookOf,
  meshBounds,
  viewOf,
} from "../../js/frameView.js";

// How much of the view each fills. What's framed later in this order replaces
// what was framed before, and never the other way round.
const STAGES = [
  { name: "placeholder", share: 0.3 }, // the "No output to display" text
  { name: "shown", share: 0.75 }, // the first geometry there is to see
  { name: "project", share: 0.75 },
];

/**
 * Puts a project in the middle of the editor's 3D view when it opens. Parts
 * can be shown before the whole project is, so the view follows what is shown
 * until then. After that it stays, so looking at one atom after another
 * doesn't move it, except to fit a view that changes size. Once someone has
 * moved the view it stays where they put it.
 *
 * In Fabricate it follows what is shown instead: a layout can be many times the
 * size of the design. Design gets its own view back afterwards.
 * @prop {boolean} hasProject - Whether the whole project gets shown too.
 *   Without it, the view stays at the first geometry.
 * @prop {number} opened - Changes when a project opens
 * @prop {boolean} [followsShown] - Whether to fit each thing that is shown
 */
export default function FrameProject({
  hasProject,
  opened,
  followsShown = false,
}) {
  const { mesh, topLevelWireMesh, referenceItems, nonReplicadGeometry } =
    useRendering();
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls);
  const size = useThree((state) => state.size);
  const invalidate = useThree((state) => state.invalidate);
  const toolpathsShown = Boolean(nonReplicadGeometry?.hideMainMesh);
  const project = hasProject ? topLevelWireMesh : null;

  const moved = useRef(false);
  const framed = useRef(null); // { stage, box, size, controls }

  const shown = useRef(null); // the atom the view was last fitted to
  const designView = useRef(null); // where someone had moved the view in Design

  useLayoutEffect(() => {
    moved.current = false;
    framed.current = null;
    designView.current = null;
  }, [opened]);

  useLayoutEffect(() => {
    if (!followsShown || !controls) return;
    designView.current = moved.current ? lookOf({ camera, controls }) : null;
    moved.current = false;
    return () => {
      const before = designView.current;
      framed.current = null; // to fit the project again
      shown.current = null;
      moved.current = !!before;
      if (before) look({ camera, controls }, before);
      invalidate();
    };
  }, [followsShown, controls, camera, invalidate]);

  useEffect(() => {
    if (!controls || toolpathsShown) return;
    const onStart = () => (moved.current = true);
    controls.addEventListener("start", onStart);
    return () => controls.removeEventListener("start", onStart);
  }, [controls, toolpathsShown]);

  useLayoutEffect(() => {
    if (!controls || toolpathsShown) return;
    const view = { camera, controls, size };
    if (followsShown) {
      const atom = GlobalVariables.displayedAtom;
      if (atom !== shown.current) moved.current = false;
      shown.current = atom;
      const box = meshBounds(mesh);
      if (moved.current || box.isEmpty() || fitsWell(view, box)) return;
      look(view, viewOf(view, box, 0.75));
      invalidate();
      return;
    }
    if (moved.current) return;
    const frame = (stage, box) => {
      framed.current = { stage, box, size, controls };
      look(view, viewOf(view, box, STAGES[stage].share));
      invalidate();
    };

    const boxes = [
      () => meshBounds(mesh, { placeholder: true }),
      () => growToReferences(meshBounds(mesh), referenceItems),
      () => meshBounds(project),
    ];
    const last = framed.current;
    for (let stage = boxes.length - 1; stage > (last?.stage ?? -1); stage--) {
      const box = boxes[stage]();
      if (!box.isEmpty()) return frame(stage, box);
    }
    if (!last) return;
    // New controls, which the view gets just after it opens, look at the origin
    if (last.size !== size || last.controls !== controls) {
      return frame(last.stage, last.box);
    }
    // A new project grows as it's built, before it has an output
    if (hasProject && STAGES[last.stage].name === "shown") {
      const box = boxes[last.stage]();
      if (!box.isEmpty() && !fitsWell(view, box)) frame(last.stage, box);
    }
  }, [
    mesh,
    project,
    hasProject,
    referenceItems,
    controls,
    camera,
    size,
    toolpathsShown,
    opened,
    followsShown,
    invalidate,
  ]);

  return null;
}
