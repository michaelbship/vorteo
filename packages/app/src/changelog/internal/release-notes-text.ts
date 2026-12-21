/**
 * The text of the repository's VORTEO_CHANGELOG.md.
 *
 * Bundlers replace this module with the file's contents: Metro through
 * `metro-babel-transformer.cjs`, Vitest through `vitest.config.ts`. The file sits outside
 * Metro's watch folders, so it cannot be imported directly. Only `bundled-notes.ts` imports
 * this module, and only on demand: the notes are about a megabyte.
 */
const releaseNotesText: string = "";

export default releaseNotesText;
