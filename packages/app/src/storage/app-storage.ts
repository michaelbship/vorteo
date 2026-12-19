import AsyncStorage from "@react-native-async-storage/async-storage";
export default AsyncStorage;

/** Native storage has no synchronous read, so startup reads nothing before the settings load. */
export function readItemSync(_key: string): string | null {
  return null;
}
