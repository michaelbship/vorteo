import type { BackendModule } from "i18next";
import { createAppI18n } from "./i18next-instance";
import { en } from "./resources/en";

// Native. Literal requires keep every locale bundled for offline use, while evaluating
// its resource module only when selected. Synchronous reads preserve the language
// provider's contract: translations are ready before it renders children.
// Web loads languages on demand instead; see i18next.web.ts.
const bundledTranslations: BackendModule = {
  type: "backend",
  init() {},
  read(language, _namespace, callback) {
    switch (language) {
      case "en":
        callback(null, en);
        return;
      case "ar":
        callback(null, require("./resources/ar").ar);
        return;
      case "es":
        callback(null, require("./resources/es").es);
        return;
      case "fr":
        callback(null, require("./resources/fr").fr);
        return;
      case "ja":
        callback(null, require("./resources/ja").ja);
        return;
      case "ko":
        callback(null, require("./resources/ko").ko);
        return;
      case "pt-BR":
        callback(null, require("./resources/pt-BR").ptBR);
        return;
      case "ru":
        callback(null, require("./resources/ru").ru);
        return;
      case "zh-CN":
        callback(null, require("./resources/zh-CN").zhCN);
        return;
      default:
        callback(null, undefined);
    }
  },
};

const i18n = createAppI18n(bundledTranslations);

export { i18n };
