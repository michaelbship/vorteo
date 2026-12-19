interface SidebarAuthorityIds {
  discovered: string | undefined;
  remembered: string | undefined;
  registered: readonly string[];
}

export function resolveSidebarAuthorityId({
  discovered,
  remembered,
  registered,
}: SidebarAuthorityIds): string | undefined {
  if (discovered !== undefined) return discovered;
  if (remembered !== undefined && registered.includes(remembered)) return remembered;
  return registered.length === 1 ? registered[0] : undefined;
}
