import equal from "fast-deep-equal";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isWeb } from "@/constants/platform";
import { Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  profileModels,
  withProfileModels,
  type AgentProfile,
  type ProfileLibrary,
  type ProfileModelEntry,
  type ProfileNodeAccess,
} from "@getpaseo/protocol/agent-profile";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useOptionalToast } from "@/contexts/toast-api-context";
import { ActionFooter } from "@/components/ui/action-footer";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { ScrollView } from "@/components/ui/scroll-view";
import { useOwnerAccess } from "@/execution-installation/owner-access";
import {
  ProfileLibraryChanged,
  type useProfileLibrary,
} from "@/execution-installation/profile-library";
import {
  PROFILE_LIST,
  PROFILE_SPLIT,
  useCombinedSettings,
} from "@/screens/settings/combined-layout";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";
import { generateAgentProfileId } from "../internal/profile-id";
import { ProfileNodeAccessField } from "../settings/profile-node-access-field";
import {
  deleteProfile,
  findProfile,
  makeDefault,
  moveRow,
  removeModelBlocker,
  replaceProfile,
  type ProfileWideFields,
} from "./library-edits";
import {
  openProfileDetails,
  ProfileAvailabilitySection,
  ProfileDetailsSections,
  withDetailEdits,
} from "./profiles-flow-details";
import { FlowList, type FlowRow } from "./profiles-flow-list";
import {
  deletionDetails,
  effortDisplay,
  findCatalogModel,
  findProviderCatalog,
  linkedProfiles,
  modelDisplay,
  providerDisplay,
} from "./profiles-flow-model";
import { ModelTask } from "./profiles-flow-pickers";
import {
  buildUnifiedProviderCatalogs,
  createUnifiedProfile,
  resolveCatalogEntryForProvider,
  validateUnifiedNewProfile,
} from "./unified-model-picker-model";
import { ProfilePermissionsRow } from "./profile-permissions-row";
import {
  linesForSave,
  permissionLineDisplay,
  permissionRowState,
  type PermissionCatalogFor,
} from "./profile-permissions";
import type { ProfilePermissionLevel } from "@getpaseo/protocol/profile-permission-level";

interface Props extends Pick<ReturnType<typeof useProfileLibrary>, "save" | "unlink"> {
  serverId: string;
  library: ProfileLibrary;
  revision: number;
  preserveWorkerSettings: boolean;
}

/**
 * Why Save is off. A model that cannot run at the chosen level blocks the save: a Host or app
 * that ignores the level would launch its wider saved mode.
 */
function profileProblem(
  name: string,
  modelThatCannotRun: string | undefined,
  models: ProfileModelEntry[],
  existing: boolean,
): string | undefined {
  if (!name.trim()) return "Enter an agent profile name.";
  if (modelThatCannotRun)
    return `${modelThatCannotRun} cannot run at this permission level. Remove it or choose another level.`;
  return existing ? undefined : validateUnifiedNewProfile({ name, models }).reason;
}

interface Draft {
  base?: AgentProfile;
  fields: Partial<ProfileWideFields>;
  models: ProfileModelEntry[];
  workflow: string;
}
type Step = number | null;

function edit(profile?: AgentProfile): Draft {
  return {
    base: profile,
    fields: {},
    models: profile ? profileModels(profile) : [],
    workflow: profile?.id ?? generateAgentProfileId(),
  };
}

function same(left?: AgentProfile, right?: AgentProfile) {
  // The default belongs to the list. Moving the default doesn't change anyone's draft.
  return equal({ ...left, isDefault: undefined }, { ...right, isDefault: undefined });
}

function hasEdits(draft: Draft) {
  return (
    !draft.base ||
    !equal(draft.models, profileModels(draft.base)) ||
    !equal(profileForDraft(draft), draft.base)
  );
}

function legacyEffects(library: ProfileLibrary, target: AgentProfile, next?: ProfileLibrary) {
  if (!next || library.defaultProfileId !== target.id) return "";
  const fallback = next.profiles.find((item) => item.id === next.defaultProfileId);
  return fallback
    ? `${fallback.name} becomes the default agent profile.`
    : "No default agent profile will remain.";
}

function deletionPrompt(name: string, effects: string, unsaved: boolean, linked: boolean) {
  return confirmDialog({
    title: `Delete ${name}?`,
    message: [
      effects,
      unsaved ? "Unsaved changes will be lost." : "",
      `New threads can no longer use ${name}. Existing threads keep their settings.`,
    ]
      .filter(Boolean)
      .join("\n"),
    cancelLabel: "Cancel",
    confirmLabel: linked ? "Delete and unlink" : "Delete agent profile",
    destructive: true,
  });
}

function profileForDraft(draft: Draft, current?: AgentProfile): AgentProfile {
  return {
    ...(current ?? draft.base ?? { id: draft.workflow, name: "", provider: "" }),
    ...draft.fields,
  };
}

/** Only a narrow layout or a new profile needs a bar: the way back, or what is being made. */
function EditorBar({
  base,
  wide,
  disabled,
  onBack,
}: {
  base?: AgentProfile;
  wide: boolean;
  disabled: boolean;
  onBack: () => void;
}) {
  if (wide && base) return null;
  return (
    <View style={styles.bar}>
      <Button
        style={styles.touch}
        variant="ghost"
        onPress={onBack}
        disabled={disabled}
        testID="profile-library-back"
      >
        {base ? "All agent profiles" : "Cancel"}
      </Button>
      {!base ? <Text style={styles.heading}>New agent profile</Text> : null}
    </View>
  );
}

/**
 * The detail fields are edited in line. Their form reopens when the saved profile is replaced
 * (a save or Load latest), never while typing: edits live in the draft, not in `base`.
 */
function useDetailsForm(draft: Draft, onEdit: (next: Draft) => void) {
  const { base } = draft;
  const open = () =>
    openProfileDetails(base, {
      ...profileForDraft(draft),
      provider: draft.models[0]?.provider ?? "",
    });
  const [details, setDetails] = useState(open);
  if (details.base !== base) setDetails(open());
  useEffect(
    () =>
      details.model.subscribe(() => {
        const fields = withDetailEdits(draft.fields, details);
        if (!equal(fields, draft.fields)) onEdit({ ...draft, fields });
      }),
    [details, draft, onEdit],
  );
  return details;
}

/** Make default sits beside Save changes, so every action on the profile is in one place. */
function EditorActions({
  dock,
  stale,
  existing,
  isDefault,
  disabled,
  canSave,
  onReload,
  onDefault,
  onSave,
}: {
  dock: boolean;
  stale: boolean;
  existing: boolean;
  isDefault: boolean;
  disabled: boolean;
  canSave: boolean;
  onReload: () => void;
  onDefault: () => void;
  onSave: () => void;
}) {
  return (
    <ActionFooter style={dock ? styles.footer : undefined}>
      {stale ? (
        <Button
          variant="outline"
          style={styles.touch}
          onPress={onReload}
          testID="profile-library-load-latest"
        >
          Load latest
        </Button>
      ) : null}
      {existing && isDefault ? <Text style={styles.badge}>Default</Text> : null}
      {existing && !isDefault ? (
        <Button
          style={styles.touch}
          onPress={onDefault}
          variant="outline"
          disabled={disabled || stale}
          testID="profile-library-make-default"
        >
          Make default
        </Button>
      ) : null}
      <Button
        style={styles.touch}
        testID="profile-library-save"
        onPress={onSave}
        disabled={!canSave}
      >
        Save changes
      </Button>
    </ActionFooter>
  );
}

function AgentProfileEditor({
  serverId,
  entries,
  typeOf,
  catalogFor,
  draft,
  step,
  disabled,
  wide,
  dock,
  isDefault,
  stale,
  message,
  onEdit,
  onStep,
  onBack,
  onSave,
  onDefault,
  onReload,
}: {
  serverId: string;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  typeOf: (provider: string) => string;
  catalogFor: PermissionCatalogFor;
  draft: Draft;
  step: Step;
  disabled: boolean;
  wide: boolean;
  dock: boolean;
  isDefault: boolean;
  stale: boolean;
  message?: string;
  onEdit: (next: Draft) => void;
  onStep: (next: Step) => void;
  onBack: () => void;
  onSave: () => void;
  onDefault: () => void;
  onReload: () => void;
}) {
  const { base, models } = draft;
  const profile = profileForDraft(draft);
  const details = useDetailsForm(draft, onEdit);
  const list = useRef<ScrollView>(null);
  const revealLast = useRef(false);
  const viewportHeight = useRef(0);
  const measureViewport = useCallback((event: LayoutChangeEvent) => {
    viewportHeight.current = event.nativeEvent.layout.height;
  }, []);
  const catalogs = useMemo(() => buildUnifiedProviderCatalogs(entries, typeOf), [entries, typeOf]);
  const accountFor = useCallback(
    (provider: string) =>
      resolveCatalogEntryForProvider(entries, provider, typeOf)?.provider ?? provider,
    [entries, typeOf],
  );
  const permissions = useMemo(
    () => permissionRowState(profile, models, typeOf, catalogFor),
    [profile, models, typeOf, catalogFor],
  );
  const rows = useMemo(() => {
    const active = base ? withProfileModels(base, models) : undefined;
    const seen = new Map<string, number>();
    return models.map((entry, index): FlowRow => {
      const catalog = findProviderCatalog(catalogs, entry.provider);
      const model = findCatalogModel(catalog, entry.model);
      const key = JSON.stringify([entry.provider, entry.model]);
      const count = seen.get(key) ?? 0;
      seen.set(key, count + 1);
      const provider = typeOf(entry.provider);
      const { runsAs, reason, mark } = permissionLineDisplay(
        permissions.lines[index],
        provider,
        providerDisplay(catalogs, provider).label,
        permissions.level,
        catalogFor(entry.provider),
      );
      const detail = [
        providerDisplay(catalogs, entry.provider).label,
        entry.thinkingOptionId ? effortDisplay(model, entry.thinkingOptionId).label : undefined,
        !wide ? runsAs : undefined,
        reason,
        mark,
      ];
      return {
        key: key + count,
        title: modelDisplay(catalog, entry.model).label,
        detail: detail.filter(Boolean).join(" · "),
        runsAs: wide ? runsAs : undefined,
        testID: `profile-model-${index}`,
        restriction: active
          ? removeModelBlocker(active, index, catalog?.label ?? entry.provider)
          : undefined,
      };
    });
  }, [base, models, catalogs, permissions, typeOf, catalogFor, wide]);
  const patch = useCallback(
    (fields: Partial<ProfileWideFields>) => {
      onEdit({ ...draft, fields: { ...draft.fields, ...fields } });
    },
    [draft, onEdit],
  );
  const setName = useCallback((name: string) => patch({ name }), [patch]);
  const setNodes = useCallback((nodeAccess: ProfileNodeAccess) => patch({ nodeAccess }), [patch]);
  const setLevel = useCallback(
    (permissionLevel: ProfilePermissionLevel) =>
      onEdit({
        ...draft,
        fields: { ...draft.fields, permissionLevel },
        models: linesForSave({ permissionLevel }, models, typeOf, catalogFor, true),
      }),
    [draft, models, typeOf, catalogFor, onEdit],
  );
  const cancel = useCallback(() => onStep(null), [onStep]);
  const add = useCallback(() => onStep(models.length), [onStep, models.length]);
  const done = useCallback(
    (entry: ProfileModelEntry) => {
      if (typeof step !== "number") return;
      const next = [...models];
      revealLast.current = step === models.length;
      next[step] = entry;
      onEdit({ ...draft, models: next });
      onStep(null);
    },
    [step, draft, models, onEdit, onStep],
  );
  const reveal = useCallback((event: LayoutChangeEvent) => {
    if (!revealLast.current) return;
    revealLast.current = false;
    const { y, height } = event.nativeEvent.layout;
    // The final Add row sits just below the new model. Only scroll when the list grows past the fold.
    const offset = y + height - viewportHeight.current;
    if (viewportHeight.current && offset > 0)
      list.current?.scrollTo({ y: offset, animated: false });
  }, []);
  const reorder = useCallback(
    async (from: number, to: number) => {
      onEdit({ ...draft, models: moveRow(models, from, to) });
      return true;
    },
    [draft, models, onEdit],
  );
  const remove = useCallback(
    async (index: number) => {
      const row = rows[index];
      if (!row || row.restriction || disabled) return;
      const approved = await confirmDialog({
        title: `Delete ${row.title}?`,
        message: `Remove ${row.title} (${row.detail}) from ${profile.name || "the new agent profile"} when you save changes? Existing threads keep their settings.`,
        cancelLabel: "Cancel",
        confirmLabel: "Delete model",
        destructive: true,
      });
      if (approved) onEdit({ ...draft, models: models.filter((_, i) => i !== index) });
    },
    [disabled, rows, models, draft, onEdit, profile.name],
  );
  const blocked = rows.find((_, index) => permissions.lines[index]?.kind === "cannot-run");
  const problem = profileProblem(profile.name, blocked?.title, models, Boolean(base));
  const dirty = hasEdits(draft);
  const actions = (
    <EditorActions
      dock={dock}
      stale={stale}
      existing={Boolean(base)}
      isDefault={isDefault}
      disabled={disabled}
      canSave={dirty && !disabled && !problem && !permissions.unknownLevel && !stale}
      onReload={onReload}
      onDefault={onDefault}
      onSave={onSave}
    />
  );
  return (
    <View style={styles.pane} testID="profile-library-editor">
      <ScrollView
        key={step ?? "main"}
        ref={list}
        onLayout={measureViewport}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={dock ? styles.body : styles.inline}
      >
        {typeof step === "number" ? (
          <ModelTask
            serverId={serverId}
            accountFor={accountFor}
            catalogs={catalogs}
            models={models}
            index={step}
            onDone={done}
            onCancel={cancel}
            disabled={disabled}
          />
        ) : null}
        {step === null ? (
          <>
            <EditorBar base={base} wide={wide} disabled={disabled} onBack={onBack} />
            <Field label="Name">
              <FormTextInput
                initialValue={profile.name}
                onChangeText={setName}
                editable={!disabled}
                accessibilityLabel="Agent profile name"
                testID="flow-name"
              />
            </Field>
            <View style={styles.group} onLayout={reveal}>
              <Text style={styles.label} accessibilityRole="header">
                Models
              </Text>
              <FlowList
                rows={rows}
                showRunMode={wide}
                addLabel="Add model"
                addID="profile-library-add-model"
                disabled={disabled}
                onOpen={onStep}
                onMove={reorder}
                onAdd={add}
                onRemove={remove}
              />
            </View>
            <ProfilePermissionsRow state={permissions} onChange={setLevel} disabled={disabled} />
            <View style={styles.group}>
              <Text style={styles.label} accessibilityRole="header">
                Nodes
              </Text>
              <ProfileNodeAccessField
                serverId={serverId}
                value={profile.nodeAccess}
                onChange={setNodes}
                disabled={disabled}
              />
            </View>
            <ProfileDetailsSections
              key={details.id}
              serverId={serverId}
              provider={models[0]?.provider ?? ""}
              form={details}
              disabled={disabled}
            />
            <ProfileAvailabilitySection form={details} />
            {problem ? <Text style={settingsStyles.rowHint}>{problem}</Text> : null}
            {stale ? (
              <Text accessibilityRole="alert" style={settingsStyles.rowError}>
                Someone changed the saved agent profile. Load the latest version before saving.
              </Text>
            ) : null}
            {message ? (
              <Text accessibilityRole="alert" style={settingsStyles.rowError}>
                {message}
              </Text>
            ) : null}
            {!dock ? actions : null}
          </>
        ) : null}
      </ScrollView>
      {dock && step === null ? actions : null}
    </View>
  );
}

/** How far the frame sits below the top of its settings section, on web. */
function useSpaceAboveFrame(): [(node: unknown) => void, number] {
  const [above, setAbove] = useState(0);
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const ref = useCallback((node: unknown) => {
    if (isWeb) setFrame(node instanceof HTMLElement ? node : null);
  }, []);
  useEffect(() => {
    const section = frame?.closest('[id^="settings-page-section-"]');
    if (!frame || !section) return;
    const measure = () =>
      setAbove(
        Math.max(0, frame.getBoundingClientRect().top - section.getBoundingClientRect().top),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(section);
    return () => observer.disconnect();
  }, [frame]);
  return [ref, above];
}

function useFlowBounds() {
  const layout = useCombinedSettings();
  const viewport = useWindowDimensions();
  return {
    wide: layout ? layout.width >= PROFILE_SPLIT : viewport.width >= 900,
    height: layout?.height ?? viewport.height,
  };
}

/** An account's provider type, from the daemon's account settings. */
function useProviderTypeOf(serverId: string): (provider: string) => string {
  const { config } = useDaemonConfig(serverId);
  return useCallback(
    (provider: string) => {
      try {
        return resolveProviderType(provider, config?.providers ?? {});
      } catch {
        // A loop in the account settings: show the account as its own type, as the daemon does.
        return provider;
      }
    },
    [config],
  );
}

export function ProfileLibraryEditor({
  serverId,
  library,
  revision,
  save,
  unlink,
  preserveWorkerSettings,
}: Props) {
  const { entries } = useProvidersSnapshot(serverId, { cwd: null });
  const typeOf = useProviderTypeOf(serverId);
  const catalogFor = useCallback<PermissionCatalogFor>(
    (provider) => resolveCatalogEntryForProvider(entries, provider, typeOf),
    [entries, typeOf],
  );
  const { wide, height: pageHeight } = useFlowBounds();
  const [frameRef, above] = useSpaceAboveFrame();
  // The frame starts under its section's title, so it gives that room back to end at the bottom
  // of the page, where Save changes stays in view.
  const height = Math.max(pageHeight - above, 320);
  const frame = useMemo(() => [styles.frame, { height }], [height]);
  const [draft, setDraft] = useState<Draft | undefined>(() =>
    wide && library.profiles[0] ? edit(library.profiles[0]) : undefined,
  );
  const [step, setStep] = useState<Step>(null);
  const [message, setMessage] = useState<string>();
  const [saving, setSaving] = useState(false);
  const toast = useOptionalToast();
  const pending = useRef(false);
  const { status } = useOwnerAccess();
  const locked = status === "locked" || status === "checking";
  const selected = draft?.base;
  const current = selected ? findProfile(library, selected.id) : undefined;
  const stale = !!selected && !same(selected, current);
  const unsaved = step !== null || Boolean(draft && hasEdits(draft));
  const visibleList = wide || !draft;

  useEffect(() => {
    if (!draft && wide && library.profiles[0]) setDraft(edit(library.profiles[0]));
    else if (stale && !unsaved) setDraft(current ? edit(current) : undefined);
  }, [current, draft, library, stale, unsaved, wide]);

  const changeStep = useCallback((next: Step) => {
    setMessage(undefined);
    setStep(next);
  }, []);
  const change = useCallback(
    async (next?: Draft) => {
      if (
        unsaved &&
        !(await confirmDialog({
          title: `Discard changes to ${draft?.fields.name || selected?.name || "the new agent profile"}?`,
          message: "Unsaved changes will be lost.",
          cancelLabel: "Cancel",
          confirmLabel: "Discard changes",
          destructive: true,
        }))
      )
        return;
      changeStep(null);
      setDraft(next);
    },
    [draft, selected, unsaved, changeStep],
  );
  const open = useCallback(
    (index: number) => {
      const profile = library.profiles[index];
      if (profile && profile.id !== selected?.id) void change(edit(profile));
    },
    [change, library, selected],
  );
  const add = useCallback(() => void change(edit()), [change]);
  const back = useCallback(() => void change(), [change]);
  const reload = useCallback(
    () => void change(current ? edit(current) : undefined),
    [change, current],
  );

  // Keep the same revision through preview, confirmation and commit. Never replay on conflict.
  const write = useCallback(
    async (operation: () => Promise<boolean>) => {
      if (pending.current || locked) return false;
      pending.current = true;
      setSaving(true);
      setMessage(undefined);
      try {
        return await operation();
      } catch (error) {
        const text =
          error instanceof ProfileLibraryChanged
            ? "Agent profiles changed elsewhere. Review the current list and try again."
            : toErrorMessage(error);
        // A failed save is reported in a toast; the page keeps it only where no toast can show.
        if (toast) toast.error(text);
        else setMessage(text);
        return false;
      } finally {
        pending.current = false;
        setSaving(false);
      }
    },
    [locked, toast],
  );
  const saveDraft = useCallback(
    () =>
      void write(async () => {
        if (!draft || stale) return false;
        const { fields, models } = draft;
        const name = profileForDraft(draft).name.trim();
        const created = current
          ? undefined
          : createUnifiedProfile(library, draft.workflow, { name, models });
        const source = created ? findProfile(created.library, created.id) : current;
        if (!source) return false;
        const merged: AgentProfile = { ...source, ...fields, name };
        // Unleveled drafts keep their saved modes. A leveled profile preserves valid tighter
        // modes and repairs a wider mode saved by an older writer before storing it again.
        const lines = linesForSave(merged, models, typeOf, catalogFor);
        const next = withProfileModels(merged, lines);
        const result = await save(
          revision,
          replaceProfile(created?.library ?? library, next),
          preserveWorkerSettings,
        );
        setDraft(edit(findProfile(result.profileLibrary ?? library, next.id) ?? next));
        return true;
      }),
    [
      draft,
      current,
      library,
      revision,
      save,
      preserveWorkerSettings,
      stale,
      write,
      typeOf,
      catalogFor,
    ],
  );
  const makePrimary = useCallback(
    () =>
      void write(async () => {
        if (!selected) return false;
        await save(revision, makeDefault(library, selected.id), preserveWorkerSettings);
        return true;
      }),
    [selected, library, revision, save, preserveWorkerSettings, write],
  );
  const reorder = useCallback(
    (from: number, to: number) =>
      write(async () => {
        await save(
          revision,
          { ...library, profiles: moveRow(library.profiles, from, to) },
          preserveWorkerSettings,
        );
        return true;
      }),
    [write, revision, library, save, preserveWorkerSettings],
  );
  const restrictions = useMemo(
    () =>
      library.profiles.map((profile) => {
        const incoming = unlink ? [] : linkedProfiles(library, profile);
        return incoming.length
          ? `${profile.name} is linked from ${incoming.join(", ")}. The current server cannot remove the link.`
          : undefined;
      }),
    [library, unlink],
  );
  const remove = useCallback(
    async (index: number) => {
      const target = library.profiles[index];
      if (!target || restrictions[index]) return;
      await write(async () => {
        const impact = await unlink?.preview(target.id, revision);
        const next = impact ? undefined : deleteProfile(library, target.id);
        const effects = impact ? deletionDetails(impact) : legacyEffects(library, target, next);
        const linked = Boolean(
          impact &&
          (impact.affected.length ||
            impact.outgoingHelpers?.length ||
            impact.providerDefaults.length),
        );
        const approved = await deletionPrompt(
          impact?.target.name ?? target.name,
          effects,
          unsaved && selected?.id === target.id,
          linked,
        );
        if (!approved) return false;
        if (impact && unlink) await unlink.remove(impact);
        else if (next) await save(revision, next);
        if (selected?.id === target.id) {
          setDraft(undefined);
          changeStep(null);
        }
        return true;
      });
    },
    [library, revision, unlink, restrictions, save, write, selected, unsaved, changeStep],
  );
  const rows = useMemo(
    () =>
      library.profiles.map((profile, index): FlowRow => {
        const count = profileModels(profile).length;
        const primary = library.defaultProfileId === profile.id;
        return {
          key: profile.id,
          title: profile.name,
          detail: `${primary ? "Default · " : ""}${count} ${count === 1 ? "model" : "models"}`,
          testID: `profile-library-row-${profile.id}`,
          restriction: restrictions[index],
          selected: profile.id === selected?.id,
        };
      }),
    [library, restrictions, selected],
  );

  if (locked)
    return <Text style={settingsStyles.rowHint}>Unlock Settings to edit agent profiles.</Text>;
  return (
    <View ref={frameRef} testID="profile-library" style={frame}>
      {visibleList ? (
        <ScrollView
          testID="profile-library-list"
          style={wide ? styles.rail : styles.pane}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
        >
          <Text accessibilityRole="header" style={styles.heading}>
            Agent profiles
          </Text>
          <FlowList
            rows={rows}
            addLabel="Add agent profile"
            addID="profile-library-add-profile"
            disabled={saving}
            onOpen={open}
            onAdd={add}
            onMove={reorder}
            onRemove={remove}
          />
          {message && (!draft || wide) ? (
            <Text accessibilityRole="alert" style={settingsStyles.rowError}>
              {message}
            </Text>
          ) : null}
        </ScrollView>
      ) : null}
      {draft ? (
        <AgentProfileEditor
          key={draft.workflow}
          serverId={serverId}
          entries={entries}
          typeOf={typeOf}
          catalogFor={catalogFor}
          draft={draft}
          step={step}
          onEdit={setDraft}
          onStep={changeStep}
          wide={wide}
          dock={wide && height >= 450}
          disabled={saving}
          message={wide ? undefined : message}
          isDefault={!!selected && library.defaultProfileId === selected.id}
          stale={stale}
          onBack={back}
          onReload={reload}
          onDefault={makePrimary}
          onSave={saveDraft}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  const body = { padding: theme.spacing[4], gap: theme.spacing[4] };
  return {
    frame: { flexDirection: "row", minHeight: 0, minWidth: 0 },
    pane: { flex: 1, minHeight: 0, minWidth: 0 },
    rail: {
      width: PROFILE_LIST,
      flexGrow: 0,
      flexShrink: 0,
      borderRightColor: theme.colors.border,
      borderRightWidth: 1,
    },
    list: { padding: theme.spacing[3], gap: theme.spacing[3], paddingBottom: theme.spacing[8] * 4 },
    body,
    inline: { ...body, paddingBottom: theme.spacing[8] * 4 },
    heading: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.lg,
      fontWeight: theme.fontWeight.medium,
    },
    // Matches a form field's label, so Models and Nodes read like Name and Permissions.
    label: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.base,
      fontWeight: theme.fontWeight.normal,
    },
    bar: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: theme.spacing[2],
      flexWrap: "wrap",
    },
    group: { gap: theme.spacing[2] },
    badge: {
      color: theme.colors.accentText ?? theme.colors.accent,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
    },
    touch: { minHeight: 44 },
    footer: {
      paddingHorizontal: theme.spacing[4],
      paddingBottom: theme.spacing[3],
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
    },
  };
});
