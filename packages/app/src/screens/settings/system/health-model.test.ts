import { describe, expect, it } from "vitest";
import { systemAttentionSummary, type SystemHealthItem } from "./health-model";

function item(
  overrides: Partial<SystemHealthItem> & Pick<SystemHealthItem, "id">,
): SystemHealthItem {
  return { label: overrides.id, status: "", count: 1, pane: "system.overview", ...overrides };
}

const waitingJobs = { recovery: 0, preparing: 0, waiting: 1, failed: 0 };

// The System button may only look calm when every item is a decision waiting for the owner.
describe("systemAttentionSummary", () => {
  it("shows nothing at zero", () => {
    expect(systemAttentionSummary([], 0)).toMatchObject({ count: 0, fault: false });
  });

  it("is calm for a waiting update, a restart and an instruction to approve", () => {
    const summary = systemAttentionSummary(
      [
        item({ id: "upgrades", label: "1 Vorteo update", status: "1 waiting for approval" }),
        item({ id: "restarts", jobCounts: waitingJobs }),
        item({ id: "instructions", jobCounts: waitingJobs }),
      ],
      0,
    );
    expect(summary).toMatchObject({ count: 3, fault: false, title: "System" });
  });

  it.each([
    ["a failed job", item({ id: "restarts", jobCounts: { ...waitingJobs, failed: 1 } })],
    ["a job in recovery", item({ id: "upgrades", jobCounts: { ...waitingJobs, recovery: 1 } })],
    ["a failed update", item({ id: "upgrades", failed: true })],
    ["an item kind it does not know", item({ id: "something-new" })],
  ])("needs attention for %s", (_label, faulty) => {
    expect(systemAttentionSummary([faulty], 0)).toMatchObject({
      fault: true,
      title: "System needs attention",
    });
  });

  it("needs attention for rows the Health list published that it does not name", () => {
    expect(systemAttentionSummary([], 1)).toMatchObject({ count: 1, fault: true });
  });
});
