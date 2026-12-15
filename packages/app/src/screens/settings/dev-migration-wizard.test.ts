import { describe, expect, it } from "vitest";
import {
  canSkipDataMigration,
  formatMigrationBytes,
  initialStepFor,
  inventoryFileCount,
} from "./dev-migration-model";

describe("DevMigrationWizard model", () => {
  it("formats migration byte sizes clearly", () => {
    expect(formatMigrationBytes(512)).toBe("512 B");
    expect(formatMigrationBytes(2048)).toBe("2.0 KiB");
    expect(formatMigrationBytes(5 * 1024 * 1024)).toBe("5.0 MiB");
  });

  it("only allows skipping data migration when the inventory is readable and empty", () => {
    const empty = {
      sourceKind: "bind-mount" as const,
      conversations: 0,
      newConversations: 0,
      alreadyOnHostConversations: 0,
      journals: 0,
      requests: 0,
      uploads: 0,
      creations: 0,
      projects: 0,
      schedules: 0,
      providerFiles: 0,
      totalBytes: 0,
      symlinksSkipped: 0,
      unreadableEntries: 0,
      unreadablePaths: [],
      nonInertSkipped: 0,
    };
    expect(inventoryFileCount(empty)).toBe(0);
    expect(canSkipDataMigration(empty)).toBe(true);
    expect(canSkipDataMigration({ ...empty, projects: 1, totalBytes: 842 })).toBe(false);
    expect(canSkipDataMigration({ ...empty, sourceKind: "unavailable" })).toBe(false);
    expect(canSkipDataMigration({ ...empty, unreadableEntries: 1 })).toBe(false);
    expect(canSkipDataMigration(undefined)).toBe(false);
  });

  it("starts at inspect for active or ignored Dev environments before data move", () => {
    expect(initialStepFor(null)).toBe("inspect");
    expect(initialStepFor({ state: "active", revision: "r1" })).toBe("inspect");
    expect(
      initialStepFor({ state: "ignored", revision: "r1", migration: { stage: "inspected" } }),
    ).toBe("inspect");
  });

  it("resumes directly at container disposition once data migration has completed or removal is pending", () => {
    expect(
      initialStepFor({
        state: "active",
        revision: "r2",
        migration: { stage: "migrated" },
      }),
    ).toBe("dispose");
    expect(
      initialStepFor({
        state: "removing",
        revision: "r2b",
        detail: "Stop the Dev container in Docker and retry.",
      }),
    ).toBe("dispose");
  });

  it("lands on done once the legacy Dev container is removed or converted to an Execution Node", () => {
    expect(initialStepFor({ state: "removed", revision: "r3" })).toBe("done");
    expect(
      initialStepFor({
        state: "converted",
        revision: "r4",
        migration: { stage: "converted" },
      }),
    ).toBe("done");
  });
});
