import * as Localization from "expo-localization";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { i18n as I18n } from "i18next";
import { I18nextProvider } from "react-i18next";
import { isWeb } from "@/constants/platform";
import { useAppSettings } from "@/hooks/use-settings";
import { i18n } from "./i18next";
import { resolveSupportedLocale, type SupportedLocale } from "./locales";
import { readSavedLanguage } from "./saved-language";
import { ensureI18nLanguageForRender } from "./sync-language";

interface I18nProviderProps {
  children: ReactNode;
}

/** The longest the first render waits for a downloaded language before English shows. */
export const FIRST_LANGUAGE_WAIT_MS = 1500;

function getSystemLocales(): string[] {
  if (isWeb && typeof navigator !== "undefined" && navigator.languages?.length > 0) {
    return [...navigator.languages];
  }

  return Localization.getLocales().map((locale) => locale.languageTag);
}

interface FirstLanguage {
  instance: I18n;
  locale: SupportedLocale;
}

/**
 * Web downloads languages other than English on first use (i18next.web.ts). When the first
 * language is one of those and has not arrived, the app keeps showing the boot screen rather
 * than painting in English and switching. English, and a language already downloaded, render
 * at once. Later switches keep the current language until the next one arrives. Native reads
 * every language synchronously, so it never waits.
 */
function useFirstLanguageReady({ instance, locale }: FirstLanguage): boolean {
  const [ready, setReady] = useState(() => !isWeb || instance.language === locale);

  useEffect(() => {
    if (ready) return;
    const timeout = setTimeout(() => setReady(true), FIRST_LANGUAGE_WAIT_MS);
    return () => clearTimeout(timeout);
  }, [ready]);

  useEffect(() => {
    if (ready) return;
    const update = () => {
      if (instance.language === locale) setReady(true);
    };
    instance.on("languageChanged", update);
    update();
    return () => instance.off("languageChanged", update);
  }, [ready, locale, instance]);

  return ready;
}

interface LanguageGateProps {
  instance: I18n;
  locale: SupportedLocale;
  children: ReactNode;
}

/** Holds the app until its first language is ready, for at most FIRST_LANGUAGE_WAIT_MS. */
export function LanguageGate({ instance, locale, children }: LanguageGateProps) {
  ensureI18nLanguageForRender(locale, instance);
  const ready = useFirstLanguageReady({ instance, locale });
  return <I18nextProvider i18n={instance}>{ready ? children : null}</I18nextProvider>;
}

export function I18nProvider({ children }: I18nProviderProps) {
  const { settings, isLoading } = useAppSettings();
  const systemLocales = useMemo(() => getSystemLocales(), []);
  // Until the settings load, the language saved in storage (read without waiting on web) picks
  // the locale, so a saved choice is never preceded by the browser's language.
  const [savedLanguage] = useState(readSavedLanguage);
  const language = isLoading ? savedLanguage : settings.language;
  const locale = resolveSupportedLocale(language, systemLocales);

  return (
    <LanguageGate instance={i18n} locale={locale}>
      {children}
    </LanguageGate>
  );
}
