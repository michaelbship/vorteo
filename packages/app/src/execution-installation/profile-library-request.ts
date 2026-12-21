import { z } from "zod";
import type { ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import {
  InstallationProfilesSnapshotSchema,
  ProfileDeleteImpactSchema,
  type InstallationProfilesSnapshot,
  type ProfileDeleteImpact,
} from "@getpaseo/protocol/execution-installation";
import { OwnerAccessExpired } from "./client";

// The owner route that reads and saves the shared profile list, apart from the Settings hook so
// the new-thread draft can read the list without importing owner access and the panel.

/** Asks the coordinator for the shared profile list; older coordinators ignore it. */
export const PROFILE_LIBRARY_HEADER = "X-Vorteo-Profile-Library";

/** Another app saved profiles since this list was read. The owner's edit is kept. */
export class ProfileLibraryChanged extends Error {
  constructor() {
    super("Profiles changed elsewhere. Your edit is kept; save again to apply it on top.");
    this.name = "ProfileLibraryChanged";
  }
}

/** The coordinator refused one profile, for example one older readers could not launch. */
export class ProfileLibraryRefused extends Error {
  constructor(
    message: string,
    readonly profileId: string | undefined,
  ) {
    super(message);
    this.name = "ProfileLibraryRefused";
  }
}

const ErrorBody = z.object({ error: z.string(), profileId: z.string().optional() });

export type DeletionImpact = ProfileDeleteImpact;

/** The coordinator cannot answer now (503); a later read may succeed. */
export class ProfileLibraryUnavailable extends Error {}

type Operation = "read" | "library" | "delete-preview" | "delete";

async function request(
  operation: Operation,
  body: object,
  fetcher: typeof fetch,
): Promise<unknown> {
  const response = await fetcher(`/api/installation/owner/profiles/${operation}`, {
    method: operation === "library" ? "PUT" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { "Content-Type": "application/json", [PROFILE_LIBRARY_HEADER]: "1" },
    body: JSON.stringify(body),
  });
  if (response.status === 401) {
    throw new OwnerAccessExpired(
      "Unlock Installation controls in General settings to edit profiles.",
    );
  }
  if (!response.ok) {
    const detail = ErrorBody.safeParse(await response.json().catch(() => null));
    if (response.status === 409) throw new ProfileLibraryChanged();
    if (response.status === 503) {
      throw new ProfileLibraryUnavailable(
        detail.success ? detail.data.error : "Profiles are temporarily unavailable.",
      );
    }
    if (response.status === 400 && detail.success) {
      throw new ProfileLibraryRefused(detail.data.error, detail.data.profileId);
    }
    throw new Error(detail.success ? detail.data.error : "Unable to load profiles.");
  }
  return response.json();
}

export async function requestProfileLibrary(
  save?: { expectedRevision: number; library: ProfileLibrary; preserveWorkerSettings?: true },
  fetcher: typeof fetch = fetch,
): Promise<InstallationProfilesSnapshot> {
  const answer = await request(save ? "library" : "read", save ?? {}, fetcher);
  return InstallationProfilesSnapshotSchema.parse(answer);
}

/** COMPAT(profileUnlink): only called when the snapshot advertises `profileUnlink`. */
export async function previewProfileDeletion(
  profileId: string,
  expectedRevision: number,
  fetcher: typeof fetch = fetch,
): Promise<DeletionImpact> {
  const answer = await request("delete-preview", { profileId, expectedRevision }, fetcher);
  const impact = ProfileDeleteImpactSchema.parse(answer);
  if (impact.target.id !== profileId || impact.revision !== expectedRevision) {
    throw new ProfileLibraryChanged();
  }
  return impact;
}

export async function commitProfileDeletion(
  impact: DeletionImpact,
  fetcher: typeof fetch = fetch,
): Promise<InstallationProfilesSnapshot> {
  const body = {
    profileId: impact.target.id,
    expectedRevision: impact.revision,
    confirmation: impact.confirmation,
  };
  const saved = InstallationProfilesSnapshotSchema.parse(await request("delete", body, fetcher));
  if (!saved.profileLibrary) {
    throw new ProfileLibraryUnavailable("Reload agent profiles to check the deletion.");
  }
  return saved;
}
