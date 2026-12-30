/**
 * The color of a project's star, from red to green the more other projects use
 * it. Grey when it hasn't been rated.
 * @param {number} ranking - 1 to 5
 */
export function rankingColor(ranking) {
  if (!ranking) return "#999999"; // grey
  if (ranking >= 5) return "#22c55e"; // green
  if (ranking >= 4) return "#84cc16"; // lime
  if (ranking >= 3) return "#eab308"; // yellow
  if (ranking >= 2) return "#f97316"; // orange
  return "#ef4444"; // red
}

/** The same in words. */
export function rankingCategory(ranking) {
  if (ranking >= 5) return "Highly popular";
  if (ranking >= 4) return "Popular";
  if (ranking >= 3) return "Established";
  if (ranking >= 2) return "Early stage";
  return "Unranked";
}
