import type { AgentProfile } from "@getpaseo/protocol/messages";

/** Resolve old lists without a default without writing configuration during render. */
export function defaultProfile(
  profiles: readonly AgentProfile[] | null | undefined,
  preferredId?: string,
) {
  return (
    profiles?.find((profile) => profile.id === preferredId) ??
    profiles?.find((profile) => profile.isDefault === true) ??
    profiles?.[0]
  );
}

/**
 * The profile an account starts on, from the profiles that fit it: the shared list's one default
 * when it fits, else the first that fits in the list's order. Never a per-provider group default
 * (a row's `isDefault`): each provider type keeps its own, and only one of them is the list's
 * default (review S1, 11 December). Without the list (`library` undefined), the first that fits;
 * the rows keep the list's order within a provider type.
 */
export function libraryStartProfile<T extends { id: string }>(
  fitting: readonly T[] | null | undefined,
  library: { defaultProfileId: string | null; order: readonly string[] } | undefined,
): T | undefined {
  if (!fitting?.length) return undefined;
  const preferred = library?.defaultProfileId
    ? fitting.find((profile) => profile.id === library.defaultProfileId)
    : undefined;
  if (preferred) return preferred;
  for (const id of library?.order ?? []) {
    const match = fitting.find((profile) => profile.id === id);
    if (match) return match;
  }
  return fitting[0];
}

export function ensureDefaultProfile(profiles: AgentProfile[]): AgentProfile[] {
  if (!profiles.length || profiles.some((profile) => profile.isDefault === true)) return profiles;
  return profiles.map((profile, index) =>
    index === 0 ? { ...profile, isDefault: true } : profile,
  );
}
