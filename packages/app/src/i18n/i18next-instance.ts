import { createInstance, type BackendModule, type i18n as I18n } from "i18next";
import { initReactI18next } from "react-i18next";
import { observeI18nInit } from "./init";
import { en } from "./resources/en";

/**
 * The app's i18next instance. English is registered up front; every other language is read
 * through `translations`, which each platform supplies (`i18next.ts`, `i18next.web.ts`).
 */
export function createAppI18n(translations: BackendModule): I18n {
  const i18n = createInstance();

  observeI18nInit(
    i18n
      .use(translations)
      .use(initReactI18next)
      .init({
        compatibilityJSON: "v4",
        fallbackLng: "en",
        lng: "en",
        partialBundledLanguages: true,
        resources: {
          en: { translation: en },
        },
        interpolation: {
          escapeValue: false,
        },
        react: {
          useSuspense: false,
        },
      }),
  );

  return i18n;
}
