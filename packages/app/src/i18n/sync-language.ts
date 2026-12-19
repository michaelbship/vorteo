import type { SupportedLocale } from "./locales";

interface I18nLanguageController {
  language?: string;
  /** Set by i18next while a change waits for its translations; absent from its typings. */
  isLanguageChangingTo?: string;
  changeLanguage: (language: SupportedLocale) => Promise<unknown>;
}

type I18nErrorReporter = (message: string, error: unknown) => void;

export const reportI18nError: I18nErrorReporter = (message, error) => {
  console.error(message, error);
};

export function ensureI18nLanguageForRender(
  locale: SupportedLocale,
  i18n: I18nLanguageController,
  reportError: I18nErrorReporter = reportI18nError,
): void {
  // On web a language downloads first, and the provider renders again meanwhile.
  if (i18n.language === locale || i18n.isLanguageChangingTo === locale) {
    return;
  }

  i18n
    .changeLanguage(locale)
    .catch((error) => reportError("[i18n] Failed to change language", error));
}
