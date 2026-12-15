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

export interface ReceiptNotice {
  id: string;
  tone: "hint" | "error";
  text: string;
}

function joinList(items?: string[]): string {
  return items ? items.join(", ") : "";
}

function buildMigrationReceiptHints(result: DevMigrationResult): ReceiptNotice[] {
  const notices: ReceiptNotice[] = [];
  if (result.cwdRemapped > 0) {
    notices.push({
      id: "cwd-remapped",
      tone: "hint",
      text: `Remapped ${result.cwdRemapped} workspace path${result.cwdRemapped === 1 ? "" : "s"} from container paths to your Host projects directory.`,
    });
  }
  if ((result.schedulesPaused ?? 0) > 0) {
    notices.push({
      id: "schedules-paused",
      tone: "hint",
      text: `${result.schedulesPaused} schedule(s) arrived paused (${joinList(result.pausedScheduleNames)}) so Dev and Host do not run them twice. Resume them in Schedules after retiring the container.`,
    });
  }
  if (result.homeTranscriptsUnavailable) {
    notices.push({
      id: "home-transcripts-unavailable",
      tone: "hint",
      text: "Default-home provider transcripts (~/.claude, ~/.codex, ~/.pi) were unavailable because only /home/paseo/.paseo is bind-mounted.",
    });
  }
  if ((result.unmappedAccountsCount ?? 0) > 0) {
    notices.push({
      id: "unmapped-accounts",
      tone: "hint",
      text: `${result.unmappedAccountsCount} Dev-only account(s) (${joinList(result.unmappedAccountIds)}) are not bound on this Host; their transcripts were preserved in the backup directory instead of creating new Host accounts.`,
    });
  }
  if ((result.bothChangedKeptHostCount ?? 0) > 0) {
    notices.push({
      id: "both-changed",
      tone: "hint",
      text: `${result.bothChangedKeptHostCount} file(s) changed on both Dev and Host since the last run (${joinList(result.bothChangedPaths)}). Host copies were kept and the newer Dev copies are saved in the pre-migration backup directory.`,
    });
  }
  if ((result.excludedCount ?? 0) > 0) {
    notices.push({
      id: "excluded-items",
      tone: "hint",
      text: `${result.excludedCount} item(s) left out at your choice (${joinList(result.excludedPaths)}); any readable Dev copies are kept in the pre-migration backup directory.`,
    });
  }
  const reconciliationNote = formatMigrationReconciliationNote(result);
  if (reconciliationNote) {
    notices.push({ id: "reconciliation", tone: "hint", text: reconciliationNote });
  }
  return notices;
}

function buildMigrationReceiptErrors(result: DevMigrationResult): ReceiptNotice[] {
  const notices: ReceiptNotice[] = [];
  if (result.registryImportError) {
    notices.push({
      id: "registry-import-error",
      tone: "error",
      text: `Host startup could not import staged Dev registries (${result.registryImportError}). Re-run data migration before removing or converting the Dev container.`,
    });
  }
  if (result.registryImportPending) {
    notices.push({
      id: "registry-import-pending",
      tone: "error",
      text: "New Dev projects, workspaces, or labels are staged for Host import. Restart the Host daemon through Installation controls so Host loads them before removing or converting the Dev container.",
    });
  }
  if ((result.conflictsCount ?? 0) > 0) {
    notices.push({
      id: "conflicts",
      tone: "error",
      text: `${result.conflictsCount} item(s) could not be imported automatically (${joinList(result.conflictPaths)}). Their Dev copies are preserved in the backup directory.`,
    });
  }
  if ((result.unreadableEntries ?? 0) > 0) {
    notices.push({
      id: "unreadable",
      tone: "error",
      text: `${result.unreadableEntries} unreadable Dev entry(ies) (${joinList(result.unreadablePaths)}).`,
    });
  }
  return notices;
}

export function buildMigrationReceiptNotices(result: DevMigrationResult): ReceiptNotice[] {
  return [...buildMigrationReceiptHints(result), ...buildMigrationReceiptErrors(result)];
}

export function collectMigrationExcludableItems(result?: DevMigrationResult): string[] {
  if (!result) return [];
  const items = [
    ...(result.excludedPaths ?? []),
    ...(result.conflictPaths ?? []),
    ...(result.unreadablePaths ?? []),
  ];
  return Array.from(new Set(items));
}

export function formatMigrationReconciliationNote(result: DevMigrationResult): string | null {
  const parts: string[] = [];
  if ((result.updatedOnRerunCount ?? 0) > 0) {
    parts.push(`${result.updatedOnRerunCount} Host file(s) updated from newer Dev copies`);
  }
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
