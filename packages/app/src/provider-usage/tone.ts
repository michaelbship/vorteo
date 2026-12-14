import type { ProviderUsageTone } from "./types";

export function deriveTone(usedPct: number | null | undefined): ProviderUsageTone {
  if (usedPct == null) return "default";
  if (usedPct > 90) return "danger";
  if (usedPct >= 70) return "warning";
  return "default";
}

/**
 * How a usage bar or number reads: amber from 70% used, red only when nothing is left, which is
 * what rounds to zero, as the lanes count it. Nearly out stays amber, so red means out. Most
 * sources send red by this same percentage rule, and that red reads amber short of empty. A
 * source's red at a level its percentage does not explain is its own signal, such as a blocked
 * status, and stays red.
 */
export function usageTone(
  usedPct: number | null | undefined,
  sourceTone?: ProviderUsageTone | null,
): ProviderUsageTone {
  if (usedPct == null) return sourceTone ?? "default";
  if (100 - usedPct < 0.5) return "danger";
  const derived = deriveTone(usedPct);
  if (sourceTone === "danger" && derived !== "danger") return "danger";
  const tone = sourceTone ?? derived;
  return tone === "danger" ? "warning" : tone;
}
