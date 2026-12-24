import { createContext, useContext } from "react";

// Layout units after interface zoom. Reserve the editor's minimum before adding navigation.
export const EDITOR_MIN = 520;
export const PROFILE_LIST = 288;
export const EDITOR_MAX = 760;
export const PROFILE_SPLIT = PROFILE_LIST + EDITOR_MIN;
export const SAMPLE_WIDTH = 360;

export interface CombinedLayout {
  width: number;
  height: number;
  hasBackHeader: boolean;
}
export const CombinedSettingsContext = createContext<CombinedLayout | null>(null);

export function useCombinedSettings() {
  return useContext(CombinedSettingsContext);
}
