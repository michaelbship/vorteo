import { describe, expect, it } from "vitest";
import { formatMigrationBytes, initialStepFor } from "./dev-migration-model";

describe("DevMigrationWizard model", () => {
  it("formats migration byte sizes clearly", () => {
    expect(formatMigrationBytes(512)).toBe("512 B");
    expect(formatMigrationBytes(2048)).toBe("2.0 KiB");
    expect(formatMigrationBytes(5 * 1024 * 1024)).toBe("5.0 MiB");
  });

  it("starts at inspect for active or ignored Dev environments before data move", () => {
    expect(initialStepFor(null)).toBe("inspect");
    expect(initialStepFor({ state: "active", revision: "r1" })).toBe("inspect");
    expect(
      initialStepFor({ state: "ignored", revision: "r1", migration: { stage: "inspected" } }),
    ).toBe("inspect");
  });

  it("resumes directly at container disposition once data migration has completed", () => {
    expect(
      initialStepFor({
        state: "active",
        revision: "r2",
        migration: { stage: "migrated" },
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
