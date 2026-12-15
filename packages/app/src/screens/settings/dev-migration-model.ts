import type {
  DevEnvironmentStatus,
  DevMigrationInventory,
  DevMigrationResult,
} from "@getpaseo/protocol/dev-environment";

export type WizardStep = "inspect" | "migrate" | "dispose" | "done";
export type NodeProfileChoice = "scoped-user" | "full-user";

export function formatMigrationBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function inventoryFileCount(inventory?: DevMigrationInventory): number {
  if (!inventory) return 0;
  return (
    inventory.conversations +
    inventory.journals +
    inventory.requests +
    inventory.uploads +
    inventory.creations +
    inventory.projects +
    inventory.schedules +
    inventory.providerFiles
  );
}

export function canSkipDataMigration(inventory?: DevMigrationInventory): boolean {
  if (!inventory || inventory.sourceKind === "unavailable") return false;
  if ((inventory.unreadableEntries ?? 0) > 0) return false;
  return inventoryFileCount(inventory) === 0;
}

export function canRetireWithoutDataMigration(inventory?: DevMigrationInventory): boolean {
  return (
    inventory?.sourceKind === "unavailable" &&
    (inventory.unavailableReason === "container-absent" ||
      inventory.unavailableReason === "no-bind-mount")
  );
}

export function formatMigrationReconciliationNote(result: DevMigrationResult): string | null {
  const parts: string[] = [];
  if ((result.projectsMatchedExisting ?? 0) > 0) {
    parts.push(`${result.projectsMatchedExisting} project(s) matched existing Host projects`);
  }
  if ((result.workspacesSkippedExisting ?? 0) > 0) {
    parts.push(`${result.workspacesSkippedExisting} workspace(s) matched existing Host entries`);
  }
  if ((result.workspacesDuplicateCwd ?? 0) > 0) {
    parts.push(
      `${result.workspacesDuplicateCwd} workspace(s) share a folder already tracked on Host`,
    );
  }
  if ((result.labelsSkippedExisting ?? 0) > 0) {
    parts.push(`${result.labelsSkippedExisting} label(s) already existed on Host`);
  }
  if ((result.systemEntriesSkipped ?? 0) > 0) {
    parts.push(`${result.systemEntriesSkipped} Dev system entry(ies) excluded`);
  }
  if ((result.unremappedPathsCount ?? 0) > 0) {
    parts.push(`${result.unremappedPathsCount} container path(s) could not be remapped`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function shouldAutoInspectOnOpen(
  status: DevEnvironmentStatus,
  nextStep: WizardStep,
): boolean {
  if (nextStep !== "inspect") return false;
  if (status.state !== "active" && status.state !== "ignored") return false;
  const inventory = status.migration?.inventory;
  return !inventory || inventory.sourceKind === "unavailable";
}

export function activeWizardAlert(
  error: string | null,
  status: DevEnvironmentStatus | null,
): string | null {
  if (error) return error;
  if (status?.state === "removing" && status.detail) return status.detail;
  return null;
}

export function initialStepFor(status: DevEnvironmentStatus | null): WizardStep {
  if (!status) return "inspect";
  if (status.state === "removed" || status.state === "converted") return "done";
  if (status.state === "removing") return "dispose";
  if (status.migration?.stage === "migrated") return "dispose";
  return "inspect";
}
