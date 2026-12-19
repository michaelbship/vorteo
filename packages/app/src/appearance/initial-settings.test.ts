import { describe, expect, it } from "vitest";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings/keys";
import { DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings/storage";
import { readInitialWebAppSettings } from "./initial-settings";

function storageWith(values: Record<string, string>): Pick<Storage, "getItem"> {
  return { getItem: (key) => values[key] ?? null };
}

describe("readInitialWebAppSettings", () => {
  it("reads the saved appearance before the settings query loads", () => {
    const settings = readInitialWebAppSettings(
      storageWith({
        [APP_SETTINGS_KEY]: JSON.stringify({ theme: "starship-light", uiBaseFontSize: 15 }),
      }),
    );
    expect(settings?.theme).toBe("starship-light");
    expect(settings?.uiBaseFontSize).toBe(15);
  });

  it("starts from the defaults when nothing is saved or the saved text is torn", () => {
    expect(readInitialWebAppSettings(storageWith({}))).toBe(DEFAULT_CLIENT_SETTINGS);
    expect(readInitialWebAppSettings(storageWith({ [APP_SETTINGS_KEY]: "{not-json" }))).toBe(
      DEFAULT_CLIENT_SETTINGS,
    );
  });

  it("reads nothing when there is no web storage, so the settings query decides", () => {
    expect(readInitialWebAppSettings(null)).toBeNull();
  });
});
