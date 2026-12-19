// Expo's Babel transformer, plus the text modules in bundled-text-modules.cjs: each is
// bundled as the text of its source file, so a module that imports it on demand keeps that
// text out of the startup bundle.
const crypto = require("node:crypto");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const {
  BUNDLED_TEXT_MODULES,
  textSourceFor,
  textModuleSource,
} = require("./bundled-text-modules.cjs");

// The same transformer `expo/metro-config` configures by default.
const upstream = createRequire(require.resolve("expo/metro-config"))(
  "@expo/metro-config/build/babel-transformer",
);

function transform(input) {
  const source = textSourceFor(path.resolve(input.options.projectRoot, input.filename));
  if (!source) return upstream.transform(input);
  return upstream.transform({ ...input, src: textModuleSource(fs.readFileSync(source, "utf8")) });
}

// Metro reads this once at startup. The text sources are not part of the module graph, so
// their content must invalidate the cached transforms of the modules that carry them. Each
// file contributes its path and content, separated, so no two sets of inputs hash alike.
function getCacheKey(options) {
  const hash = crypto.createHash("sha256");
  const files = [require.resolve("./bundled-text-modules.cjs"), ...BUNDLED_TEXT_MODULES.values()];
  for (const file of files) {
    hash.update(path.relative(__dirname, file)).update("\0");
    hash.update(fs.readFileSync(file)).update("\0");
  }
  const base = upstream.getCacheKey ? upstream.getCacheKey(options) : "";
  return `${base}$vorteo-text-modules:${hash.digest("hex")}`;
}

module.exports = { transform, getCacheKey };
