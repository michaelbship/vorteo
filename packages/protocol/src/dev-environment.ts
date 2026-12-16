import { z } from "zod";

/**
 * A conversation the Host imported from an earlier move whose Dev copy changed afterwards. The
 * Host's thread was kept. `sessionId` and `cwd` say where Dev's newer session was copied on the
 * Host, with no thread pointing at it, so the owner can resume it by hand.
 */
export const KeptFromHostConversationSchema = z.object({
  path: z.string(),
  title: z.string().optional(),
  devUpdatedAt: z.string().optional(),
  sessionId: z.string().optional(),
  cwd: z.string().optional(),
  /** Hash of Dev's copy when it was reported, so only a later change is asked about again. */
  devSha256: z.string().optional(),
});
export type KeptFromHostConversation = z.infer<typeof KeptFromHostConversationSchema>;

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
  messageQueues: z.number().int().nonnegative().optional(),
  providerFiles: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  symlinksSkipped: z.number().int().nonnegative(),
  unreadableEntries: z.number().int().nonnegative().optional(),
  unreadablePaths: z.array(z.string()).optional(),
  nonInertSkipped: z.number().int().nonnegative().optional(),
  homeTranscriptsUnavailable: z.boolean().optional(),
  python3Missing: z.boolean().optional(),
  python3Detail: z.string().optional(),
  devContainerRunning: z.boolean().optional(),
  runningAgents: z.array(z.string()).optional(),
  /** Full IDs of the running Dev agents, in the order of `runningAgents`. */
  runningAgentIds: z.array(z.string()).optional(),
  /** The Dev daemon could not be asked, so the running agents are not known. */
  runningAgentsUnknown: z.boolean().optional(),
});
export type DevMigrationInventory = z.infer<typeof DevMigrationInventorySchema>;

// Optional on an in-progress polling response. Never expose filenames or record contents.
export const DevMigrationProgressSchema = z.object({
  removalStep: z.enum(["image", "remove"]).optional(),
  phase: z.enum(["scan", "copy", "stage", "verify", "finish"]),
  group: z.enum([
    "projects",
    "agents",
    "agent-journals",
    "message-queues",
    "agent-requests",
    "agent-switch-history",
    "schedules",
    "uploads",
    "message-queue-attachments",
    "managed",
    "sessions",
    "backup",
    "receipt",
  ]),
  processed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  filesProcessed: z.number().int().nonnegative().optional(),
  conversations: z.number().int().nonnegative().optional(),
  bytesCopied: z.number().int().nonnegative().optional(),
});
export type DevMigrationProgress = z.infer<typeof DevMigrationProgressSchema>;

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
  schedulesPaused: z.number().int().nonnegative().optional(),
  pausedScheduleNames: z.array(z.string()).optional(),
  providerFilesMigrated: z.number().int().nonnegative(),
  homeTranscriptsUnavailable: z.boolean().optional(),
  recoveredHistoryCount: z.number().int().nonnegative().optional(),
  historyDroppedCount: z.number().int().nonnegative().optional(),
  switchHistorySkippedCount: z.number().int().nonnegative().optional(),
  unmappedAccountsCount: z.number().int().nonnegative().optional(),
  unmappedAccountIds: z.array(z.string()).optional(),
  filesCopied: z.number().int().nonnegative(),
  filesSkipped: z.number().int().nonnegative(),
  updatedOnRerunCount: z.number().int().nonnegative().optional(),
  bothChangedKeptHostCount: z.number().int().nonnegative().optional(),
  bothChangedPaths: z.array(z.string()).optional(),
  /**
   * Conversations the Host imported from an earlier move whose Dev copy changed afterwards. The
   * Host's copy was kept; Dev's is only in this move's backup. Named so the owner can be asked
   * before a cutover.
   */
  keptFromHostConversations: z.array(z.lazy(() => KeptFromHostConversationSchema)).optional(),
  excludedCount: z.number().int().nonnegative().optional(),
  excludedPaths: z.array(z.string()).optional(),
  conflictsCount: z.number().int().nonnegative().optional(),
  conflictPaths: z.array(z.string()).optional(),
  unreadableEntries: z.number().int().nonnegative().optional(),
  unreadablePaths: z.array(z.string()).optional(),
  symlinksRejected: z.number().int().nonnegative(),
  bytesCopied: z.number().int().nonnegative(),
  cwdRemapped: z.number().int().nonnegative(),
  unremappedPathsCount: z.number().int().nonnegative().optional(),
  projectsMatchedExisting: z.number().int().nonnegative().optional(),
  workspacesMatchedExisting: z.number().int().nonnegative().optional(),
  workspacesSkippedExisting: z.number().int().nonnegative().optional(),
  workspacesDuplicateCwd: z.number().int().nonnegative().optional(),
  labelsSkippedExisting: z.number().int().nonnegative().optional(),
  systemEntriesSkipped: z.number().int().nonnegative().optional(),
  stagedImportId: z.string().optional(),
  registryImportPending: z.boolean().optional(),
  registryImportError: z.string().optional(),
  registryImportSkippedCount: z.number().int().nonnegative().optional(),
  registryImportSkippedItems: z.array(z.string()).optional(),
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
  /**
   * Every kept-from-Host conversation since the first move, by path. A later move adds to it and
   * never removes from it: the latest move alone reports only what changed since the one before.
   */
  keptFromHostPending: z.array(KeptFromHostConversationSchema).optional(),
  /** Paths of that set the owner has acknowledged for a cutover. */
  keptFromHostAcknowledged: z.array(z.string()).optional(),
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
  capabilities: z
    .object({
      // COMPAT(devMigrationExcludeAllConflicts): added 2026-12-14; the app sends
      // excludeAllConflicts only when advertised. Remove the gate after 2027-06-14.
      // COMPAT(devHistoryRecovery): only request recovery on supporting Hosts.
      recoverLegacyHistory: z.boolean().optional(),
      // COMPAT(devMigrationPolling): older clients keep synchronous responses.
      migrationPolling: z.boolean().optional(),
      excludeAllConflicts: z.boolean().optional(),
      // COMPAT(devMigrationStopContainer): added 2026-12-15. The Host stops and starts the Dev
      // container itself when the owner confirms; the app sends confirmStopContainer,
      // acknowledgedRunningAgents and acknowledgedAgentsUnknown only when advertised, and a
      // Host that advertises it also reports runningAgentIds and runningAgentsUnknown in the
      // inventory, and accepts acknowledgeKeptFromHost and keepEditedSupervisorConfig. Remove the
      // gate after 2027-06-15.
      stopContainer: z.boolean().optional(),
      // COMPAT(devMigrationQuitDocker): added 2026-12-15. The Host can quit Docker Desktop after
      // the Dev container is removed; the app sends the quit-docker action only when advertised.
      // Remove the gate after 2027-06-15.
      quitDocker: z.boolean().optional(),
    })
    .optional(),
  migration: DevMigrationStateSchema.optional(),
  /**
   * A conversion that did not finish left the Dev container's supervisor config edited (its
   * legacy service does not start by itself). `restoreProblem` says why the saved original
   * cannot be put back, when it cannot.
   */
  interruptedConversion: z.object({ restoreProblem: z.string().optional() }).optional(),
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
      // Send only when status.capabilities.quitDocker is advertised; older Hosts reject it.
      "quit-docker",
    ]),
    revision: z.string().min(1),
    confirmRemoval: z.literal(true).optional(),
    confirmWithoutDataMigration: z.literal(true).optional(),
    confirmConvert: z.literal(true).optional(),
    nodeProfile: z.enum(["full-user", "scoped-user"]).optional(),
    recoverLegacyHistory: z.literal(true).optional(),
    migrationJobId: z.uuid().optional(),
    hostProjectsRoot: z.string().startsWith("/").optional(),
    excludeConflictPaths: z.array(z.string().min(1)).max(5000).optional(),
    excludeAllConflicts: z.literal(true).optional(),
    clearExcludedPaths: z.array(z.string().min(1)).max(5000).optional(),
    resetExclusions: z.literal(true).optional(),
    /**
     * The owner was told the running Dev container will be stopped (interrupting any running Dev
     * agents) and confirmed. Send only when status.capabilities.stopContainer is advertised.
     */
    confirmStopContainer: z.literal(true).optional(),
    /**
     * Full IDs of the running Dev agents named in the confirmation the owner accepted. The Host
     * refuses the stop when an agent is running that is not listed, so new work is never
     * interrupted unseen.
     */
    acknowledgedRunningAgents: z.array(z.string().min(1)).max(200).optional(),
    /**
     * The owner was told that Dev could not be asked which agents are running and confirmed
     * anyway. Without it the Host refuses to stop a Dev daemon it could not ask.
     */
    acknowledgedAgentsUnknown: z.literal(true).optional(),
    /** The owner confirmed quitting Docker Desktop on the Host. */
    confirmQuitDocker: z.literal(true).optional(),
    /**
     * Paths of the kept-from-Host conversations the owner was shown and accepted for a cutover.
     * The Host refuses when they are not exactly its unacknowledged set, so a list that changed
     * since the dialog is asked about again. Sent only in response to a status that lists them.
     */
    acknowledgeKeptFromHost: z.array(z.string().min(1)).max(5000).optional(),
    /**
     * The saved original of the Dev container's supervisor config cannot be restored and the
     * owner chose to keep the edited one: its legacy service will not start by itself.
     */
    keepEditedSupervisorConfig: z.literal(true).optional(),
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
  .refine(
    (input) =>
      input.confirmStopContainer !== true ||
      input.action === "migrate-data" ||
      input.action === "remove" ||
      input.action === "retry",
    { message: "Stopping the Dev container is only valid when migrating or removing it." },
  )
  .refine(
    (input) =>
      (input.acknowledgedRunningAgents === undefined &&
        input.acknowledgedAgentsUnknown === undefined) ||
      input.confirmStopContainer === true,
    { message: "Acknowledged agents are only valid with a confirmed container stop." },
  )
  .refine(
    (input) =>
      input.acknowledgeKeptFromHost === undefined ||
      input.action === "remove" ||
      input.action === "retry" ||
      input.action === "convert-to-node",
    { message: "Kept-from-Host acknowledgement is only valid for a cutover." },
  )
  .refine(
    (input) => input.keepEditedSupervisorConfig !== true || input.action === "convert-to-node",
    { message: "Keeping the edited supervisor config is only valid when converting." },
  )
  .refine((input) => (input.action === "quit-docker") === (input.confirmQuitDocker === true), {
    message: "Confirm quitting Docker only with the quit-docker action.",
  })
  .refine((input) => (input.action === "convert-to-node") === (input.confirmConvert === true), {
    message: "Confirm conversion only when converting the Dev container to an Execution Node.",
  })
  .refine(
    (input) =>
      (!input.excludeConflictPaths?.length &&
        input.excludeAllConflicts !== true &&
        !input.clearExcludedPaths?.length &&
        input.resetExclusions !== true) ||
      input.action === "migrate-data",
    {
      message: "Excluded conflict options are only valid when migrating Dev data.",
    },
  );
export type DevEnvironmentChange = z.infer<typeof DevEnvironmentChangeSchema>;
