import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { createAppliedSeqStore } from "./applied-store.js";
import { sessionHostPaths } from "./host-files.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

test("applied records are private, ordered per agent and listed back by agent id", async () => {
  const home = mkdtempSync(join(tmpdir(), "applied-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const paths = sessionHostPaths(home);
  const store = createAppliedSeqStore(paths);
  const agentId = "agent/../with odd characters";
  await Promise.all([
    store.write(agentId, { hostId: "host-1", lastAppliedSeq: 3 }),
    store.write(agentId, { hostId: "host-1", lastAppliedSeq: 9 }),
  ]);
  await store.write("agent-2", { hostId: "host-1", lastAppliedSeq: 1 });
  expect(await store.read(agentId)).toEqual({ hostId: "host-1", lastAppliedSeq: 9 });
  expect(statSync(join(paths.directory, "applied")).mode & 0o777).toBe(0o700);
  const listed = await store.list();
  expect([...listed.keys()].sort()).toEqual(["agent-2", agentId].sort());
  for (const file of ["applied"])
    expect(statSync(join(paths.directory, file)).isDirectory()).toBe(true);
  await store.remove(agentId);
  expect(await store.read(agentId)).toBeNull();
  expect([...(await store.list()).keys()]).toEqual(["agent-2"]);
});

test("owner accounts stay until their session is gone, and never touch applied records", async () => {
  const home = mkdtempSync(join(tmpdir(), "applied-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const paths = sessionHostPaths(home);
  const store = createAppliedSeqStore(paths);
  await store.write("agent-1", { hostId: "host-1", lastAppliedSeq: 4 });
  // Account B's open was cut short; A opens next while B's may still be in flight.
  await store.addOwner("agent-1", "host-1", "account-b");
  await store.addOwner("agent-1", "host-1", "account-a");
  expect(await store.readOwner("agent-1")).toEqual({
    hostId: "host-1",
    accounts: ["account-b", "account-a"],
  });
  expect(statSync(join(paths.directory, "owners")).mode & 0o777).toBe(0o700);
  // Closing A's session leaves B's unresolved open on record.
  await store.removeOwner("agent-1", { hostId: "host-1", accounts: ["account-a"] });
  expect(await store.readOwner("agent-1")).toEqual({ hostId: "host-1", accounts: ["account-b"] });
  // A removal for an earlier host run leaves this host's record alone.
  await store.removeOwner("agent-1", { hostId: "host-0", accounts: ["account-b"] });
  expect((await store.readOwner("agent-1"))?.accounts).toEqual(["account-b"]);
  // A successful open settles ownership; a new host run starts a new record.
  await store.confirmOwner("agent-1", "host-1", "account-a");
  expect((await store.readOwner("agent-1"))?.accounts).toEqual(["account-a"]);
  await store.addOwner("agent-1", "host-2", "account-c");
  expect(await store.readOwner("agent-1")).toEqual({ hostId: "host-2", accounts: ["account-c"] });
  expect([...(await store.listOwners()).keys()]).toEqual(["agent-1"]);
  await store.removeOwner("agent-1", { hostId: "host-2", accounts: ["account-c"] });
  expect(await store.readOwner("agent-1")).toBeNull();
  expect(await store.read("agent-1")).toEqual({ hostId: "host-1", lastAppliedSeq: 4 });
});
