import { expect, it } from "vitest";
import { createSidebarStructureMemory } from "./sidebar-structure-memory";

it("persists a live answer that arrives during hydration and keeps other saved answers", async () => {
  let finishRead: (value: string) => void = () => {
    throw new Error("Storage was not read");
  };
  const reading = new Promise<string>((resolve) => {
    finishRead = resolve;
  });
  const writes: string[] = [];
  const { store, recordAnswer, hydrated } = createSidebarStructureMemory({
    getItem: () => reading,
    setItem: (_key, value) => {
      writes.push(value);
    },
    removeItem: () => undefined,
  });

  const recorded = recordAnswer("host-a", { kind: "answered", features: { threadFolders: true } });
  finishRead(
    JSON.stringify({ state: { memory: { "host-a": false, "host-b": true } }, version: 1 }),
  );
  await recorded;
  await hydrated;

  const state = { memory: { "host-a": true, "host-b": true }, authorityId: "host-a" };
  expect(store.getState()).toEqual(state);
  expect(writes).toEqual([JSON.stringify({ state, version: 1 })]);
});

it("retries a failed capability save when the same Host answers again", async () => {
  const writes: string[] = [];
  const unavailable = new Error("Storage unavailable");
  let writable = false;
  const { hydrated, recordAnswer } = createSidebarStructureMemory({
    getItem: () => null,
    setItem: async (_key, value) => {
      if (!writable) throw unavailable;
      writes.push(value);
    },
    removeItem: () => undefined,
  });
  await hydrated;
  const answer = { kind: "answered", features: { threadFolders: true } } as const;
  await expect(recordAnswer("host-a", answer)).rejects.toBe(unavailable);

  writable = true;
  await recordAnswer("host-a", answer);
  await recordAnswer("host-a", answer);

  expect(writes).toEqual([
    JSON.stringify({ state: { memory: { "host-a": true }, authorityId: "host-a" }, version: 1 }),
  ]);
});
