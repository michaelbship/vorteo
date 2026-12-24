import { isWeb } from "@/constants/platform";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings/keys";
import {
  DEFAULT_CLIENT_SETTINGS,
  normalizeAppSettings,
  type AppSettings,
} from "@/hooks/use-settings/storage";
import { readItemSync } from "@/storage/app-storage";

function readWebStorageItem(
  key: string,
  storage?: Pick<Storage, "getItem"> | null,
): string | null | undefined {
  if (storage !== undefined) {
    return storage ? storage.getItem(key) : undefined;
  }
  if (!isWeb || typeof window === "undefined") return undefined;
  // The same demo-aware synchronous read the saved language uses at startup.
  return readItemSync(key);
}

/**
 * Synchronously reads saved app appearance settings on web so Render 1 can apply the saved
 * theme and mount children (including HostRuntimeBootstrapProvider) without waiting for an
 * async storage query round-trip.
 */
export function readInitialWebAppSettings(
  storage?: Pick<Storage, "getItem"> | null,
): AppSettings | null {
  const raw = readWebStorageItem(APP_SETTINGS_KEY, storage);
  if (raw === undefined) return null;
  if (raw === null) return DEFAULT_CLIENT_SETTINGS;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    // Torn or hand-edited storage: start from the defaults, as an empty store does.
    return DEFAULT_CLIENT_SETTINGS;
  }
  return normalizeAppSettings(saved);
}
