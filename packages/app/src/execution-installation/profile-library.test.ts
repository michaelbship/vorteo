import { describe, expect, it, vi } from "vitest";
import type { ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import { OwnerAccessExpired } from "./client";
import {
  PROFILE_LIBRARY_HEADER,
  ProfileLibraryChanged,
  ProfileLibraryRefused,
  requestProfileLibrary,
} from "./profile-library";

const library: ProfileLibrary = {
  version: 2,
  profiles: [{ id: "shared-profile/claude/planner", name: "Planner", provider: "claude" }],
  defaultProfileId: "shared-profile/claude/planner",
  aliases: {},
};
const snapshot = {
  version: 1,
  revision: 4,
  sources: {},
  providers: {},
  profileLibrary: library,
};

function reply(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe("profile library requests", () => {
  it("reads with the library header and returns the list", async () => {
    const fetcher = reply(200, snapshot);
    const result = await requestProfileLibrary(undefined, fetcher);
    expect(result.profileLibrary?.defaultProfileId).toBe("shared-profile/claude/planner");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/installation/owner/profiles/read");
    expect((init.headers as Record<string, string>)[PROFILE_LIBRARY_HEADER]).toBe("1");
  });

  it("saves with a PUT carrying the expected revision", async () => {
    const fetcher = reply(200, { ...snapshot, revision: 5 });
    await requestProfileLibrary({ expectedRevision: 4, library }, fetcher);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/installation/owner/profiles/library");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ expectedRevision: 4, library });
  });

  it("reports a save made elsewhere in between as a change, not a failure", async () => {
    await expect(
      requestProfileLibrary({ expectedRevision: 3, library }, reply(409, { error: "x" })),
    ).rejects.toBeInstanceOf(ProfileLibraryChanged);
  });

  it("names the profile the coordinator refused", async () => {
    const error = await requestProfileLibrary(
      { expectedRevision: 4, library },
      reply(400, { error: "Older readers could not launch it.", profileId: "p1" }),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProfileLibraryRefused);
    expect((error as ProfileLibraryRefused).profileId).toBe("p1");
  });

  it("asks to unlock when the owner session expired", async () => {
    await expect(requestProfileLibrary(undefined, reply(401, {}))).rejects.toBeInstanceOf(
      OwnerAccessExpired,
    );
  });
});

describe("the save contract with the coordinator (S6)", () => {
  it("says changed elsewhere for a 409 and shows a sharing refusal's sentence as is", async () => {
    const save = { expectedRevision: 4, library };
    await expect(
      requestProfileLibrary(save, reply(409, { error: "Revision 3 is stale" })),
    ).rejects.toBeInstanceOf(ProfileLibraryChanged);
    const sentence = "Update every environment before changing a worker team.";
    const refused = requestProfileLibrary(
      save,
      reply(400, { error: sentence, code: "profile_sharing_refused" }),
    );
    await expect(refused).rejects.toBeInstanceOf(ProfileLibraryRefused);
    await expect(refused).rejects.toThrow(sentence);
  });
});
