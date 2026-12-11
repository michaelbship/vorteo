import { SkillPolicySchema } from "./skill-library.js";
import { z } from "zod";
import { QuotaReservePolicySchema } from "./quota-reserve.js";

/**
 * One acceptable model in a profile. Permissions (`modeId`), effort and speed
 * (`featureValues`) live here because their option ids differ between providers.
 * `provider` is a provider type or a local account id, as on a version 1 profile.
 * An entry without `model` inherits the account's current model until the owner pins one.
 */
export const ProfileModelEntrySchema = z
  .object({
    provider: z.string(),
    model: z.string().optional(),
    modeId: z.string().optional(),
    thinkingOptionId: z.string().optional(),
    featureValues: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();
export type ProfileModelEntry = z.infer<typeof ProfileModelEntrySchema>;

/**
 * A named launch bundle: a provider plus the agent-config values a client would
 * otherwise set one control at a time. Field names mirror `AgentSessionConfig`
 * so applying a profile is a copy rather than a translation table.
 *
 * Instructions and worker selection are launch-only. Existing sessions retain
 * their launch snapshot rather than resolving a mutable profile on resume.
 *
 * Version 2 adds `models`, an ordered list of acceptable models, and makes it
 * authoritative. Writers keep `provider`, `model`, `modeId`, `thinkingOptionId` and
 * `featureValues` equal to the first entry so version 1 readers, which ignore the
 * extra fields through `passthrough`, still launch that first model. Read models
 * through `profileModels`, never the flat fields.
 */
export const AgentProfileSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    excludedEnvironments: z.array(z.enum(["host", "container"])).optional(),
    nickname: z.string().optional(),
    quotaReservePolicy: QuotaReservePolicySchema.optional(),
    /** A key into the client's icon registry, not a glyph. Unknown keys draw the default. */
    icon: z.string().optional(),
    /** An identity colour name shared with host badges. Unknown values draw unthemed. */
    color: z.string().optional(),
    provider: z.string(),
    model: z.string().optional(),
    modeId: z.string().optional(),
    thinkingOptionId: z.string().optional(),
    featureValues: z.record(z.string(), z.unknown()).optional(),
    /** Free text, surfaced to orchestrating agents by the `list_profiles` MCP tool. */
    notes: z.string().optional(),
    instructions: z.string().optional(),
    skillPolicy: SkillPolicySchema.optional(),
    /** Selected automatically for new Vorton drafts on this host. */
    isDefault: z.boolean().optional(),
    workerProfileId: z.string().optional(),
    /** An empty team explicitly disables delegation. */
    workerProfileIds: z.array(z.string()).optional(),
    /** Explicit local account or portable installation account reference for this worker. */
    workerAccount: z.string().optional(),
    /** Explicitly remove the managed-worker count limit; omission retains the finite default. */
    uncappedWorkers: z.boolean().optional(),
    maxWorkers: z.number().int().min(1).max(8).optional(),
    /** Absent on version 1 profiles. */
    profileVersion: z.literal(2).optional(),
    /** Version 2: acceptable models in the owner's order of preference. */
    models: z.array(ProfileModelEntrySchema).min(1).optional(),
    /** Version 2: earlier ids that still name this profile (old threads, worker references). */
    legacyIds: z.array(z.string()).optional(),
  })
  .passthrough();

export type AgentProfile = z.infer<typeof AgentProfileSchema>;

/** A profile's acceptable models in order. Version 1 profiles have exactly one. */
export function profileModels(profile: AgentProfile): ProfileModelEntry[] {
  if (profile.models && profile.models.length > 0) return profile.models;
  return [
    {
      provider: profile.provider,
      ...(profile.model?.trim() ? { model: profile.model.trim() } : {}),
      ...(profile.modeId ? { modeId: profile.modeId } : {}),
      ...(profile.thinkingOptionId ? { thinkingOptionId: profile.thinkingOptionId } : {}),
      ...(profile.featureValues && Object.keys(profile.featureValues).length > 0
        ? { featureValues: profile.featureValues }
        : {}),
    },
  ];
}

/**
 * `inherit`: one entry naming no model, so the account's current model is used.
 * `exact`: one named model and nothing else. `ordered`: several acceptable models.
 */
export type ProfileModelSelection = "inherit" | "exact" | "ordered";

export function profileModelSelection(profile: AgentProfile): ProfileModelSelection {
  const models = profileModels(profile);
  if (models.length > 1) return "ordered";
  return models[0]?.model?.trim() ? "exact" : "inherit";
}

/** Writes `models` and mirrors its first entry into the version 1 fields. */
export function withProfileModels(
  profile: AgentProfile,
  models: readonly ProfileModelEntry[],
): AgentProfile {
  const [first, ...rest] = models;
  if (!first) throw new Error("A profile needs at least one model entry.");
  const base: AgentProfile = { ...profile };
  delete base.model;
  delete base.modeId;
  delete base.thinkingOptionId;
  delete base.featureValues;
  return {
    ...base,
    profileVersion: 2,
    provider: first.provider,
    ...(first.model ? { model: first.model } : {}),
    ...(first.modeId ? { modeId: first.modeId } : {}),
    ...(first.thinkingOptionId ? { thinkingOptionId: first.thinkingOptionId } : {}),
    ...(first.featureValues ? { featureValues: first.featureValues } : {}),
    models: [first, ...rest],
  };
}

/**
 * The installation-wide profile list. One list replaces the per-provider workflow
 * groups; `defaultProfileId` marks the owner's default profile (nothing preselects it yet; see
 * the KNOWN-LIMITATION below). `aliases` maps earlier
 * profile ids to their profile here so old threads and callers keep resolving.
 */
export const ProfileLibrarySchema = z
  .object({
    version: z.literal(2),
    profiles: z.array(AgentProfileSchema),
    // KNOWN-LIMITATION(first-session-profile): nothing reads defaultProfileId to preselect a
    // profile in a new thread; accepted because the first-session rule (Michael, 10 December,
    // wired in cc820afc2) already starts a thread with nothing used yet on the first
    // subscription account in the order, on its own defaults, so Send works without a profile;
    // to close: preselect defaultProfileId in the app's new-thread start before that rule.
    defaultProfileId: z.string().nullable(),
    aliases: z.record(z.string(), z.string()),
  })
  .passthrough();
export type ProfileLibrary = z.infer<typeof ProfileLibrarySchema>;

export const AgentSkillSelectionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("all") }).strict(),
  z.object({ mode: z.literal("custom"), skills: z.array(z.string()) }).strict(),
]);
export type AgentSkillSelection = z.infer<typeof AgentSkillSelectionSchema>;
