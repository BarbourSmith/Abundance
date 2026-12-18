/**
 * Materials: how a part is drawn, apart from its colour.
 *
 * A part's material is in `metadata.material`, set by the Color atom's
 * Material choice. Keep outs are parts tagged "keepout", by the Keep Out
 * atom. Projects saved before either existed marked both by colour alone:
 * the Color atom's "Glass" and "Keep Out" colours. Those colours are still
 * read here, so older projects look as they did.
 *
 * Shared by the worker (which puts a part's material on its display meshes)
 * and the viewport.
 */

/** The colour older projects used for keep outs, and keep outs still use. */
export const KEEP_OUT_COLOR = "#D9544D";
/** The colour older projects used for glass. */
export const GLASS_COLOR = "#E6F3FF";
/** The tag that makes a part a keep out. */
export const KEEP_OUT_TAG = "keepout";

/**
 * The materials a part can have, by the name saved in `metadata.material`.
 * "default" is never saved: a part without a material is drawn as default.
 */
export const MATERIALS = {
  default: { label: "Default" },
  metal: { label: "Metal" },
  glass: { label: "Glass" },
};

const sameColor = (a, b) =>
  typeof a === "string" && a.toUpperCase() === b.toUpperCase();

/**
 * How a part is drawn: "keepout", "glass", "metal", or "default".
 * A keep out stays one whatever colour or material is given to it later.
 * @param {{color?: string, tags?: string[], metadata?: object}} part
 * @returns {"keepout" | "glass" | "metal" | "default"}
 */
export function displayMaterialOf(part) {
  if (!part) return "default";
  if (
    part.tags?.includes(KEEP_OUT_TAG) ||
    sameColor(part.color, KEEP_OUT_COLOR)
  )
    return "keepout";
  const saved = part.metadata?.material;
  if (saved === "glass" || saved === "metal") return saved;
  if (sameColor(part.color, GLASS_COLOR)) return "glass";
  return "default";
}
