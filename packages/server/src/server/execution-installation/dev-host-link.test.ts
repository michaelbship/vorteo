import { expect, test } from "vitest";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectedHosts } from "../connected-hosts/index.js";

test("retired installation links stay off the network and survive unrelated registry writes", async () => {
  const home = await mkdtemp(join(tmpdir(), "legacy-host-"));
  const file = join(home, "hosts.json");
  const key = "vorteo-installation-dev";
  const other = {
    registrationId: "hst_other",
    serverId: null,
    label: "Another producer",
    source: { id: "plugin:other", key: key },
    metadata: {},
    enabled: false,
    status: "disabled",
    targetDescription: "ws://example",
    lastOnlineAt: null,
    nextRetryAt: null,
    error: null,
    connection: "ws://example/ws",
  };
  const old = {
    ...other,
    registrationId: "hst_retired",
    enabled: true,
    source: { id: "owner", key },
  };
  await writeFile(file, JSON.stringify([old, other]));
  const registry = new ConnectedHosts(home, { serverId: "srv_test", label: "Host" });
  try {
    expect((await registry.list()).hosts.map((row) => row.registrationId)).toEqual([
      other.registrationId,
    ]);
    await expect(
      registry.add(
        { connection: old.connection, sourceKey: key },
        { sourceId: "owner", manageSources: false },
      ),
    ).rejects.toMatchObject({ code: "source_conflict" });
    await registry.remove(other.registrationId, { sourceId: "plugin:other", manageSources: false });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual([old]);
  } finally {
    await registry.close();
    await rm(home, { recursive: true, force: true });
  }
});
