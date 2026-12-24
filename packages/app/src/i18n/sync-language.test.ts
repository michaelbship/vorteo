import { createInstance } from "i18next";
import { describe, expect, it, vi } from "vitest";
import { ensureI18nLanguageForRender } from "./sync-language";

describe("ensureI18nLanguageForRender", () => {
  it("changes the i18n language before callers render children", () => {
    const calls: string[] = [];
    const i18n = {
      language: "en",
      changeLanguage: (locale: string) => {
        calls.push(locale);
        i18n.language = locale;
        return Promise.resolve();
      },
    };

    ensureI18nLanguageForRender("zh-CN", i18n);

    expect(i18n.language).toBe("zh-CN");
    expect(calls).toEqual(["zh-CN"]);
  });

  it("does not request a language again while it is still downloading", () => {
    const changeLanguage = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    ensureI18nLanguageForRender("ja", {
      language: "en",
      isLanguageChangingTo: "ja",
      changeLanguage,
    });

    expect(changeLanguage).not.toHaveBeenCalled();
  });

  it("does not call changeLanguage when the current language already matches", () => {
    const changeLanguage = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    ensureI18nLanguageForRender("en", {
      language: "en",
      changeLanguage,
    });

    expect(changeLanguage).not.toHaveBeenCalled();
  });

  it("keeps the latest choice when the user returns to a language before another one downloads", async () => {
    const i18n = createInstance();
    let finishFrench: ((error: null, resources: Record<string, string>) => void) | undefined;
    await i18n
      .use({
        type: "backend",
        init() {},
        read(
          language: string,
          _namespace: string,
          callback: (error: null, resources: Record<string, string>) => void,
        ) {
          if (language === "fr") finishFrench = callback;
          else callback(null, { label: "English" });
        },
      })
      .init({
        lng: "en",
        fallbackLng: "en",
        partialBundledLanguages: true,
        resources: { en: { translation: { label: "English" } } },
      });

    ensureI18nLanguageForRender("fr", i18n);
    ensureI18nLanguageForRender("en", i18n);
    finishFrench?.(null, { label: "Français" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(i18n.language).toBe("en");
  });
});
