import AsyncStorage from "@react-native-async-storage/async-storage";
import { isDemoSession } from "@/demo/mode";
import { isIsolatedDemoPreview } from "@/demo/preview";
import { DEMO_HOSTS } from "@/demo/host";

const PREFIX = isDemoSession() ? "vorteo:demo:" : "vorteo:preview-welcome:";
const demoStorage = {
  async getAllKeys(): Promise<string[]> {
    const storage = window.sessionStorage;
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(PREFIX)) keys.push(key.slice(PREFIX.length));
    }
    return keys;
  },
  async getItem(key: string): Promise<string | null> {
    const saved = window.sessionStorage.getItem(PREFIX + key);
    if (saved !== null) return saved;
    // The demo starts with its simulated installation's Host and Dev, so both show while locked.
    if (key === "@paseo:daemon-registry") return JSON.stringify(isDemoSession() ? DEMO_HOSTS : []);
    return null;
  },
  async setItem(key: string, value: string): Promise<void> {
    window.sessionStorage.setItem(PREFIX + key, value);
  },
  async removeItem(key: string): Promise<void> {
    window.sessionStorage.removeItem(PREFIX + key);
  },
};

const isolated = isDemoSession() || isIsolatedDemoPreview;

/**
 * Reads an item without waiting, for the few values startup needs before its first render.
 * Null when the item is absent or storage cannot be read.
 */
export function readItemSync(key: string): string | null {
  try {
    return isolated
      ? window.sessionStorage.getItem(PREFIX + key)
      : window.localStorage.getItem(key);
  } catch {
    // Storage can be blocked (private browsing, sandboxed frames); startup then reads nothing.
    return null;
  }
}

export default isolated ? demoStorage : AsyncStorage;
