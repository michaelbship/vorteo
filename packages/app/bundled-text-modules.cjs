// Modules whose default export Metro and Vitest replace with the text of a file that is not
// bundled the usual way (metro-babel-transformer.cjs, vitest.config.ts):
// - the Vorteo release notes sit outside Metro's watch folders;
// - xterm's stylesheet, imported as CSS, would become a <link> in the page head that holds
//   the first paint, though the terminal loads later, if at all.
// The modules that read these load on demand, so the text stays out of startup.
const fs = require("node:fs");
const path = require("node:path");

const BUNDLED_TEXT_MODULES = new Map([
  [
    path.join(__dirname, "src/changelog/internal/release-notes-text.ts"),
    path.resolve(__dirname, "../../VORTEO_CHANGELOG.md"),
  ],
  [
    path.join(__dirname, "src/terminal/xterm-css-text.ts"),
    require.resolve("@xterm/xterm/css/xterm.css", { paths: [__dirname] }),
  ],
]);

/** The file's path with symbolic links resolved; null when it cannot be read (virtual files). */
function canonicalPath(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return null;
  }
}

const textModuleNames = new Set(
  [...BUNDLED_TEXT_MODULES.keys()].map((file) => path.basename(file)),
);
const sourcesByModule = new Map(
  [...BUNDLED_TEXT_MODULES].map(([module, source]) => [canonicalPath(module) ?? module, source]),
);

/** The file whose text the module at `file` is bundled as; null for every other module. */
function textSourceFor(file) {
  if (!textModuleNames.has(path.basename(file))) return null;
  const canonical = canonicalPath(file);
  return canonical === null ? null : (sourcesByModule.get(canonical) ?? null);
}

/** The module source bundled in place of a text module. */
function textModuleSource(text) {
  return `export default ${JSON.stringify(text)};\n`;
}

module.exports = { BUNDLED_TEXT_MODULES, textSourceFor, textModuleSource };
