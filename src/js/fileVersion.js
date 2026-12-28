/**
 * The version written in project files.
 *
 * 1: until the end of 2026.
 * 1.1: Part atoms with what a part is made of, and the Fabrication canvas with
 *   its Finished Design and Pick Parts atoms. Files of version 1 load as they
 *   are, and become 1.1 the next time they're saved.
 *
 * Raise it when files start to hold something that an older version of the app
 * would drop. It's compared as a number, so 1.9 is followed by 2.
 */
export const FILE_VERSION = 1.1;

/** Whether a project was saved by a newer version of the app than this one. */
export const isNewerFile = (project) =>
  Number(project?.filetypeVersion) > FILE_VERSION;
