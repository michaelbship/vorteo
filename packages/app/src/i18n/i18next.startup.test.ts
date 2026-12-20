import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { build, type Plugin } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";

// Exercise the bundled entry in fresh processes so the test runner's module cache
// cannot hide eager evaluation. The probe only records resource module execution.
const observeTranslationEvaluation: Plugin = {
  name: "observe-translation-evaluation",
  setup(builder) {
    builder.onLoad(
      { filter: /[/\\]i18n[/\\]resources[/\\][a-z]{2}(?:-[A-Z]{2})?\.ts$/ },
      async ({ path: file }) => ({
        contents: `globalThis.evaluatedLocales.push(${JSON.stringify(path.basename(file, ".ts"))});\n${await readFile(file, "utf8")}`,
        loader: "ts",
      }),
    );
  },
};

// A chunk the browser cannot fetch: the dynamic import stays unresolvable at run time.
const unreachableRussian: Plugin = {
  name: "unreachable-russian",
  setup(builder) {
    builder.onResolve({ filter: /^\.\/resources\/ru$/ }, () => ({
      path: "./unreachable-translation-chunk.js",
      external: true,
    }));
  },
};

async function bundleEntry(entry: string, plugins: Plugin[]): Promise<string> {
  const result = await build({
    entryPoints: [path.join(import.meta.dirname, entry)],
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["i18next", "react-i18next"],
    write: false,
    plugins: [observeTranslationEvaluation, ...plugins],
  });
  return result.outputFiles[0].text;
}

function runStartupProbe(bundle: string, actions = "", browserLanguages = ["en-US"]) {
  return JSON.parse(
    execFileSync(process.execPath, ["-"], {
      cwd: path.resolve(import.meta.dirname, "../.."),
      encoding: "utf8",
      input: `globalThis.evaluatedLocales = [];
         Object.defineProperty(globalThis, "navigator", {
           configurable: true,
           value: { languages: ${JSON.stringify(browserLanguages)} },
         });
         (function () { ${bundle} })();
         const { i18n } = module.exports;
         (async () => {
           ${actions}
           console.log(JSON.stringify({
             evaluated: globalThis.evaluatedLocales,
             registered: Object.keys(i18n.store.data),
             language: i18n.language,
             cancel: i18n.t("common.actions.cancel"),
             fallback: i18n.t("startupProbeOnlyInEnglish"),
           }));
         })();`,
    }),
  );
}

const cancelByLocale = [
  ["ar", "يلغي"],
  ["es", "Cancelar"],
  ["fr", "Annuler"],
  ["ja", "キャンセル"],
  ["ko", "취소"],
  ["pt-BR", "Cancelar"],
  ["ru", "Отмена"],
  ["zh-CN", "取消"],
] as const;

describe("bundled translation startup (native)", () => {
  let bundle: string;
  beforeAll(async () => {
    bundle = await bundleEntry("i18next.ts", []);
  });

  it("evaluates and registers only English before a language is selected", () => {
    expect(runStartupProbe(bundle)).toMatchObject({
      evaluated: ["en"],
      registered: ["en"],
      language: "en",
      cancel: "Cancel",
    });
  });

  it.each(cancelByLocale)("loads %s synchronously on selection and reuses it", (locale, cancel) => {
    const result = runStartupProbe(
      bundle,
      `
      i18n.addResource("en", "translation", "startupProbeOnlyInEnglish", "English fallback");
      i18n.changeLanguage(${JSON.stringify(locale)});
      if (i18n.language !== ${JSON.stringify(locale)}) throw new Error("Language selection became asynchronous");
      i18n.changeLanguage("en");
      i18n.changeLanguage(${JSON.stringify(locale)});
    `,
    );
    expect(result).toEqual({
      evaluated: ["en", locale],
      registered: ["en", locale],
      language: locale,
      cancel,
      fallback: "English fallback",
    });
  });
});

describe("downloaded translation startup (web)", () => {
  let bundle: string;
  let offlineBundle: string;
  beforeAll(async () => {
    [bundle, offlineBundle] = await Promise.all([
      bundleEntry("i18next.web.ts", []),
      bundleEntry("i18next.web.ts", [unreachableRussian]),
    ]);
  });

  it("starts with English only", () => {
    expect(runStartupProbe(bundle)).toMatchObject({
      evaluated: ["en"],
      registered: ["en"],
      language: "en",
      cancel: "Cancel",
    });
  });

  it.each(cancelByLocale)("downloads %s once, on selection", (locale, cancel) => {
    const result = runStartupProbe(
      bundle,
      `
      i18n.addResource("en", "translation", "startupProbeOnlyInEnglish", "English fallback");
      const selection = i18n.changeLanguage(${JSON.stringify(locale)});
      if (i18n.language !== "en") throw new Error("Switched before the translation arrived");
      await selection;
      await i18n.changeLanguage("en");
      i18n.changeLanguage(${JSON.stringify(locale)});
      if (i18n.language !== ${JSON.stringify(locale)}) throw new Error("A downloaded language was fetched again");
    `,
    );
    expect(result).toEqual({
      evaluated: ["en", locale],
      registered: ["en", locale],
      language: locale,
      cancel,
      fallback: "English fallback",
    });
  });

  it("starts downloading the browser's language at startup", () => {
    const result = runStartupProbe(
      bundle,
      `
      await new Promise((resolve) => setTimeout(resolve, 50));
      i18n.changeLanguage("ja");
      if (i18n.language !== "ja") throw new Error("The browser's language was not ready");
    `,
      ["ja-JP", "en-US"],
    );
    expect(result).toMatchObject({ evaluated: ["en", "ja"], language: "ja", cancel: "キャンセル" });
  });

  it("falls back to English when a language cannot be downloaded", () => {
    const result = runStartupProbe(
      offlineBundle,
      `
      i18n.services.backendConnector.retryTimeout = 1;
      await i18n.changeLanguage("ru");
    `,
    );
    expect(result).toMatchObject({
      evaluated: ["en"],
      registered: ["en"],
      language: "ru",
      cancel: "Cancel",
    });
  });
});
