import { create } from "zustand";

/** Whether the round Live dev button stands in the window's lower right corner. */
export const useLiveDevButton = create<{ shown: boolean }>(() => ({ shown: false }));

/** The button's 12px margin and 32px height, and 8px of air above it. */
export const LIVE_DEV_BUTTON_CLEARANCE = 52;
