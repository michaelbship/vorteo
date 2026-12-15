import { z } from "zod";

export const DevMigrationInventorySchema = z.object({
  sourceKind: z.enum(["bind-mount", "docker-cp", "unavailable"]),
  unavailableReason: z.enum(["container-absent", "no-bind-mount"]).optional(),
  sourceDigest: z.string().optional(),
  conversations: z.number().int().nonnegative(),
  newConversations: z.number().int().nonnegative(),
  alreadyOnHostConversations: z.number().int().nonnegative(),
  journals: z.number().int().nonnegative(),
  requests: z.number().int().nonnegative(),
  uploads: z.number().int().nonnegative(),
  creations: z.number().int().nonnegative(),
  projects: z.number().int().nonnegative(),
  schedules: z.number().int().nonnegative(),
  providerFiles: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  symlinksSkipped: z.number().int().nonnegative(),
  unreadableEntries: z.number().int().nonnegative().optional(),
  unreadablePaths: z.array(z.string()).optional(),
  nonInertSkipped: z.number().int().nonnegative().optional(),
});
export type DevMigrationInventory = z.infer<typeof DevMigrationInventorySchema>;

export const DevMigrationResultSchema = z.object({
  sourceDigest: z.string().optional(),
  conversationsMigrated: z.number().int().nonnegative(),
  conversationsSkipped: z.number().int().nonnegative(),
  journalsMigrated: z.number().int().nonnegative(),
  uploadsMigrated: z.number().int().nonnegative(),
  creationsMigrated: z.number().int().nonnegative(),
  projectsMigrated: z.number().int().nonnegative(),
  workspacesMigrated: z.number().int().nonnegative().optional(),
  labelsMigrated: z.number().int().nonnegative().optional(),
  schedulesMigrated: z.number().int().nonnegative(),
  providerFilesMigrated: z.number().int().nonnegative(),
  filesCopied: z.number().int().nonnegative(),
  filesSkipped: z.number().int().nonnegative(),
  conflictsCount: z.number().int().nonnegative().optional(),
  conflictPaths: z.array(z.string()).optional(),
  unreadableEntries: z.number().int().nonnegative().optional(),
  unreadablePaths: z.array(z.string()).optional(),
  symlinksRejected: z.number().int().nonnegative(),
  bytesCopied: z.number().int().nonnegative(),
  cwdRemapped: z.number().int().nonnegative(),
  unremappedPathsCount: z.number().int().nonnegative().optional(),
  projectsMatchedExisting: z.number().int().nonnegative().optional(),
  workspacesSkippedExisting: z.number().int().nonnegative().optional(),
  workspacesDuplicateCwd: z.number().int().nonnegative().optional(),
  labelsSkippedExisting: z.number().int().nonnegative().optional(),
  systemEntriesSkipped: z.number().int().nonnegative().optional(),
  registryImportPending: z.boolean().optional(),
  registryImportError: z.string().optional(),
});
export type DevMigrationResult = z.infer<typeof DevMigrationResultSchema>;

export const DevMigrationStateSchema = z.object({
  stage: z.enum(["none", "inspected", "migrated", "converted"]),
  sourceDigest: z.string().optional(),
  inspectedAt: z.string().optional(),
  migratedAt: z.string().optional(),
  convertedAt: z.string().optional(),
  backupDir: z.string().optional(),
  receiptPath: z.string().optional(),
  nodeProfile: z.enum(["full-user", "scoped-user"]).optional(),
  nodeBootstrapCommand: z.string().optional(),
  nodeInstalledInContainer: z.boolean().optional(),
  workerHealthVerified: z.boolean().optional(),
  inventory: DevMigrationInventorySchema.optional(),
  result: DevMigrationResultSchema.optional(),
});
export type DevMigrationState = z.infer<typeof DevMigrationStateSchema>;

export const DevEnvironmentStatusSchema = z.object({
  state: z.enum(["not-installed", "active", "ignored", "removing", "removed", "converted"]),
  revision: z.string().min(1),
  environmentId: z.string().optional(),
  containerName: z.string().optional(),
  detail: z.string().optional(),
  recoveryImageId: z.string().optional(),
  activationPending: z.boolean().optional(),
  migration: DevMigrationStateSchema.optional(),
});
export type DevEnvironmentStatus = z.infer<typeof DevEnvironmentStatusSchema>;

export const DevEnvironmentChangeSchema = z
  .strictObject({
    action: z.enum([
      "ignore",
      "resume",
      "remove",
      "retry",
      "inspect-migration",
      "migrate-data",
      "convert-to-node",
    ]),
    revision: z.string().min(1),
    confirmRemoval: z.literal(true).optional(),
    confirmWithoutDataMigration: z.literal(true).optional(),
    confirmConvert: z.literal(true).optional(),
    nodeProfile: z.enum(["full-user", "scoped-user"]).optional(),
    hostProjectsRoot: z.string().startsWith("/").optional(),
  })
  .refine((input) => (input.action === "remove") === (input.confirmRemoval === true), {
    message: "Confirm removal only when permanently removing the Dev environment.",
  })
  .refine(
    (input) =>
      input.confirmWithoutDataMigration !== true ||
      input.action === "remove" ||
      input.action === "retry",
    {
      message:
        "Skip-unavailable acknowledgement is only valid when removing or retrying removal of the Dev environment.",
    },
  )
  .refine((input) => (input.action === "convert-to-node") === (input.confirmConvert === true), {
    message: "Confirm conversion only when converting the Dev container to an Execution Node.",
  });
export type DevEnvironmentChange = z.infer<typeof DevEnvironmentChangeSchema>;
