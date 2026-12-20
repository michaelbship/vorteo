export function isSharedWorkflowProfile(id: string): boolean {
  return id.startsWith("shared-workflow/") || id.startsWith("shared-profile/");
}
