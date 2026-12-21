import type { BackendModule, ReadCallback, ResourceKey } from "i18next";
import { createAppI18n } from "./i18next-instance";
import { resolveSupportedLocale, type SupportedLocale } from "./locales";
import { en } from "./resources/en";
import { readSavedLanguage } from "./saved-language";

// Web. English ships in the entry so a first render never waits for it; every other
// language downloads as its own chunk the first time it is selected. Native bundles every
// language for offline use (i18next.ts). The language provider holds the first render
// until the selected language is ready, so the app never paints in English first.
const downloads: Record<Exclude<SupportedLocale, "en">, () => Promise<ResourceKey>> = {
  ar: () => import("./resources/ar").then((module) => module.ar),
  es: () => import("./resources/es").then((module) => module.es),
  fr: () => import("./resources/fr").then((module) => module.fr),
  ja: () => import("./resources/ja").then((module) => module.ja),
  ko: () => import("./resources/ko").then((module) => module.ko),
  "pt-BR": () => import("./resources/pt-BR").then((module) => module.ptBR),
  ru: () => import("./resources/ru").then((module) => module.ru),
  "zh-CN": () => import("./resources/zh-CN").then((module) => module.zhCN),
};

function isDownloaded(language: string): language is keyof typeof downloads {
  return Object.hasOwn(downloads, language);
}

async function download(language: keyof typeof downloads, callback: ReadCallback): Promise<void> {
  let translation: ResourceKey;
  try {
    translation = await downloads[language]();
  } catch (error) {
    // `true` marks the failure as retryable: i18next retries with backoff, and if every
    // attempt fails the language shows its English fallback.
    callback(error instanceof Error ? error : new Error(String(error)), true);
    return;
  }
  callback(null, translation);
}

const downloadedTranslations: BackendModule = {
  type: "backend",
  init() {},
  read(language, _namespace, callback) {
    if (language === "en") {
      callback(null, en);
      return;
    }
    if (!isDownloaded(language)) {
      callback(null, undefined);
      return;
    }
    void download(language, callback);
  },
};

const i18n = createAppI18n(downloadedTranslations);

// Start downloading the language startup will show (the saved one, else the browser's) while
// the rest of the app loads, so the first render usually finds it ready.
if (typeof navigator !== "undefined") {
  const initial = resolveSupportedLocale(readSavedLanguage(), navigator.languages ?? []);
  if (initial !== "en") {
    void i18n.loadLanguages(initial).catch((error) => {
      console.warn("[i18n] Failed to preload initial language", error);
    });
  }
}

export { i18n };
