import type {
  DevEnvironmentStatus,
  DevMigrationInventory,
  DevMigrationResult,
} from "@getpaseo/protocol/dev-environment";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { ScrollView } from "@/components/ui/scroll-view";
import { useInstallationOwnerClient } from "@/execution-installation/panel";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";
import {
  activeWizardAlert,
  buildMigrationReceiptNotices,
  canRetireWithoutDataMigration,
  canSkipDataMigration,
  formatMigrationBytes as formatBytes,
  initialStepFor,
  shouldAutoInspectOnOpen,
  type NodeProfileChoice,
  type WizardStep,
} from "./dev-migration-model";

const SNAP_POINTS = ["90%"];
const HEADER = { title: "Migrate legacy Dev container" };

function unavailableDescription(reason?: DevMigrationInventory["unavailableReason"]): string {
  if (reason === "container-absent") {
    return "The registered legacy Dev container is already absent in Docker and no host bind mount is configured. If you retire without copying data, Dev conversations will not appear on the Host; any Docker volumes remain intact for manual recovery.";
  }
  if (reason === "no-bind-mount") {
    return "This legacy Dev container has no host-readable /home/paseo bind mount (its data lives in a Docker volume or container layer). If you retire without copying data, Dev conversations will not appear on the Host; you can recover /home/paseo/.paseo later from the Docker volume or the local vorteo-dev-recovery Docker image.";
  }
  return "Legacy Dev data could not be located on this Host. Verify Docker is running and the configured Dev data directory or disk is mounted and accessible, then rescan before continuing.";
}

function InventorySummary({ inventory }: { inventory: DevMigrationInventory }) {
  if (inventory.python3Missing) {
    return (
      <View style={styles.card} testID="dev-migration-python3-missing">
        <Text style={styles.cardTitle}>Python 3 required on Host</Text>
        <Text style={styles.errorText}>
          {inventory.python3Detail ??
            "Install Python 3 (or Xcode Command Line Tools on macOS) on this Host, then click Rescan Dev data."}
        </Text>
      </View>
    );
  }
  if (inventory.sourceKind === "unavailable") {
    return (
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Dev data directory not found</Text>
        <Text style={styles.hint}>{unavailableDescription(inventory.unavailableReason)}</Text>
      </View>
    );
  }
  const rows: [string, string][] = [
    [
      "Conversations",
      `${inventory.conversations} total (${inventory.newConversations} new, ${inventory.alreadyOnHostConversations} already on Host)`,
    ],
    [
      "Journals & queues",
      `${inventory.journals} journals · ${inventory.messageQueues ?? 0} queues`,
    ],
    ["Uploads & attachments", `${inventory.uploads} files`],
    ["Projects & schedules", `${inventory.projects} projects · ${inventory.schedules} schedules`],
    ["Provider transcripts", String(inventory.providerFiles)],
    ["Total size", formatBytes(inventory.totalBytes)],
  ];
  if (inventory.symlinksSkipped > 0) {
    rows.push(["Symlinks skipped (safety)", String(inventory.symlinksSkipped)]);
  }
  if ((inventory.unreadableEntries ?? 0) > 0) {
    rows.push(["Unreadable entries (must resolve)", String(inventory.unreadableEntries)]);
  }
  return (
    <View style={styles.card} testID="dev-migration-inventory">
      <Text style={styles.cardTitle}>Legacy Dev data inventory</Text>
      {rows.map(([label, value]) => (
        <View key={label} style={styles.statRow}>
          <Text style={styles.statLabel}>{label}</Text>
          <Text style={styles.statValue}>{value}</Text>
        </View>
      ))}
      {inventory.devContainerRunning ? (
        <Text style={styles.errorText} testID="dev-migration-container-running">
          {inventory.runningAgents?.length
            ? `Dev container is still running (active agents: ${inventory.runningAgents.join(", ")}). Stop the Dev container in Docker after they finish, then click Rescan Dev data.`
            : "Dev container is still running. Stop the Dev container in Docker so its data cannot change during migration, then click Rescan Dev data."}
        </Text>
      ) : null}
      {(inventory.unreadablePaths?.length ?? 0) > 0 ? (
        <Text style={styles.errorText}>
          {`Unreadable: ${inventory.unreadablePaths!.join(", ")}`}
        </Text>
      ) : null}
      {inventory.homeTranscriptsUnavailable ? (
        <Text style={styles.hint}>
          Only /home/paseo/.paseo is bind-mounted on this Host; default-home ~/.claude, ~/.codex,
          and ~/.pi transcripts outside .paseo are unavailable from this mount (managed-account
          transcripts inside .paseo are still included).
        </Text>
      ) : null}
    </View>
  );
}

function MigrationReceipt({
  result,
  backupDir,
  busy,
  canExcludeAll,
  onLeaveOutConflicts,
  onClearExclusions,
}: {
  result: DevMigrationResult;
  backupDir?: string;
  busy?: boolean;
  canExcludeAll?: boolean;
  onLeaveOutConflicts?: () => void;
  onClearExclusions?: () => void;
}) {
  const notices = buildMigrationReceiptNotices(result);
  const hasBlockers = (result.conflictsCount ?? 0) > 0 || (result.unreadableEntries ?? 0) > 0;
  const hasExclusions = (result.excludedCount ?? 0) > 0;
  return (
    <View style={styles.card} testID="dev-migration-receipt">
      <Text style={styles.cardTitle}>Data copied and verified on Host</Text>
      <Text style={styles.hint}>
        {`${result.conversationsMigrated} new conversations moved (${result.conversationsSkipped} existing Host copies kept), ${result.journalsMigrated} journals, ${result.uploadsMigrated} uploads, ${result.providerFilesMigrated} provider transcript files (${formatBytes(result.bytesCopied)}).`}
      </Text>
      <Text style={styles.hint}>
        Migrated conversations arrive closed and marked as migrated from the legacy Dev container.
        You can continue them on this Host under your Host account in the provider&apos;s strictest
        approval mode (and change the mode afterwards). Queued messages and running work are not
        carried over, and conversations on Dev-only accounts arrive without history (their
        transcripts stay in the backup).
      </Text>
      {notices.map((notice) => (
        <Text key={notice.id} style={notice.tone === "error" ? styles.errorText : styles.hint}>
          {notice.text}
        </Text>
      ))}
      {(hasBlockers && canExcludeAll && onLeaveOutConflicts) ||
      (hasExclusions && onClearExclusions) ? (
        <View style={styles.actions}>
          {hasBlockers && canExcludeAll && onLeaveOutConflicts ? (
            <Button
              variant="outline"
              size="sm"
              onPress={onLeaveOutConflicts}
              disabled={busy}
              testID="dev-migration-leave-out-conflicts"
            >
              {busy ? "Updating…" : "Leave out all current conflicts & continue"}
            </Button>
          ) : null}
          {hasExclusions && onClearExclusions ? (
            <Button
              variant="ghost"
              size="sm"
              onPress={onClearExclusions}
              disabled={busy}
              testID="dev-migration-clear-exclusions"
            >
              Clear exclusions &amp; re-run
            </Button>
          ) : null}
        </View>
      ) : null}
      {backupDir ? (
        <Text style={styles.monoText} selectable>
          {`Pre-migration backup: ${backupDir}`}
        </Text>
      ) : null}
    </View>
  );
}

function StepBar({ step }: { step: WizardStep }) {
  const steps: { id: WizardStep; label: string }[] = [
    { id: "inspect", label: "1. Inspect" },
    { id: "migrate", label: "2. Move to Host" },
    { id: "dispose", label: "3. Container" },
    { id: "done", label: "4. Done" },
  ];
  return (
    <View style={styles.stepBar}>
      {steps.map((item) => (
        <Text
          key={item.id}
          style={[styles.stepPill, item.id === step ? styles.stepPillActive : undefined]}
        >
          {item.label}
        </Text>
      ))}
    </View>
  );
}

function InspectStep({
  inventory,
  busy,
  onInspect,
  onNextMigrate,
  onNextDispose,
  onRetireWithoutData,
}: {
  inventory?: DevMigrationInventory;
  busy: boolean;
  onInspect: () => void;
  onNextMigrate: () => void;
  onNextDispose: () => void;
  onRetireWithoutData: () => void;
}) {
  const canSkip = canSkipDataMigration(inventory);
  const isUnavailable = inventory?.sourceKind === "unavailable";
  const canRetireWithoutData = canRetireWithoutDataMigration(inventory);
  return (
    <View style={styles.section}>
      <Text style={styles.lead}>
        Vorteo now stores all primary conversations permanently on Home and connects additional
        machines or containers as Workers.
      </Text>
      <Text style={styles.hint}>
        Step 1 scans your legacy Dev container without modifying anything. Nothing is deleted until
        you confirm in Step 3.
      </Text>
      {inventory ? <InventorySummary inventory={inventory} /> : null}
      <View style={styles.actions}>
        <Button variant="secondary" size="sm" onPress={onInspect} disabled={busy}>
          {busy ? "Scanning…" : "Rescan Dev data"}
        </Button>
        {canRetireWithoutData ? (
          <Button
            variant="outline"
            size="sm"
            onPress={onRetireWithoutData}
            disabled={busy}
            testID="dev-migration-retire-without-data"
          >
            Retire without copying data
          </Button>
        ) : null}
        {!isUnavailable && canSkip ? (
          <Button variant="default" size="sm" onPress={onNextDispose} disabled={busy}>
            Continue to container options
          </Button>
        ) : null}
        {!isUnavailable && !canSkip ? (
          <Button
            variant="default"
            size="sm"
            onPress={onNextMigrate}
            disabled={
              busy ||
              !inventory ||
              Boolean(inventory.python3Missing) ||
              Boolean(inventory.devContainerRunning)
            }
            testID="dev-migration-next-migrate"
          >
            Continue to move data
          </Button>
        ) : null}
      </View>
    </View>
  );
}

function MigrateStep({
  inventory,
  busy,
  onMigrate,
  onSkip,
}: {
  inventory?: DevMigrationInventory;
  busy: boolean;
  onMigrate: () => void;
  onSkip: () => void;
}) {
  return (
    <View style={styles.section}>
      <Text style={styles.lead}>Move conversations and data to your Host</Text>
      <Text style={styles.hint}>
        Requires the Dev container to be stopped in Docker. Vorteo creates a timestamped
        pre-migration backup, stages closed conversation history, registries, and paused schedules
        for the next Host restart, never overwrites existing Host files, and remaps container
        workspace paths. Migrated conversations arrive closed and marked, can be continued on this
        Host under your Host account in the strictest approval mode, do not carry over queued
        messages or running work, and arrive without history for Dev-only accounts (their
        transcripts stay in the backup).
      </Text>
      {inventory ? <InventorySummary inventory={inventory} /> : null}
      <View style={styles.actions}>
        <Button
          variant="default"
          size="sm"
          onPress={onMigrate}
          disabled={
            busy || Boolean(inventory?.python3Missing) || Boolean(inventory?.devContainerRunning)
          }
          testID="dev-migration-run-move"
        >
          {busy ? "Moving data to Host…" : "Move data to Host"}
        </Button>
        {canSkipDataMigration(inventory) ? (
          <Button variant="ghost" size="sm" onPress={onSkip} disabled={busy}>
            Skip (no data to move)
          </Button>
        ) : null}
      </View>
    </View>
  );
}

function hasUnresolvedMigrationIssues(result?: DevMigrationResult): boolean {
  if (!result) return false;
  return (
    (result.conflictsCount ?? 0) > 0 ||
    (result.unreadableEntries ?? 0) > 0 ||
    (result.registryImportSkippedCount ?? 0) > 0
  );
}

function getDeleteButtonLabel(busy: boolean, isRemoving: boolean): string {
  if (busy) return "Removing…";
  if (isRemoving) return "Retry removal";
  return "Delete Dev container";
}

function DisposeStep({
  migrationResult,
  backupDir,
  profile,
  busy,
  isRemoving,
  withoutDataMigration,
  canExcludeAll,
  onSelectScoped,
  onSelectFull,
  onDelete,
  onRetryRemove,
  onRerunMigrate,
  onLeaveOutConflicts,
  onClearExclusions,
  onConvert,
}: {
  migrationResult?: DevMigrationResult;
  backupDir?: string;
  profile: NodeProfileChoice;
  busy: boolean;
  isRemoving: boolean;
  withoutDataMigration: boolean;
  canExcludeAll: boolean;
  onSelectScoped: () => void;
  onSelectFull: () => void;
  onDelete: () => void;
  onRetryRemove: () => void;
  onRerunMigrate: () => void;
  onLeaveOutConflicts: () => void;
  onClearExclusions: () => void;
  onConvert: () => void;
}) {
  const hasUnresolvedIssues = hasUnresolvedMigrationIssues(migrationResult);
  const convertDisabled = busy || hasUnresolvedIssues || isRemoving || withoutDataMigration;
  const deleteButtonLabel = getDeleteButtonLabel(busy, isRemoving);
  return (
    <View style={styles.section}>
      {migrationResult ? (
        <MigrationReceipt
          result={migrationResult}
          backupDir={backupDir}
          busy={busy}
          canExcludeAll={canExcludeAll}
          onLeaveOutConflicts={onLeaveOutConflicts}
          onClearExclusions={onClearExclusions}
        />
      ) : null}
      {withoutDataMigration ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Retiring without copying Dev data</Text>
          <Text style={styles.hint}>
            Dev conversations will not appear on the Host. Docker volumes are not deleted by
            removal, and Vorteo saves the container writable layer in a local
            vorteo-dev-recovery:&lt;id&gt; Docker image so you can copy /home/paseo/.paseo out of
            that image or volume later.
          </Text>
        </View>
      ) : null}

      <Text style={styles.lead}>Choose what happens to your legacy Dev container</Text>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Option A: Delete Dev container (Recommended)</Text>
        <Text style={styles.hint}>
          Stops the container, saves a local Docker recovery image, removes the container, and
          eliminates Docker as a Host dependency.
        </Text>
        <View style={styles.actions}>
          <Button
            variant="destructive"
            size="sm"
            onPress={isRemoving ? onRetryRemove : onDelete}
            disabled={busy || hasUnresolvedIssues}
            testID="dev-migration-delete-container"
          >
            {deleteButtonLabel}
          </Button>
          {!withoutDataMigration ? (
            <Button variant="ghost" size="sm" onPress={onRerunMigrate} disabled={busy}>
              Re-run data migration
            </Button>
          ) : null}
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Option B: Keep container as a Worker</Text>
        <Text style={styles.hint}>
          Retires the legacy Dev server and replaces it with the lightweight vorteo-worker daemon.
          All primary conversations live on Home while isolated Linux work runs in the container.
        </Text>
        <View style={styles.actions}>
          <Button
            variant={profile === "scoped-user" ? "default" : "outline"}
            size="sm"
            onPress={onSelectScoped}
            disabled={convertDisabled}
          >
            Workspace only (confined folders)
          </Button>
          <Button
            variant={profile === "full-user" ? "default" : "outline"}
            size="sm"
            onPress={onSelectFull}
            disabled={convertDisabled}
          >
            Full access (shell + files)
          </Button>
        </View>
        <View style={styles.actions}>
          <Button
            variant="secondary"
            size="sm"
            onPress={onConvert}
            disabled={convertDisabled}
            testID="dev-migration-convert-node"
          >
            {busy ? "Converting…" : "Replace with Worker"}
          </Button>
        </View>
      </View>
    </View>
  );
}

function DoneStep({
  status,
  onClose,
}: {
  status: DevEnvironmentStatus | null;
  onClose: () => void;
}) {
  const migrationResult = status?.migration?.result;
  const converted = status?.state === "converted";
  return (
    <View style={styles.section} testID="dev-migration-done">
      <Text style={styles.lead}>
        {converted ? "Legacy Dev container converted to Worker" : "Legacy Dev container retired"}
      </Text>
      <Text style={styles.hint}>
        All primary conversations now live on Home, and Host updates run without waiting on Docker.
      </Text>
      {migrationResult ? (
        <MigrationReceipt result={migrationResult} backupDir={status?.migration?.backupDir} />
      ) : null}
      {converted && status.migration?.nodeBootstrapCommand ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>
            {status.migration.nodeInstalledInContainer
              ? "Worker daemon initialized inside the container"
              : "Finish installing the Worker daemon inside the container"}
          </Text>
          <Text style={styles.hint}>
            {status.migration.nodeInstalledInContainer
              ? "Connect the container in Workers → Add worker to attach it to new threads."
              : "Run this command inside your Linux container, then connect it from Workers → Add worker:"}
          </Text>
          <Text style={styles.monoText} selectable>
            {status.migration.nodeBootstrapCommand}
          </Text>
        </View>
      ) : null}
      {status?.recoveryImageId ? (
        <Text style={styles.monoText} selectable>
          {`Docker recovery image: ${status.recoveryImageId}`}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button variant="default" size="sm" onPress={onClose} testID="dev-migration-close">
          Done
        </Button>
      </View>
    </View>
  );
}

function WizardStepBody({
  step,
  status,
  profile,
  busy,
  withoutDataMigration,
  onInspect,
  onNextMigrate,
  onNextDispose,
  onRetireWithoutData,
  onMigrate,
  onSelectScoped,
  onSelectFull,
  onDelete,
  onRetryRemove,
  onLeaveOutConflicts,
  onClearExclusions,
  onConvert,
  onClose,
}: {
  step: WizardStep;
  status: DevEnvironmentStatus | null;
  profile: NodeProfileChoice;
  busy: boolean;
  withoutDataMigration: boolean;
  onInspect: () => void;
  onNextMigrate: () => void;
  onNextDispose: () => void;
  onRetireWithoutData: () => void;
  onMigrate: () => void;
  onSelectScoped: () => void;
  onSelectFull: () => void;
  onDelete: () => void;
  onRetryRemove: () => void;
  onLeaveOutConflicts: () => void;
  onClearExclusions: () => void;
  onConvert: () => void;
  onClose: () => void;
}) {
  if (step === "inspect") {
    return (
      <InspectStep
        inventory={status?.migration?.inventory}
        busy={busy}
        onInspect={onInspect}
        onNextMigrate={onNextMigrate}
        onNextDispose={onNextDispose}
        onRetireWithoutData={onRetireWithoutData}
      />
    );
  }
  if (step === "migrate") {
    return (
      <MigrateStep
        inventory={status?.migration?.inventory}
        busy={busy}
        onMigrate={onMigrate}
        onSkip={onNextDispose}
      />
    );
  }
  if (step === "dispose") {
    return (
      <DisposeStep
        migrationResult={status?.migration?.result}
        backupDir={status?.migration?.backupDir}
        profile={profile}
        busy={busy}
        isRemoving={status?.state === "removing"}
        withoutDataMigration={withoutDataMigration}
        canExcludeAll={status?.capabilities?.excludeAllConflicts === true}
        onSelectScoped={onSelectScoped}
        onSelectFull={onSelectFull}
        onDelete={onDelete}
        onRetryRemove={onRetryRemove}
        onRerunMigrate={onNextMigrate}
        onLeaveOutConflicts={onLeaveOutConflicts}
        onClearExclusions={onClearExclusions}
        onConvert={onConvert}
      />
    );
  }
  return <DoneStep status={status} onClose={onClose} />;
}

export function DevMigrationWizard({
  visible,
  onClose,
  onCompleted,
}: {
  visible: boolean;
  onClose: () => void;
  onCompleted?: (status: DevEnvironmentStatus) => void;
}) {
  const client = useInstallationOwnerClient();
  const [status, setStatus] = useState<DevEnvironmentStatus | null>(null);
  const [step, setStep] = useState<WizardStep>("inspect");
  const [profile, setProfile] = useState<NodeProfileChoice>("scoped-user");
  const [withoutDataMigration, setWithoutDataMigration] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runAction = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (cause) {
      setError(toErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }, []);

  const loadAndInspect = useCallback(async () => {
    if (!client) return;
    await runAction(async () => {
      const current = await client.devEnvironment();
      setStatus(current);
      if (!current) return;
      if (
        current.state === "removing" &&
        canRetireWithoutDataMigration(current.migration?.inventory)
      ) {
        setWithoutDataMigration(true);
      }
      const nextStep = initialStepFor(current);
      if (shouldAutoInspectOnOpen(current, nextStep)) {
        const inspected = await client.changeDevEnvironment({
          action: "inspect-migration",
          revision: current.revision,
        });
        setStatus(inspected);
      }
      setStep(nextStep);
    });
  }, [client, runAction]);

  useEffect(() => {
    if (visible) void loadAndInspect();
  }, [visible, loadAndInspect]);

  const handleInspect = useCallback(() => {
    if (!client || !status || busy) return;
    void runAction(async () => {
      setStatus(
        await client.changeDevEnvironment({
          action: "inspect-migration",
          revision: status.revision,
        }),
      );
    });
  }, [client, status, busy, runAction]);

  const handleMigrateData = useCallback(() => {
    if (!client || !status || busy) return;
    void runAction(async () => {
      const next = await client.changeDevEnvironment({
        action: "migrate-data",
        revision: status.revision,
      });
      setStatus(next);
      setStep("dispose");
    });
  }, [client, status, busy, runAction]);

  const handleLeaveOutConflicts = useCallback(() => {
    if (!client || !status || busy) return;
    void runAction(async () => {
      const next = await client.changeDevEnvironment({
        action: "migrate-data",
        revision: status.revision,
        excludeAllConflicts: true,
      });
      setStatus(next);
      setStep("dispose");
    });
  }, [client, status, busy, runAction]);

  const handleClearExclusions = useCallback(() => {
    if (!client || !status || busy) return;
    void runAction(async () => {
      const next = await client.changeDevEnvironment({
        action: "migrate-data",
        revision: status.revision,
        resetExclusions: true,
      });
      setStatus(next);
      setStep("dispose");
    });
  }, [client, status, busy, runAction]);

  const applyRemovalStatus = useCallback(
    (next: DevEnvironmentStatus) => {
      setStatus(next);
      if (next.state === "removed") {
        setStep("done");
        onCompleted?.(next);
      } else if (next.detail) {
        setError(next.detail);
      }
    },
    [onCompleted],
  );

  const handleDeleteContainer = useCallback(() => {
    if (!client || !status || busy) return;
    void runAction(async () => {
      const confirmed = await confirmDialog({
        title: withoutDataMigration
          ? "Delete Dev container without copying data?"
          : "Delete legacy Dev container?",
        message: withoutDataMigration
          ? "Dev conversations will NOT appear on the Host. Vorteo stops the container, saves its writable layer in a local vorteo-dev-recovery Docker image, leaves any Docker volumes intact for manual recovery, and removes the container."
          : "Vorteo stops the container, saves its writable layer in a local Docker recovery image, removes the container, and runs Host-only from this point forward.",
        confirmLabel: "Delete Dev container",
        destructive: true,
      });
      if (!confirmed) return;
      applyRemovalStatus(
        await client.changeDevEnvironment({
          action: "remove",
          revision: status.revision,
          confirmRemoval: true,
          ...(withoutDataMigration ? { confirmWithoutDataMigration: true } : {}),
        }),
      );
    });
  }, [applyRemovalStatus, client, status, busy, withoutDataMigration, runAction]);

  const handleRetryRemoval = useCallback(() => {
    if (!client || !status || busy) return;
    void runAction(async () => {
      applyRemovalStatus(
        await client.changeDevEnvironment({
          action: "retry",
          revision: status.revision,
          ...(withoutDataMigration ? { confirmWithoutDataMigration: true } : {}),
        }),
      );
    });
  }, [applyRemovalStatus, client, status, busy, withoutDataMigration, runAction]);

  const handleConvertToNode = useCallback(() => {
    if (!client || !status || busy) return;
    void runAction(async () => {
      const confirmed = await confirmDialog({
        title: "Keep container as a Worker?",
        message:
          "Vorteo retires the legacy Dev server inside this container, keeps all primary conversations on Home, and prepares the container to run the lightweight Worker daemon.",
        confirmLabel: "Convert to Worker",
      });
      if (!confirmed) return;
      const next = await client.changeDevEnvironment({
        action: "convert-to-node",
        revision: status.revision,
        confirmConvert: true,
        nodeProfile: profile,
      });
      setStatus(next);
      setStep("done");
      onCompleted?.(next);
    });
  }, [client, status, busy, profile, onCompleted, runAction]);

  const selectScoped = useCallback(() => setProfile("scoped-user"), []);
  const selectFull = useCallback(() => setProfile("full-user"), []);
  const goToMigrate = useCallback(() => {
    setWithoutDataMigration(false);
    setStep("migrate");
  }, []);
  const goToDispose = useCallback(() => {
    setWithoutDataMigration(false);
    setStep("dispose");
  }, []);
  const goToRetireWithoutData = useCallback(() => {
    setWithoutDataMigration(true);
    setStep("dispose");
  }, []);

  const alertMessage = activeWizardAlert(error, status);

  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={onClose}
      header={HEADER}
      snapPoints={SNAP_POINTS}
      testID="dev-migration-wizard"
    >
      <ScrollView contentContainerStyle={styles.content}>
        <StepBar step={step} />
        {!client ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Unlock installation settings first</Text>
            <Text style={styles.hint}>
              Owner sign-in in Installation controls is required to inspect and migrate your legacy
              Dev container.
            </Text>
          </View>
        ) : null}
        {alertMessage ? (
          <Text style={styles.errorText} accessibilityRole="alert">
            {alertMessage}
          </Text>
        ) : null}
        {client ? (
          <WizardStepBody
            step={step}
            status={status}
            profile={profile}
            busy={busy}
            withoutDataMigration={withoutDataMigration}
            onInspect={handleInspect}
            onNextMigrate={goToMigrate}
            onNextDispose={goToDispose}
            onRetireWithoutData={goToRetireWithoutData}
            onMigrate={handleMigrateData}
            onSelectScoped={selectScoped}
            onSelectFull={selectFull}
            onDelete={handleDeleteContainer}
            onRetryRemove={handleRetryRemoval}
            onLeaveOutConflicts={handleLeaveOutConflicts}
            onClearExclusions={handleClearExclusions}
            onConvert={handleConvertToNode}
            onClose={onClose}
          />
        ) : null}
      </ScrollView>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    padding: theme.spacing[4],
    gap: theme.spacing[4],
  },
  stepBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  stepPill: {
    fontSize: theme.fontSize.code,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 4,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  stepPillActive: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
    backgroundColor: theme.colors.surface3,
  },
  section: {
    gap: theme.spacing[3],
  },
  lead: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  hint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  card: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    gap: theme.spacing[2],
  },
  cardTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  statRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  statLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  statValue: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    marginTop: theme.spacing[1],
  },
  monoText: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.sm,
  },
  errorText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.destructive,
  },
}));
