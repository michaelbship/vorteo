import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useCallback, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  profileModels,
  type AgentProfile,
  type ProfileLibrary,
  type ProfileModelEntry,
} from "@getpaseo/protocol/agent-profile";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SelectField } from "@/components/ui/select-field";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { settingsStyles } from "@/styles/settings";
import { toErrorMessage } from "@/utils/error-messages";
import { router } from "expo-router";
import { buildSettingsSectionRoute } from "@/utils/host-routes";
import {
  ProfileLibraryChanged,
  ProfileLibraryRefused,
  useProfileLibrary,
} from "@/execution-installation/profile-library";
import { AgentProfilePage } from "../settings/agent-profile-page";
import { AgentProfilesSection } from "../settings/agent-profiles-section";
import type { AgentProfileValue } from "../internal/profile-form-model";
import { generateAgentProfileId } from "../internal/profile-id";
import {
  addModel,
  addModelChoices,
  createProfile,
  deleteProfile,
  findProfile,
  groupProfiles,
  makeDefault,
  modelChipLabel,
  modelFromProfile,
  moveModel,
  removeModel,
  removeModelBlocker,
  replaceProfile,
  applySubEditorSave,
  type SubEditorTarget,
} from "./library-edits";

const WIDE_LAYOUT = 900;

/**
 * Settings > Profiles: one list for every provider. Without an installation, or on a coordinator
 * that predates the shared list, the per-provider profile settings show as before: on an
 * installation those are in each provider's details (Settings › Providers).
 */
export function ProfileLibrarySection({
  serverId,
  onInstallation = false,
}: {
  serverId: string;
  /** Mounted for an installation (inside its owner gate): never the daemon's own profiles. */
  onInstallation?: boolean;
}): ReactElement {
  const profiles = useProfileLibrary();
  if (!profiles.library || profiles.revision === undefined) {
    if (onInstallation) return <InstallationProfilesUnavailable state={profiles} />;
    return <AgentProfilesSection serverId={serverId} />;
  }
  return (
    <ProfileLibraryView
      serverId={serverId}
      library={profiles.library}
      revision={profiles.revision}
      save={profiles.save}
    />
  );
}

/** Loading, a failed read, or a coordinator without the shared list. */
function InstallationProfilesUnavailable({
  state,
}: {
  state: { isLoading: boolean; error: unknown; data: unknown };
}): ReactElement {
  const openProviders = useCallback(() => router.push(buildSettingsSectionRoute("providers")), []);
  let text: string;
  if (state.isLoading) text = "Loading profiles…";
  else if (state.error) text = `Profiles could not be loaded: ${toErrorMessage(state.error)}`;
  else
    text =
      "This installation's coordinator does not have the shared profile list yet. Each provider's profiles are in its details in Settings › Providers.";
  return (
    <View testID="profile-library-unavailable" style={settingsStyles.row}>
      <Text style={[settingsStyles.rowHint, styles.unavailableText]}>{text}</Text>
      {!state.isLoading && !state.error ? (
        <Button variant="outline" onPress={openProviders}>
          Open Providers
        </Button>
      ) : null}
    </View>
  );
}

interface ViewProps {
  serverId: string;
  library: ProfileLibrary;
  revision: number;
  save: (revision: number, library: ProfileLibrary) => Promise<unknown>;
}

function ProfileLibraryView(props: ViewProps): ReactElement {
  const { width } = useWindowDimensions();
  const wide = width >= WIDE_LAYOUT;
  const [openId, setOpenId] = useState<string | undefined>(
    wide ? props.library.profiles[0]?.id : undefined,
  );
  const [creating, setCreating] = useState<string | null>(null);
  const open = openId ? findProfile(props.library, openId) : undefined;
  const close = useCallback(() => setOpenId(undefined), []);
  const { entries } = useProvidersSnapshot(props.serverId, { cwd: null });
  const typeOf = useProviderTypeOf(props.serverId);
  const startCreate = useCallback((providerType: string) => {
    setOpenId(undefined);
    setCreating(providerType);
  }, []);
  const finishCreate = useCallback((createdId: string | null) => {
    setCreating(null);
    if (createdId) setOpenId(createdId);
  }, []);
  const list = (
    <ProfileList
      library={props.library}
      entries={entries}
      typeOf={typeOf}
      openId={openId}
      onOpen={setOpenId}
      onCreate={startCreate}
    />
  );
  let editor: ReactElement | null = null;
  if (creating)
    editor = (
      <NewProfilePage key={creating} {...props} providerType={creating} onDone={finishCreate} />
    );
  else if (open)
    editor = (
      <ProfileEditor key={open.id} {...props} profile={open} onBack={wide ? undefined : close} />
    );
  return (
    <SettingsSection title="Profiles" info="Every provider in one list." testID="profile-library">
      {wide ? (
        <View style={styles.columns}>
          <View style={styles.listColumn}>{list}</View>
          <View style={styles.editorColumn}>{editor}</View>
        </View>
      ) : (
        (editor ?? list)
      )}
    </SettingsSection>
  );
}

function ProfileList({
  library,
  entries,
  typeOf,
  openId,
  onOpen,
  onCreate,
}: {
  library: ProfileLibrary;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  typeOf: (provider: string) => string;
  openId: string | undefined;
  onOpen: (id: string) => void;
  onCreate: (providerType: string) => void;
}): ReactElement {
  const groups = useMemo(() => groupProfiles(library), [library]);
  return (
    <View testID="profile-library-list">
      {library.profiles.length === 0 ? (
        <Text style={settingsStyles.rowHint} testID="profile-library-empty">
          No profiles yet. Add one for a provider below.
        </Text>
      ) : null}
      <ProfileGroup
        title="Multi-model"
        profiles={groups.multiModel}
        library={library}
        entries={entries}
        typeOf={typeOf}
        openId={openId}
        onOpen={onOpen}
      />
      <ProfileGroup
        title="Single model"
        profiles={groups.singleModel}
        library={library}
        entries={entries}
        typeOf={typeOf}
        openId={openId}
        onOpen={onOpen}
      />
      <AddProfile entries={entries} typeOf={typeOf} onCreate={onCreate} />
    </View>
  );
}

/** "Add profile": a profile is created for one provider type, which its id keeps. */
function AddProfile(props: {
  entries: readonly ProviderSnapshotEntry[] | undefined;
  typeOf: (provider: string) => string;
  onCreate: (providerType: string) => void;
}): ReactElement {
  const { onCreate } = props;
  const options = useMemo(
    () =>
      addModelChoices(props.entries ?? [], props.typeOf, isSingleAccountProvider)
        .filter((choice) => !isSingleAccountProvider(choice.provider))
        .map((choice) => ({
          id: choice.provider,
          value: choice.provider,
          label: choice.label.replace(/ model$/, " profile"),
          testID: `profile-library-add-profile:${choice.provider}`,
        })),
    [props.entries, props.typeOf],
  );
  const choose = useCallback((value: string | null) => value && onCreate(value), [onCreate]);
  return (
    <View style={styles.group}>
      <SelectField
        label="Add profile"
        value=""
        selectedDisplay={null}
        options={options}
        onChange={choose}
        placeholder="Add profile"
        triggerTestID="profile-library-add-profile"
        emptyText="No providers connected"
      />
    </View>
  );
}

/** Today's profile page in its create mode; the new profile joins the shared list on Save. */
function NewProfilePage(
  props: ViewProps & { providerType: string; onDone: (createdId: string | null) => void },
): ReactElement {
  const { providerType, onDone, save, revision, library } = props;
  const [workflowId] = useState(generateAgentProfileId);
  const [blank] = useState<AgentProfile>(() => ({
    id: workflowId,
    name: "",
    provider: providerType,
    workerProfileId: "",
    maxWorkers: 2,
  }));
  const created = useRef<string | null>(null);
  const submit = useCallback(
    async (value: AgentProfileValue) => {
      const next = createProfile(library, providerType, workflowId, value);
      try {
        await save(revision, next.library);
      } catch (error) {
        throw new Error(saveErrorMessage(error), { cause: error });
      }
      created.current = next.id;
    },
    [library, providerType, workflowId, save, revision],
  );
  const back = useCallback(() => onDone(created.current), [onDone]);
  // Locked to the chosen provider type, as the per-provider editor's Add profile was: the form
  // offers no provider picker, so its model and permissions belong to the profile's provider.
  const scope = useMemo(() => ({ providerType, kind: "workflow" as const }), [providerType]);
  return (
    <AgentProfilePage
      serverId={props.serverId}
      profile={blank}
      mode="create"
      onBack={back}
      onSave={submit}
      sharedScope={scope}
    />
  );
}

function ProfileGroup(props: {
  title: string;
  profiles: AgentProfile[];
  library: ProfileLibrary;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  typeOf: (provider: string) => string;
  openId: string | undefined;
  onOpen: (id: string) => void;
}): ReactElement | null {
  if (props.profiles.length === 0) return null;
  return (
    <View style={styles.group}>
      <Text style={styles.groupTitle} accessibilityRole="header">
        {props.title.toUpperCase()}
      </Text>
      <View style={settingsStyles.card}>
        {props.profiles.map((profile) => (
          <ProfileListRow
            key={profile.id}
            profile={profile}
            entries={props.entries}
            typeOf={props.typeOf}
            isDefault={props.library.defaultProfileId === profile.id}
            selected={props.openId === profile.id}
            onOpen={props.onOpen}
          />
        ))}
      </View>
    </View>
  );
}

function ProfileListRow(props: {
  profile: AgentProfile;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  typeOf: (provider: string) => string;
  isDefault: boolean;
  selected: boolean;
  onOpen: (id: string) => void;
}): ReactElement {
  const { profile, onOpen } = props;
  const models = profileModels(profile);
  const count = models.length;
  const first = models[0]!;
  const chip = describeModel(
    first,
    findProviderEntry(props.entries, first.provider, props.typeOf),
  ).chip;
  const press = useCallback(() => onOpen(profile.id), [onOpen, profile.id]);
  const state = useMemo(() => ({ selected: props.selected }), [props.selected]);
  return (
    <PressHighlight
      onPress={press}
      accessibilityRole="button"
      accessibilityState={state}
      style={[settingsStyles.row, props.selected && styles.selectedRow]}
      testID={`profile-library-row-${profile.id}`}
    >
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{profile.name}</Text>
        <Text style={settingsStyles.rowHint}>
          {chip}
          {count > 1 ? ` · ${count} models` : ""}
        </Text>
      </View>
      {props.isDefault ? <Text style={styles.badge}>Default</Text> : null}
    </PressHighlight>
  );
}

type EditorTarget = SubEditorTarget;

function ProfileEditor(
  props: ViewProps & { profile: AgentProfile; onBack: (() => void) | undefined },
): ReactElement {
  // The copy the owner's draft started from. The list refetches every few seconds, so
  // `props.profile` is the latest copy; comparing with it would count other tabs' edits as the
  // owner's, and saving over it would lose them.
  const [base, setBase] = useState(props.profile);
  const [draft, setDraft] = useState(props.profile);
  const [target, setTarget] = useState<EditorTarget>(null);
  const [message, setMessage] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const { entries } = useProvidersSnapshot(props.serverId, { cwd: null });
  const typeOf = useProviderTypeOf(props.serverId);
  const dirty = !sameProfile(draft, base);
  const changedElsewhere = !sameProfile(props.profile, base);
  const isDefault = props.library.defaultProfileId === draft.id;

  /** Saves the list; the list as stored when the coordinator took it, else null. */
  const run = useCallback(
    async (next: ProfileLibrary): Promise<ProfileLibrary | null> => {
      setSaving(true);
      setMessage(undefined);
      try {
        return storedLibrary(await props.save(props.revision, next)) ?? next;
      } catch (error) {
        setMessage(saveErrorMessage(error));
        return null;
      } finally {
        setSaving(false);
      }
    },
    [props],
  );
  // Once saved, the copy as stored is what later edits start from.
  const saveAndRebase = useCallback(
    async (profile: AgentProfile) => {
      const stored = await run(replaceProfile(props.library, profile));
      const saved = stored ? findProfile(stored, profile.id) : undefined;
      if (!saved) return;
      setBase(saved);
      setDraft(saved);
    },
    [run, props.library],
  );
  // Saves apply the owner's draft on top of the latest list, so an edit to another profile
  // elsewhere survives. An edit to this same profile elsewhere is never overwritten: the owner
  // sees it and starts again from the latest copy.
  const saveDraft = useCallback(() => {
    if (changedElsewhere) {
      setMessage(PROFILE_CHANGED_ELSEWHERE);
      return;
    }
    void saveAndRebase(draft);
  }, [draft, changedElsewhere, saveAndRebase]);
  const loadLatest = useCallback(() => {
    setBase(props.profile);
    setDraft(props.profile);
    setMessage(undefined);
  }, [props.profile]);
  const setDefault = useCallback(async () => {
    const stored = await run(makeDefault(props.library, draft.id));
    const saved = stored ? findProfile(stored, draft.id) : undefined;
    if (!saved || dirty) return;
    setBase(saved);
    setDraft(saved);
  }, [run, props.library, draft.id, dirty]);
  const pressDefault = useCallback(() => void setDefault(), [setDefault]);
  const remove = useCallback(async () => {
    try {
      await props.save(props.revision, deleteProfile(props.library, draft.id));
    } catch (error) {
      throw new Error(saveErrorMessage(error), { cause: error });
    }
  }, [props, draft.id]);
  const closeTarget = useCallback(() => setTarget(null), []);
  const editDetails = useCallback(() => setTarget({ kind: "details" }), []);

  return (
    <View testID="profile-library-editor">
      {props.onBack ? (
        <Button variant="ghost" onPress={props.onBack} testID="profile-library-back">
          All profiles
        </Button>
      ) : null}
      <Text style={styles.title} accessibilityRole="header">
        {draft.name}
      </Text>
      <Text style={settingsStyles.rowHint}>
        {profileModels(draft).length > 1 ? "Multi-model profile" : "Single-model profile"}
        {draft.notes ? ` · ${draft.notes}` : ""}
      </Text>
      <ModelsCard
        serverId={props.serverId}
        typeOf={typeOf}
        profile={draft}
        library={props.library}
        entries={entries}
        onChange={setDraft}
        onEdit={setTarget}
      />
      <DetailsCard profile={draft} onEdit={editDetails} />
      {message ? (
        <Text style={settingsStyles.rowError} testID="profile-library-message">
          {message}
        </Text>
      ) : null}
      {changedElsewhere ? (
        <Button variant="ghost" onPress={loadLatest} testID="profile-library-load-latest">
          Load the latest version
        </Button>
      ) : null}
      <View style={styles.actions}>
        <Button onPress={saveDraft} disabled={!dirty || saving} testID="profile-library-save">
          Save
        </Button>
        <Button
          variant="outline"
          onPress={pressDefault}
          disabled={isDefault || dirty || saving}
          testID="profile-library-make-default"
        >
          {isDefault ? "Default" : "Make default"}
        </Button>
      </View>
      {dirty && !isDefault ? (
        <Text style={settingsStyles.rowHint}>
          Save your changes before making this the default.
        </Text>
      ) : null}
      <ProfileSubEditor
        serverId={props.serverId}
        profile={draft}
        target={target}
        onClose={closeTarget}
        onChange={setDraft}
        onDelete={remove}
      />
    </View>
  );
}

/** Shown instead of saving when this profile itself changed elsewhere since the owner opened it. */
export const PROFILE_CHANGED_ELSEWHERE =
  "This profile was changed elsewhere since you opened it. Nothing was saved. Load the latest version, then make your change again.";

/** The shared list in a save's answer, when the answer carries one. */
function storedLibrary(answer: unknown): ProfileLibrary | undefined {
  const library = (answer as { profileLibrary?: ProfileLibrary } | null | undefined)
    ?.profileLibrary;
  return library && Array.isArray(library.profiles) ? library : undefined;
}

/**
 * Whether two copies of a profile are the same edit. `isDefault` is left out: the list's
 * `defaultProfileId` is what the editor reads, and the coordinator moves the flag on a default
 * change without the profile itself changing.
 */
function sameProfile(left: AgentProfile, right: AgentProfile): boolean {
  const { isDefault: _left, ...a } = left;
  const { isDefault: _right, ...b } = right;
  return JSON.stringify(a) === JSON.stringify(b);
}

function saveErrorMessage(error: unknown): string {
  if (error instanceof ProfileLibraryChanged) return error.message;
  if (error instanceof ProfileLibraryRefused) return error.message;
  return toErrorMessage(error);
}

function ModelsCard(props: {
  serverId: string;
  typeOf: (provider: string) => string;
  profile: AgentProfile;
  library: ProfileLibrary;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  onChange: (profile: AgentProfile) => void;
  onEdit: (target: EditorTarget) => void;
}): ReactElement {
  const models = profileModels(props.profile);
  const keys = useMemo(() => modelKeys(models), [models]);
  return (
    <View style={styles.group} testID="profile-library-models">
      <Text style={styles.groupTitle} accessibilityRole="header">
        MODELS
      </Text>
      <View style={settingsStyles.card}>
        {models.map((entry, index) => (
          <ModelRow
            key={keys[index]}
            profile={props.profile}
            entry={entry}
            index={index}
            count={models.length}
            providerEntry={findProviderEntry(props.entries, entry.provider, props.typeOf)}
            onChange={props.onChange}
            onEdit={props.onEdit}
          />
        ))}
        <AddModel
          serverId={props.serverId}
          profile={props.profile}
          library={props.library}
          entries={props.entries}
          onChange={props.onChange}
          onEdit={props.onEdit}
        />
      </View>
    </View>
  );
}

/** Stable row keys: provider and model, numbered when a profile lists the same one twice. */
function modelKeys(models: readonly ProfileModelEntry[]): string[] {
  const seen = new Map<string, number>();
  return models.map((entry) => {
    const base = `${entry.provider}:${entry.model ?? "current"}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return `${base}#${count}`;
  });
}

function describeModel(entry: ProfileModelEntry, provider: ProviderSnapshotEntry | undefined) {
  const model = provider?.models?.find((item) => item.id === entry.model);
  const mode = provider?.modes?.find((item) => item.id === entry.modeId);
  const connected = provider !== undefined && provider.status !== "unavailable";
  const providerLabel = provider?.label ?? entry.provider;
  return {
    chip: modelChipLabel(entry, { model: model?.label }),
    detail: connected
      ? [providerLabel, mode?.label].filter(Boolean).join(" · ")
      : `${providerLabel} · not connected`,
    connected,
  };
}

// KNOWN-LIMITATION(models-reorder-buttons): models reorder with Up and Down buttons, not drag;
// accepted because buttons work the same with a keyboard, a screen reader and on a phone; to
// close: wrap the rows in the shared DraggableList once its web and native versions settle here.
function ModelRow(props: {
  profile: AgentProfile;
  entry: ProfileModelEntry;
  index: number;
  count: number;
  providerEntry: ProviderSnapshotEntry | undefined;
  onChange: (profile: AgentProfile) => void;
  onEdit: (target: EditorTarget) => void;
}): ReactElement {
  const { profile, index, onChange, onEdit } = props;
  const described = describeModel(props.entry, props.providerEntry);
  const blocker = removeModelBlocker(profile, index, props.providerEntry?.label);
  const up = useCallback(
    () => onChange(moveModel(profile, index, index - 1)),
    [onChange, profile, index],
  );
  const down = useCallback(
    () => onChange(moveModel(profile, index, index + 1)),
    [onChange, profile, index],
  );
  const remove = useCallback(
    () => onChange(removeModel(profile, index)),
    [onChange, profile, index],
  );
  const edit = useCallback(() => onEdit({ kind: "model", index }), [onEdit, index]);
  return (
    <View
      style={[settingsStyles.row, index > 0 && settingsStyles.rowBorder]}
      testID={`profile-model-${index}`}
    >
      <PressHighlight
        onPress={edit}
        accessibilityRole="button"
        style={[settingsStyles.rowContent, styles.shrink]}
      >
        <Text style={[styles.chip, !described.connected && styles.chipMissing]}>
          {described.chip}
        </Text>
        <Text style={settingsStyles.rowHint}>{described.detail}</Text>
        {blocker && props.count > 1 ? <Text style={settingsStyles.rowHint}>{blocker}</Text> : null}
      </PressHighlight>
      <Button
        variant="ghost"
        size="sm"
        onPress={up}
        disabled={index === 0}
        accessibilityLabel="Move up"
      >
        Up
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onPress={down}
        disabled={index === props.count - 1}
        accessibilityLabel="Move down"
      >
        Down
      </Button>
      <Button variant="ghost" size="sm" onPress={remove} disabled={blocker !== undefined}>
        Remove
      </Button>
    </View>
  );
}

/**
 * An account a profile model names by its own id rather than by provider type. Model gateway
 * accounts are created as `gateway-account-<id>`; without them every account is offered by type.
 */
function isSingleAccountProvider(provider: string): boolean {
  return provider.startsWith("gateway-account-");
}

function AddModel(props: {
  serverId: string;
  profile: AgentProfile;
  library: ProfileLibrary;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  onChange: (profile: AgentProfile) => void;
  onEdit: (target: EditorTarget) => void;
}): ReactElement {
  const { profile, library, onChange, onEdit } = props;
  const typeOf = useProviderTypeOf(props.serverId);
  const options = useMemo(
    () => [
      ...addModelChoices(props.entries ?? [], typeOf, isSingleAccountProvider).map((choice) => ({
        id: `provider:${choice.provider}`,
        value: `provider:${choice.provider}`,
        label: choice.label,
        testID: `profile-library-add-provider:${choice.provider}`,
      })),
      ...library.profiles
        .filter((item) => item.id !== profile.id)
        .map((item) => ({
          id: `copy:${item.id}`,
          value: `copy:${item.id}`,
          label: `Copy from ${item.name}`,
          testID: `profile-library-add-copy:${item.id}`,
        })),
    ],
    [props.entries, library.profiles, profile.id, typeOf],
  );
  const choose = useCallback(
    (value: string | null) => {
      if (!value) return;
      const count = profileModels(profile).length;
      if (value.startsWith("provider:")) {
        onChange(addModel(profile, { provider: value.slice("provider:".length) }));
        onEdit({ kind: "model", index: count });
        return;
      }
      const source = findProfile(library, value.slice("copy:".length));
      if (source) onChange(addModel(profile, modelFromProfile(source)));
    },
    [profile, library, onChange, onEdit],
  );
  return (
    <View style={[settingsStyles.rowBorder, styles.addRow]}>
      <SelectField
        label="Add a model"
        value=""
        selectedDisplay={null}
        options={options}
        onChange={choose}
        placeholder="Add a model"
        triggerTestID="profile-library-add-model"
        emptyText="No providers connected"
        hint="One model: a single-model profile. More: the order you prefer, top first."
      />
    </View>
  );
}

function availableIn(profile: AgentProfile): string {
  const excluded = profile.excludedEnvironments ?? [];
  if (excluded.length === 0) return "Host and Dev";
  return excluded.includes("host") ? "Dev" : "Host";
}

function DetailsCard({ profile, onEdit }: { profile: AgentProfile; onEdit: () => void }) {
  const workers = profile.workerProfileIds?.length ?? (profile.workerProfileId ? 1 : 0);
  const rows: [string, string][] = [
    ["Name", profile.name],
    ["Instructions", profile.instructions?.trim() ? "Set" : "None"],
    ["Workers", workers > 0 ? `${workers}` : "None"],
    ["Available in", availableIn(profile)],
  ];
  return (
    <View style={styles.group} testID="profile-library-details">
      <Text style={styles.groupTitle} accessibilityRole="header">
        FOR THE WHOLE PROFILE
      </Text>
      <PressHighlight style={settingsStyles.card} onPress={onEdit} accessibilityRole="button">
        {rows.map(([label, value], index) => (
          <View key={label} style={[settingsStyles.row, index > 0 && settingsStyles.rowBorder]}>
            <Text style={[settingsStyles.rowTitle, styles.grow]}>{label}</Text>
            <Text style={settingsStyles.rowHint}>{value}</Text>
          </View>
        ))}
      </PressHighlight>
    </View>
  );
}

// KNOWN-LIMITATION(details-edit-first-model): "Edit details" opens today's whole profile page,
// which still shows the first model's fields; a details save keeps only the profile-wide fields
// and the page says so under the model fields; accepted because it reuses the tested form
// instead of a second copy of its fields; to close: give the page a details-only scope.
/**
 * Reuses today's profile page. Details: the whole form, whose model section is the first
 * model. One model: the same page in its model-only ("defaults") scope.
 */
function ProfileSubEditor(props: {
  serverId: string;
  profile: AgentProfile;
  target: EditorTarget;
  onClose: () => void;
  onChange: (profile: AgentProfile) => void;
  /** Deletes the profile from the list; offered on "Edit details", as on today's page. */
  onDelete: () => Promise<void>;
}): ReactElement | null {
  const { profile, target, onChange, onClose } = props;
  const index = target?.kind === "model" ? target.index : 0;
  const entry = profileModels(profile)[index];
  const single = useMemo<AgentProfile>(() => {
    // A model's page starts from that model alone. The profile's own model fields mirror its
    // first model for older readers, so a new model (only a provider) must not inherit them: a
    // Codex model would otherwise open, and save, with the first (Claude) model's id.
    const base: AgentProfile = { ...profile };
    if (target?.kind === "model") {
      delete base.model;
      delete base.modeId;
      delete base.thinkingOptionId;
      delete base.featureValues;
    }
    const flat: AgentProfile = {
      ...base,
      ...entry,
      provider: entry?.provider ?? profile.provider,
    };
    delete flat.models;
    return flat;
  }, [profile, entry, target]);
  const apply = useCallback(
    async (value: AgentProfileValue) => {
      onChange(applySubEditorSave(profile, target, index, value));
      onClose();
    },
    [profile, index, target, onChange, onClose],
  );
  const scope = useMemo(
    () =>
      target?.kind === "model" && entry
        ? ({ kind: "defaults", providerType: entry.provider } as const)
        : undefined,
    [target, entry],
  );
  if (!target || !entry) return null;
  return (
    <AgentProfilePage
      key={`${target.kind}-${index}`}
      serverId={props.serverId}
      profile={single}
      onBack={onClose}
      onSave={apply}
      onDelete={target.kind === "details" ? props.onDelete : undefined}
      sharedScope={scope}
      modelDetails={target.kind === "details" ? detailsModelNote : undefined}
    />
  );
}

/** Under the model fields of "Edit details": they are not what this page saves. */
function detailsModelNote(): ReactNode {
  return (
    <Text style={settingsStyles.rowHint} testID="profile-library-details-model-note">
      Models are edited in their own rows. Model changes on this page are not saved.
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  unavailableText: { flex: 1, marginTop: 0, marginRight: theme.spacing[3] },
  columns: { flexDirection: "row", gap: theme.spacing[6] },
  listColumn: { flexBasis: 320, flexShrink: 0 },
  editorColumn: { flex: 1, minWidth: 0 },
  group: { marginTop: theme.spacing[4], gap: theme.spacing[2] },
  groupTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: "600",
  },
  title: { color: theme.colors.foreground, fontSize: theme.fontSize.lg, fontWeight: "600" },
  selectedRow: { backgroundColor: theme.colors.surface2 },
  badge: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  chip: { color: theme.colors.foreground, fontSize: theme.fontSize.base, fontWeight: "600" },
  chipMissing: { color: theme.colors.foregroundMuted },
  actions: { flexDirection: "row", gap: theme.spacing[3], marginTop: theme.spacing[4] },
  grow: { flex: 1 },
  shrink: { minWidth: 0, flexShrink: 1 },
  addRow: {
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    gap: theme.spacing[2],
  },
}));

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

/**
 * The catalog entry for a model's provider. A model names a provider TYPE (any account of it
 * may run it) or one account (a gateway), so a type falls back to the first account of that type.
 */
function findProviderEntry(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  provider: string,
  typeOf: (provider: string) => string,
): ProviderSnapshotEntry | undefined {
  return (
    entries?.find((entry) => entry.provider === provider) ??
    entries?.find((entry) => entry.status !== "unavailable" && typeOf(entry.provider) === provider)
  );
}
