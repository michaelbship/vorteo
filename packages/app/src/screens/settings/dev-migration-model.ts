import type { DevEnvironmentStatus } from "@getpaseo/protocol/dev-environment";

export type WizardStep = "inspect" | "migrate" | "dispose" | "done";
export type NodeProfileChoice = "scoped-user" | "full-user";

export function formatMigrationBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function initialStepFor(status: DevEnvironmentStatus | null): WizardStep {
  if (!status) return "inspect";
  if (status.state === "removed" || status.state === "converted") return "done";
  if (status.migration?.stage === "migrated") return "dispose";
  return "inspect";
}
