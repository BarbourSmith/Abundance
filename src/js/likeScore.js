/**
 * The number beside a project's heart: its likes and its copies, which count
 * the same. The index's userRanking, which Featured goes by, is only updated
 * now and then.
 * @param {object} [node] - The project's record in the index
 */
export function likeScore(node) {
  const likes = Number(node?.likes) || 0;
  // AWS leaves this one, with over a hundred copies, out of the ranking too
  const isStarter =
    node?.owner === "alzatin" && node?.repoName === "My-First-Project";
  return isStarter ? likes : likes + (Number(node?.forks) || 0);
}
