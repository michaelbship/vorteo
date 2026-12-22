import { useCallback, useMemo, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Info,
  Square,
  SquareMinus,
} from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";
import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import type { SharedProviderPreferences } from "@getpaseo/protocol/messages";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { ExternalLink } from "@/components/ui/external-link";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ScrollView } from "@/components/ui/scroll-view";
import { SelectField } from "@/components/ui/select-field";
import { readExecutionInstallation } from "@/execution-installation/policy";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { hoverStyle } from "@/styles/hover";
import { settingsStyles, TOUCH_ROW_MIN_HEIGHT } from "@/styles/settings";
import { toErrorMessage } from "@/utils/error-messages";
import {
  useSharedProviderProfiles,
  sharedProviderGroup,
} from "./settings/use-shared-provider-profiles";
import {
  defaultSelectedProfileIds,
  isSuccessor,
  modelReleaseNotesUrl,
  releaseModels,
  recommendedReasoning,
  upgradeGroup,
} from "./model-upgrades";
import {
  scanWorkspaces,
  applyWorkspaceChanges,
  type WorkspaceChange,
} from "./workspace-model-upgrades";

interface Props {
  serverId: string;
  provider: string;
  initialModel?: string;
  onApplied?: (appliedModelId: string) => void;
  remainingNoticeCount?: number;
  onClose: () => void;
}

interface ReviewScope {
  serverId: string;
  label: string;
  plans: WorkspaceChange[];
  message: string;
}

interface UpgradeResult {
  modelLabel: string;
  targetSummary: string;
  updatedProfileNames: string[];
  workspaceResults: { id: number; line: string; warning: boolean }[];
  hasWarnings: boolean;
}

const SuccessIcon = withUnistyles(CheckCircle2, (theme) => ({
  color: theme.colors.statusSuccess,
}));
const WarningIcon = withUnistyles(AlertTriangle, (theme) => ({
  color: theme.colors.statusWarning,
}));

const loadingHeader = { title: "Model upgrades" };
function selectionLabel(count: number, label: string) {
  return count + " " + label + (count === 1 ? "" : "s");
}
function profileStatus(
  current: string | undefined,
  id: string,
  level: string | undefined,
  reasoning: string,
) {
  if (current === id && level && reasoning && level !== reasoning)
    return "Reasoning change · " + level + " → " + reasoning;
  if (current === id) return "Already on this model";
  return isSuccessor(current, id) ? "Same family upgrade" : "Different model";
}
function isWorkspaceWarning(line: string): boolean {
  return (
    line.includes("Skipped") ||
    line.includes("disconnected") ||
    line.includes("unavailable") ||
    line.includes("Check ") ||
    line.includes("failed")
  );
}
type Selection = React.Dispatch<React.SetStateAction<Set<string>>>;

function DetailsButton({ title, info }: { title: string; info: string }) {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  const header = useMemo(() => ({ title }), [title]);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        leftIcon={Info}
        accessibilityLabel={"Details for " + title}
        onPress={show}
      />
      {open ? (
        <AdaptiveModalSheet visible header={header} onClose={close}>
          <Text style={settingsStyles.rowTitle}>{info}</Text>
          <Button onPress={close}>Done</Button>
        </AdaptiveModalSheet>
      ) : null}
    </>
  );
}

function CheckRow({
  label,
  summary,
  info,
  checked,
  busy,
  onPress,
}: {
  label: string;
  summary: string;
  info?: string;
  checked: boolean | "mixed";
  busy: boolean;
  onPress: () => void;
}) {
  const iconWhenSelected = checked === "mixed" ? SquareMinus : CheckSquare;
  const Icon = checked ? iconWhenSelected : Square;
  const state = useMemo(() => ({ checked, disabled: busy }), [checked, busy]);
  // React Native Web handles Enter for checkboxes but reserves Space for buttons.
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key !== " " || busy) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) onPress();
    },
    [busy, onPress],
  );
  return (
    <View style={styles.row}>
      <PressHighlight
        accessibilityRole="checkbox"
        accessibilityLabel={label + ", " + summary}
        accessibilityState={state}
        aria-checked={checked}
        {...(Platform.OS === "web" ? { onKeyDown } : {})}
        disabled={busy}
        onPress={onPress}
        style={styles.choice}
      >
        <Icon size={18} color={checked ? styles.checked.color : styles.summary.color} />
        <Text style={styles.name} numberOfLines={1}>
          {label}
        </Text>
        <Text style={styles.summary} numberOfLines={1}>
          {summary}
        </Text>
      </PressHighlight>
      {info ? <DetailsButton title={label} info={info} /> : null}
    </View>
  );
}

function Choice({
  id,
  onChange,
  ...props
}: Omit<React.ComponentProps<typeof CheckRow>, "onPress"> & { id: string; onChange: Selection }) {
  const change = useCallback(() => onChange((previous) => toggle(previous, id)), [id, onChange]);
  return <CheckRow {...props} onPress={change} />;
}

function Checklist({
  label,
  ids,
  selected,
  onChange,
  busy,
  children,
}: {
  label?: string;
  ids: string[];
  selected: Set<string>;
  onChange: Selection;
  busy: boolean;
  children: React.ReactNode;
}) {
  const all = selected.size === ids.length;
  const selectAll = useCallback(() => onChange(new Set(all ? [] : ids)), [all, ids, onChange]);
  return (
    <View style={settingsStyles.card}>
      {label ? (
        <CheckRow
          label={label}
          summary={selected.size + " / " + ids.length}
          checked={all || (selected.size ? "mixed" : false)}
          busy={busy}
          onPress={selectAll}
        />
      ) : null}
      <ScrollView
        nestedScrollEnabled
        style={[styles.list, label ? settingsStyles.rowBorder : null]}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </View>
  );
}

function completionNoticeLine(fromNotice: boolean, remainingNoticeCount?: number): string | null {
  if (!fromNotice) return null;
  if (remainingNoticeCount) {
    return `${selectionLabel(remainingNoticeCount, "other new model")} still available to review.`;
  }
  return "Release notice cleared — you're all set.";
}

function UpgradeCompletion({
  results,
  fromNotice,
  remainingNoticeCount,
}: {
  results: UpgradeResult;
  fromNotice: boolean;
  remainingNoticeCount?: number;
}) {
  const headline = results.hasWarnings
    ? `Upgraded to ${results.modelLabel} with warnings`
    : `Upgraded to ${results.modelLabel}`;
  const noticeLine = completionNoticeLine(fromNotice, remainingNoticeCount);

  return (
    <View style={styles.completion} testID="model-upgrade-completion">
      <View style={styles.completionHeader}>
        {results.hasWarnings ? <WarningIcon size={22} /> : <SuccessIcon size={22} />}
        <View style={styles.completionHeadingText}>
          <Text style={styles.completionTitle}>{headline}</Text>
          <Text style={settingsStyles.rowHint}>{results.targetSummary}</Text>
        </View>
      </View>
      {results.updatedProfileNames.length ? (
        <View style={styles.completionCard}>
          <Text style={settingsStyles.rowTitle}>
            {selectionLabel(results.updatedProfileNames.length, "profile")} updated
          </Text>
          <Text style={settingsStyles.rowHint}>
            {results.updatedProfileNames.join(", ")} · applies to new conversations
          </Text>
        </View>
      ) : null}
      {results.workspaceResults.length ? (
        <View style={styles.completionCard}>
          <Text style={settingsStyles.rowTitle}>Existing workspaces</Text>
          {results.workspaceResults.map(({ id: resultId, line, warning }) => (
            <Text key={resultId} style={warning ? styles.warningLine : settingsStyles.rowHint}>
              {line}
            </Text>
          ))}
        </View>
      ) : null}
      {noticeLine ? <Text style={settingsStyles.rowHint}>{noticeLine}</Text> : null}
    </View>
  );
}

function ProfileUpgradeSection({
  group,
  targetModelId,
  reasoning,
  selected,
  onChange,
  busy,
}: {
  group: ReturnType<typeof sharedProviderGroup>;
  targetModelId: string;
  reasoning: string;
  selected: Set<string>;
  onChange: Selection;
  busy: boolean;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.heading}>
        <Text style={settingsStyles.rowTitle}>Saved profiles</Text>
        <DetailsButton
          title="Saved profiles"
          info="Profile changes apply to future conversations. Permissions, instructions and worker settings stay as saved."
        />
      </View>
      {group.workflows.length ? (
        <Checklist
          label={group.workflows.length > 1 ? "Select all profiles" : undefined}
          ids={group.workflows.map((profile) => profile.id)}
          selected={selected}
          onChange={onChange}
          busy={busy}
        >
          {group.workflows.map((profile) => {
            const current = profile.model ?? group.defaults.model;
            const level = profile.thinkingOptionId ?? group.defaults.thinkingOptionId;
            const status = profileStatus(current, targetModelId, level, reasoning);
            const baseSummary = [current || "Provider default", level || "Model default"].join(
              " · ",
            );
            const summary =
              status === "Already on this model" ? "Already on this model" : baseSummary;
            return (
              <Choice
                key={profile.id}
                id={profile.id}
                label={profile.name}
                summary={summary}
                info={[profile.name, baseSummary, status].join("\n")}
                checked={selected.has(profile.id)}
                busy={busy}
                onChange={onChange}
              />
            );
          })}
        </Checklist>
      ) : (
        <Text style={settingsStyles.rowHint}>No saved profiles for this provider.</Text>
      )}
    </View>
  );
}

function WorkspaceUpgradeSection({
  scopes,
  workspaceIds,
  workspaces,
  showEnvironment,
  canScan,
  busy,
  onScan,
  onChange,
}: {
  scopes: ReviewScope[];
  workspaceIds: string[];
  workspaces: Set<string>;
  showEnvironment: boolean;
  canScan: boolean;
  busy: boolean;
  onScan: () => void;
  onChange: Selection;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.heading}>
        <Text style={settingsStyles.rowTitle}>Existing workspaces</Text>
        <DetailsButton
          title="Existing workspaces"
          info="Review idle and closed conversations using older versions in this family. The scan skips modified profiles, workers, active turns and unavailable accounts."
        />
      </View>
      <Button variant="outline" disabled={busy || !canScan} onPress={onScan}>
        Scan workspaces
      </Button>
      {scopes.map((scope) => (
        <Text key={scope.serverId} style={settingsStyles.rowHint}>
          {scope.label + " · " + scope.message}
        </Text>
      ))}
      {workspaceIds.length ? (
        <Checklist
          label="Select all workspaces"
          ids={workspaceIds}
          selected={workspaces}
          onChange={onChange}
          busy={busy}
        >
          {scopes.map((scope) =>
            scope.plans.map((plan) => {
              const key = scope.serverId + "/" + plan.id;
              const details = plan.threads.map((thread) =>
                [thread.title || thread.profile?.name, thread.model, thread.thinkingOptionId]
                  .filter(Boolean)
                  .join(" · "),
              );
              return (
                <Choice
                  key={key}
                  id={key}
                  label={showEnvironment ? scope.label + " · " + plan.name : plan.name}
                  summary={selectionLabel(plan.threads.length, "thread")}
                  info={[scope.label + " · " + plan.name, ...details].join("\n")}
                  checked={workspaces.has(key)}
                  busy={busy}
                  onChange={onChange}
                />
              );
            }),
          )}
        </Checklist>
      ) : null}
    </View>
  );
}

export function ModelUpgradeReview(props: Props) {
  const { serverId, provider, onClose } = props;
  const { config } = useDaemonConfig(serverId);
  const { entries } = useProvidersSnapshot(serverId, { cwd: null });
  const { shared, providerType, error } = useSharedProviderProfiles(serverId, provider);
  const accounts = (entries ?? []).filter(
    (entry) => resolveProviderType(entry.provider, config?.providers ?? {}) === providerType,
  );
  const models = releaseModels(accounts);
  if (!shared || !models.length || !config)
    return (
      <AdaptiveModalSheet visible onClose={onClose} header={loadingHeader}>
        <Text style={settingsStyles.rowHint}>
          {error
            ? toErrorMessage(error)
            : "Waiting for saved profiles and a connected account with available models."}
        </Text>
      </AdaptiveModalSheet>
    );
  return (
    <ReviewForm
      {...props}
      provider={providerType}
      shared={shared}
      models={models}
      accounts={accounts.map((entry) => ({
        name: entry.label ?? entry.provider,
        models: releaseModels([entry]),
      }))}
    />
  );
}

function toggle(previous: Set<string>, id: string) {
  const next = new Set(previous);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function ReviewForm({
  serverId,
  provider,
  shared,
  models,
  accounts,
  initialModel,
  onApplied,
  remainingNoticeCount,
  onClose,
}: Props & {
  shared: SharedProviderPreferences;
  models: AgentModelDefinition[];
  accounts: { name: string; models: AgentModelDefinition[] }[];
}) {
  const { saveGroup } = useSharedProviderProfiles(serverId, provider);
  const [snapshot] = useState(shared);
  const group = sharedProviderGroup(snapshot, provider);
  const preferred = models.find(
    (model) =>
      group.workflows.some((profile) =>
        isSuccessor(profile.model ?? group.defaults.model, model.id),
      ) && !models.some((other) => isSuccessor(model.id, other.id)),
  );
  const [id, setId] = useState(() => initialModel ?? preferred?.id ?? models[0].id);
  const model = models.find((item) => item.id === id);
  const [reasoning, setReasoning] = useState(() => (model ? recommendedReasoning(model) : ""));
  const [standardSpeed, setSpeed] = useState(false);
  const [profiles, setProfiles] = useState(() => defaultSelectedProfileIds(group, id));
  const [scopes, setScopes] = useState<ReviewScope[]>([]);
  const [workspaces, setWorkspaces] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [results, setResults] = useState<UpgradeResult | null>(null);
  const [error, setError] = useState("");
  const target = useMemo(
    () => ({ provider, model: id, reasoning, standardSpeed }),
    [provider, id, reasoning, standardSpeed],
  );
  const header = useMemo(() => ({ title: "Review model upgrades" }), []);
  const recommended = model ? recommendedReasoning(model) : "";
  const levels = (model?.thinkingOptions ?? []).map((level) => ({
    id: level.id,
    value: level.id,
    label: level.label + (level.id === recommended ? " (model default)" : ""),
  }));
  const reasoningLabel =
    model?.thinkingOptions?.find((level) => level.id === reasoning)?.label ?? (reasoning || null);
  const releaseNotes = modelReleaseNotesUrl(provider, model);
  const compatible = accounts.filter((account) =>
    account.models.some(
      (m) =>
        m.id === id && (!reasoning || m.thinkingOptions?.some((option) => option.id === reasoning)),
    ),
  );
  const options = models.map((item) => ({
    id: item.id,
    value: item.id,
    label: item.label,
    description: item.description,
  }));
  const resetScope = useCallback(() => {
    setScopes([]);
    setWorkspaces(new Set());
    setError("");
  }, []);
  const scan = useCallback(async () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    resetScope();
    try {
      const installation = readExecutionInstallation();
      const environments = installation?.environments.some((e) => e.serverId === serverId)
        ? installation.environments
        : [{ serverId, kind: undefined }];
      const reviewed = await Promise.all(
        environments.map(async (environment) => {
          const label = environment.kind
            ? { host: "Host", container: "Legacy container" }[environment.kind]
            : "Current environment";
          const client = getHostRuntimeStore().getClient(environment.serverId);
          const scopeId = environment.serverId;
          try {
            if (!client) throw new Error("Offline");
            const { plans, skipped } = await scanWorkspaces(
              client,
              environment.kind,
              group,
              target,
            );
            return {
              serverId: scopeId,
              label,
              plans,
              message: plans.length + " eligible workspaces · " + skipped + " threads skipped",
            };
          } catch (reason) {
            return { serverId: scopeId, label, plans: [], message: toErrorMessage(reason) };
          }
        }),
      );
      setScopes(reviewed);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }, [resetScope, serverId, group, target]);
  const showEnvironment = scopes.filter((scope) => scope.plans.length > 0).length > 1;
  const workspaceIds = useMemo(
    () => scopes.flatMap((scope) => scope.plans.map((plan) => scope.serverId + "/" + plan.id)),
    [scopes],
  );
  const targetSummary = [model?.label, reasoningLabel, standardSpeed ? "Standard speed" : ""]
    .filter(Boolean)
    .join(" · ");
  const apply = useCallback(async () => {
    if (locked.current || !model || !compatible.length) return;
    locked.current = true;
    setBusy(true);
    const updatedProfileNames: string[] = [];
    const workspaceLines: string[] = [];
    try {
      if (profiles.size) {
        await saveGroup(snapshot, upgradeGroup(group, profiles, id, reasoning, standardSpeed));
        for (const profile of group.workflows) {
          if (profiles.has(profile.id)) updatedProfileNames.push(profile.name);
        }
      }
      for (const scope of scopes) {
        const selected = scope.plans.filter((plan) =>
          workspaces.has(scope.serverId + "/" + plan.id),
        );
        if (!selected.length) continue;
        const client = getHostRuntimeStore().getClient(scope.serverId);
        if (!client)
          workspaceLines.push(
            scope.label +
              " disconnected. Skipped " +
              selectionLabel(selected.length, "workspace") +
              ".",
          );
        else workspaceLines.push(...(await applyWorkspaceChanges(client, selected, target)));
      }
      const workspaceResults = workspaceLines.map((line, index) => ({
        id: index,
        line,
        warning: isWorkspaceWarning(line),
      }));
      const hasWarnings = workspaceResults.some((item) => item.warning);
      setResults({
        modelLabel: model.label,
        targetSummary,
        updatedProfileNames,
        workspaceResults,
        hasWarnings,
      });
      onApplied?.(id);
    } catch (reason) {
      setError(toErrorMessage(reason));
    } finally {
      setBusy(false);
      locked.current = false;
    }
  }, [
    model,
    compatible.length,
    profiles,
    saveGroup,
    snapshot,
    group,
    id,
    reasoning,
    standardSpeed,
    scopes,
    workspaces,
    target,
    targetSummary,
    onApplied,
  ]);
  const close = useCallback(() => {
    if (!locked.current) onClose();
  }, [onClose]);
  const changeModel = useCallback(
    (value: string) => {
      const next = models.find((item) => item.id === value);
      if (!next) return;
      setId(value);
      setReasoning(recommendedReasoning(next));
      setProfiles(defaultSelectedProfileIds(group, value));
      setSpeed(false);
      resetScope();
    },
    [models, group, resetScope],
  );
  const changeReasoning = useCallback(
    (value: string) => {
      setReasoning(value);
      resetScope();
    },
    [resetScope],
  );
  const toggleSpeed = useCallback((value: string) => setSpeed(value === "standard"), []);
  const speedOptions = useMemo(
    () => [
      { id: "keep", value: "keep", label: "Keep current speed" },
      { id: "standard", value: "standard", label: "Standard (recommended)" },
    ],
    [],
  );
  const selectedModel = useMemo(() => (model ? { label: model.label } : null), [model]);
  const disabled = useMemo(
    () =>
      busy ||
      (!profiles.size && !workspaces.size) ||
      !compatible.length ||
      snapshot.revision !== shared.revision,
    [busy, profiles.size, workspaces.size, compatible.length, snapshot.revision, shared.revision],
  );
  const footer = useMemo(
    () =>
      results ? (
        <Button onPress={close}>Done</Button>
      ) : (
        <View style={styles.actions}>
          <Text style={settingsStyles.rowHint}>{targetSummary}</Text>
          <Button disabled={disabled} onPress={apply}>
            {busy
              ? "Working…"
              : "Apply to " +
                selectionLabel(profiles.size, "profile") +
                " and " +
                selectionLabel(workspaces.size, "workspace")}
          </Button>
        </View>
      ),
    [results, close, disabled, apply, busy, profiles.size, workspaces.size, targetSummary],
  );
  return (
    <AdaptiveModalSheet
      visible
      header={header}
      footer={footer}
      onClose={close}
      testID="model-upgrade-review"
    >
      <View style={styles.body}>
        {results ? (
          <UpgradeCompletion
            results={results}
            fromNotice={Boolean(onApplied)}
            remainingNoticeCount={remainingNoticeCount}
          />
        ) : (
          <>
            <SelectField
              label="Target model"
              value={id}
              options={options}
              selectedDisplay={selectedModel}
              placeholder="Select a model"
              emptyText="No available models"
              disabled={busy}
              onChange={changeModel}
            />
            {levels.length ? (
              <SelectField
                label="Reasoning"
                value={reasoning}
                options={levels}
                selectedDisplay={levels.find((level) => level.id === reasoning) ?? null}
                placeholder="Model default"
                emptyText="No available levels"
                disabled={busy}
                onChange={changeReasoning}
              />
            ) : null}
            <View style={styles.metaRow}>
              <Text style={styles.metaText}>
                {"Available on " +
                  (compatible.map((account) => account.name).join(", ") || "no connected account")}
              </Text>
              {releaseNotes ? (
                <ExternalLink
                  href={releaseNotes.url}
                  label={releaseNotes.label}
                  testID="model-release-notes-link"
                />
              ) : null}
            </View>
            {provider === "codex" ? (
              <SelectField
                label="Speed"
                value={standardSpeed ? "standard" : "keep"}
                options={speedOptions}
                selectedDisplay={speedOptions[Number(standardSpeed)]}
                placeholder="Choose speed"
                emptyText="No speeds"
                disabled={busy}
                onChange={toggleSpeed}
              />
            ) : null}
            <ProfileUpgradeSection
              group={group}
              targetModelId={id}
              reasoning={reasoning}
              selected={profiles}
              onChange={setProfiles}
              busy={busy}
            />
            <WorkspaceUpgradeSection
              scopes={scopes}
              workspaceIds={workspaceIds}
              workspaces={workspaces}
              showEnvironment={showEnvironment}
              canScan={compatible.length > 0}
              busy={busy}
              onScan={scan}
              onChange={setWorkspaces}
            />
            {snapshot.revision !== shared.revision ? (
              <Text style={settingsStyles.rowHint}>
                Profiles changed. Reopen this review to see the latest settings.
              </Text>
            ) : null}
            {error ? <Text style={settingsStyles.rowHint}>{error}</Text> : null}
          </>
        )}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[2] },
  heading: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  metaText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  list: { flexGrow: 0, maxHeight: 264 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: theme.spacing[1],
    ...hoverStyle({ backgroundColor: theme.colors.surface2 }),
  },
  choice: {
    flex: 1,
    minWidth: 0,
    minHeight: TOUCH_ROW_MIN_HEIGHT,
    flexDirection: "row",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    alignItems: "center",
  },
  name: { flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: theme.fontSize.base },
  summary: { maxWidth: "47%", color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  checked: { color: theme.colors.accentBright },
  body: { gap: theme.spacing[3] },
  actions: { gap: theme.spacing[1], maxWidth: "100%" },
  completion: { gap: theme.spacing[3] },
  completionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  completionHeadingText: { flex: 1, minWidth: 0, gap: theme.spacing[0.5] },
  completionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  completionCard: {
    gap: theme.spacing[1],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  warningLine: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
  },
}));
