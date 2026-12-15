import { usageTone } from "@/provider-usage/tone";
import { usedPercent } from "./model";
import type { UsageTone, UsageWindow } from "./types";

/** A window's tone: amber from 70% used, red only when nothing is left, as every usage bar reads. */
export function windowTone(window: UsageWindow): UsageTone {
  return usageTone(usedPercent(window), window.tone);
}
