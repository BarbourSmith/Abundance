import React from "react";
import { partOfTag } from "../../utils/geometryFilterByTags.js";

/**
 * Which of the project's tags to show in the model. Nothing without tags.
 * @prop {object} projectTags - From useProjectTags
 */
export default function TagSwitches({
  projectTags: { tags, activeTags, showTag },
}) {
  if (tags.length === 0) return null;
  const isPart = (tag) => partOfTag(tag) !== null;
  const groups = [
    ["Materials and tags", tags.filter((tag) => !isPart(tag))],
    ["Parts", tags.filter(isPart)],
  ].filter(([, shown]) => shown.length > 0);

  return (
    <section className="run-shown-tags">
      <h3>Show in the model</h3>
      {groups.map(([title, shown]) => (
        <fieldset key={title}>
          <legend>{title}</legend>
          {shown.map((tag) => (
            <label key={tag}>
              <input
                type="checkbox"
                checked={activeTags.has(tag)}
                onChange={(event) => showTag(tag, event.target.checked)}
              />
              {partOfTag(tag) ?? tag}
            </label>
          ))}
        </fieldset>
      ))}
    </section>
  );
}
