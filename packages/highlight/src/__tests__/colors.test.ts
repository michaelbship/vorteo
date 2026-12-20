import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { darkHighlightColors, lightHighlightColors } from "../colors.js";
import * as colorsEntry from "../colors-entry.js";
import * as packageRoot from "../index.js";
import type { HighlightStyle } from "../types.js";

const allStyles: HighlightStyle[] = [
  "keyword",
  "comment",
  "string",
  "number",
  "literal",
  "function",
  "definition",
  "class",
  "type",
  "tag",
  "attribute",
  "property",
  "variable",
  "operator",
  "punctuation",
  "regexp",
  "escape",
  "meta",
  "heading",
  "link",
];

describe("darkHighlightColors", () => {
  it("covers all HighlightStyle values", () => {
    for (const style of allStyles) {
      expect(darkHighlightColors[style]).toBeDefined();
      expect(typeof darkHighlightColors[style]).toBe("string");
    }
  });

  it("has valid hex color values", () => {
    for (const style of allStyles) {
      expect(darkHighlightColors[style]).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });
});

describe("lightHighlightColors", () => {
  it("covers all HighlightStyle values", () => {
    for (const style of allStyles) {
      expect(lightHighlightColors[style]).toBeDefined();
      expect(typeof lightHighlightColors[style]).toBe("string");
    }
  });

  it("has valid hex color values", () => {
    for (const style of allStyles) {
      expect(lightHighlightColors[style]).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });
});

describe("color map completeness", () => {
  it("dark and light maps have the same keys", () => {
    const darkKeys = Object.keys(darkHighlightColors).sort();
    const lightKeys = Object.keys(lightHighlightColors).sort();

    expect(darkKeys).toEqual(lightKeys);
  });
});

describe("colors entry", () => {
  const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  // App startup imports `@getpaseo/highlight/colors` for theme palettes. Reaching a
  // parser from here would put every grammar back on the startup path.
  it("reaches no other package", () => {
    const files = new Set<string>();
    const packages = new Set<string>();
    const queue = [path.join(sourceRoot, "colors-entry.ts")];
    while (queue.length > 0) {
      const file = queue.shift() as string;
      if (files.has(file)) continue;
      files.add(file);
      for (const match of fs.readFileSync(file, "utf8").matchAll(/\bfrom\s*["']([^"']+)["']/g)) {
        const specifier = match[1];
        if (specifier.startsWith(".")) {
          queue.push(path.resolve(path.dirname(file), specifier.replace(/\.js$/, ".ts")));
        } else {
          packages.add(specifier);
        }
      }
    }

    expect([...packages]).toEqual([]);
    expect([...files].map((file) => path.relative(sourceRoot, file)).sort()).toEqual([
      "colors-entry.ts",
      "colors.ts",
      "themes.ts",
      "types.ts",
    ]);
  });

  it("exports the same palettes and theme helpers as the package root", () => {
    expect(colorsEntry.darkHighlightColors).toBe(packageRoot.darkHighlightColors);
    expect(colorsEntry.lightHighlightColors).toBe(packageRoot.lightHighlightColors);
    expect(colorsEntry.SYNTAX_THEME_IDS).toBe(packageRoot.SYNTAX_THEME_IDS);
    expect(colorsEntry.SYNTAX_THEME_OPTIONS).toBe(packageRoot.SYNTAX_THEME_OPTIONS);
    expect(colorsEntry.isSyntaxThemeId).toBe(packageRoot.isSyntaxThemeId);
    expect(colorsEntry.resolveSyntaxColors).toBe(packageRoot.resolveSyntaxColors);
    expect(colorsEntry.resolveSyntaxColors("github", "dark")).toEqual(darkHighlightColors);
  });
});
