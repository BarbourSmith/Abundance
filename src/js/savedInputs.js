/**
 * The parameters a project opened with, so that whoever tries others in run
 * mode can go back to them.
 */

const FILE = ["fileName", "fileType", "fileSha", "isLocalFile"];
const FILE_SOURCE = ["localFileContent", "repoOwner", "repoName"];

const asText = (value) =>
  typeof value === "object" ? JSON.stringify(value) : String(value);

/** The rows of createInputParams that change a value. */
const editable = (params) =>
  Object.entries(params).filter(
    ([, row]) => typeof row.onChange === "function" && !row.disabled,
  );

const importInputs = (molecule) =>
  (molecule.inputs ?? [])
    .filter((input) => input.options?.importType)
    .map((input) => input.options.inputAtom)
    .filter(Boolean);

const pickFrom = (atom, keys) =>
  Object.fromEntries(keys.map((key) => [key, atom[key]]));

/**
 * What a molecule's inputs are set to now.
 * @param {object} molecule
 * @param {object} params - Its createInputParams
 * @returns {{values: object, files: Map<object, object>}}
 */
export function saveInputs(molecule, params) {
  return {
    values: Object.fromEntries(
      editable(params).map(([key, { value }]) => [
        key,
        Array.isArray(value) ? [...value] : value,
      ]),
    ),
    // Without a file the project can't run, so there is none to go back to
    files: new Map(
      importInputs(molecule)
        .filter((atom) => atom.fileName)
        .map((atom) => [atom, pickFrom(atom, [...FILE, ...FILE_SOURCE])]),
    ),
  };
}

const changedRows = (params, { values }) =>
  editable(params).filter(
    ([key, { value }]) =>
      key in values && asText(value) !== asText(values[key]),
  );

const changedFiles = ({ files }) =>
  [...files].filter(([atom, file]) =>
    [...FILE, "localFileContent"].some((key) => atom[key] !== file[key]),
  );

/** Whether any input is set to something else than when it was saved. */
export const inputsChanged = (params, saved) =>
  changedRows(params, saved).length > 0 || changedFiles(saved).length > 0;

/** Set every input back to what it was when it was saved. */
export function restoreInputs(params, saved) {
  changedRows(params, saved).forEach(([key, row]) =>
    row.onChange(saved.values[key]),
  );
  changedFiles(saved).forEach(([atom, file]) => {
    Object.assign(atom, file);
    atom.updateParentAPOptions();
    atom.loadAndPropagate();
  });
}
