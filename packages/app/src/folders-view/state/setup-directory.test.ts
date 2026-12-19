import { expect, it } from "vitest";
import { isSetupAuthorityCurrent, refreshSetupDirectories } from "./setup-directory";

it("waits for the live directory and discards results from a previous connection", async () => {
  const initial = new Map([["host-a", "connection-1"]]);
  let current = initial;
  let finish: (() => void) | undefined;
  const pending = refreshSetupDirectories(
    initial,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    () => current,
  );
  current = new Map([["host-a", "connection-2"]]);
  finish?.();
  await expect(pending).resolves.toBe(false);
});

it("never commits an old setup pass to a replacement sidebar Host", () => {
  expect(isSetupAuthorityCurrent("host-a", { serverId: "host-b", hostSnapshotApplied: true })).toBe(
    false,
  );
  expect(isSetupAuthorityCurrent("host-b", { serverId: "host-b", hostSnapshotApplied: true })).toBe(
    true,
  );
});
