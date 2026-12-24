import { APP_SETTINGS_KEY } from "@/hooks/use-settings/keys";
import { readItemSync } from "@/storage/app-storage";
import { parseAppLanguage, type AppLanguage } from "./locales";

/**
 * The language saved in the app settings, read without waiting where storage allows (web), so
 * startup uses it before the settings load instead of the browser's language. "system" when
 * nothing valid is saved, storage cannot be read, or reads are asynchronous only (native).
 */
export function readSavedLanguage(): AppLanguage {
  const raw = readItemSync(APP_SETTINGS_KEY);
  if (raw === null) return "system";
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    // The settings loader replaces an unreadable blob with defaults, whose language is "system".
    return "system";
  }
  if (typeof stored !== "object" || stored === null || !("language" in stored)) return "system";
  return parseAppLanguage(stored.language) ?? "system";
}
