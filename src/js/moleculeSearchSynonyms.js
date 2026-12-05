/**
 * Words people use for the same thing, for the molecule search
 * (moleculeSearch.js). Searching any word in a group also finds projects that
 * use another word from it, ranked below projects that use the word typed.
 *
 * Add a group when a search finds nothing because the author used a different
 * word. Keep groups to real alternatives, one word each: a loose group fills
 * the results with projects nobody was looking for.
 */
export const SYNONYM_GROUPS = [
  // Operations
  ["flatten", "unroll", "unfold", "unwrap"],
  ["circular", "radial", "polar", "rotary"],
  ["array", "pattern", "repeat", "duplicate"],
  ["bevel", "chamfer"],
  ["fillet", "filet"],
  ["fuse", "fusion", "union", "merge", "combine"],
  ["subtract", "difference"],
  ["slice", "section"],
  ["scale", "resize"],
  ["move", "translate", "shift"],
  ["mirror", "reflect", "flip"],
  ["split", "divide", "separate"],
  ["measure", "measurement", "dimension"],
  ["extrude", "extrusion"],
  ["rotate", "rotation"],
  ["intersect", "intersection"],
  ["select", "selection"],
  // Shapes
  ["sphere", "ball"],
  ["torus", "donut", "doughnut"],
  ["trapezoid", "trapeze", "trapezium"],
  ["text", "lettering", "font"],
  // Hardware and materials
  ["screw", "bolt", "fastener"],
  ["gear", "cog", "sprocket"],
  ["motor", "stepper", "servo"],
  ["wire", "cable", "cord"],
  ["tube", "pipe", "hose", "tubing"],
  ["handle", "knob", "grip"],
  ["enclosure", "housing", "case"],
  ["lumber", "timber", "plank"],
  // Joinery
  ["dogbone", "bowtie", "butterfly"],
  ["tenon", "mortise", "mortice"],
  // Spellings
  ["center", "centre"],
  ["color", "colour"],
  ["aluminum", "aluminium"],
];

/**
 * One-way alternatives: searching the word on the left also finds the words
 * on the right, but not the other way round. For a broad word that often
 * means a narrower one ("round the edges" means fillet), where the reverse
 * would bury the narrow word's results under the broad one's.
 */
export const ALSO_FIND = {
  round: ["fillet"],
  join: ["fuse", "fusion"],
  cut: ["difference"],
};
