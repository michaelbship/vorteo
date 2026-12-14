import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { createNewsletterAudienceCollector } from "./dashboard-newsletter-audience.js";

function subscriber(id: string, eligible = true) {
  return {
    id,
    eligible,
    attributes: { INTERESTS: "mira, freed, MIRA, unconfigured", SOURCES: "site.test, SITE.test" },
  };
}

async function homeForTest() {
  const home = await mkdtemp(path.join(os.tmpdir(), "newsletter-audience-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  return home;
}

function scan(
  collector: ReturnType<typeof createNewsletterAudienceCollector>,
  at: string,
  contacts: ReturnType<typeof subscriber>[],
  fail = false,
) {
  return collector.collect({
    provider: {
      id: "brevo",
      async *listSubscribers(listId) {
        expect(listId).toBe("2");
        yield* contacts;
        if (fail) throw new Error("incomplete page");
      },
    },
    listId: "2",
    now: new Date(at),
    interestNames: ["mira", "freed"],
    sourceNames: ["site.test"],
  });
}

test("keeps eligible audience counts separate from first-observed additions and recognizes returning contacts after restart", async () => {
  const paseoHome = await homeForTest();
  let collector = createNewsletterAudienceCollector({ paseoHome });
  const baseline = subscriber("fixture-baseline");
  const blocked = subscriber("fixture-blocked", false);
  const fresh = subscriber("fixture-fresh");
  const first = await scan(collector, "2026-12-01T23:30:00Z", [baseline, blocked]);
  expect(first).toEqual({
    audience: {
      provider: "brevo",
      listId: "2",
      observedAt: "2026-12-01T23:30:00.000Z",
      eligible: 1,
      interests: { mira: 1, freed: 1 },
      sources: { "site.test": 1 },
    },
    growth: [{ provider: "brevo", listId: "2", day: "2026-12-01", eligible: 1 }],
  });
  const second = await scan(collector, "2026-12-02T00:30:00Z", [fresh]);
  expect(second.growth).toEqual([
    {
      provider: "brevo",
      listId: "2",
      day: "2026-12-02",
      eligible: 1,
      firstObservedAdditions: 1,
      firstObservedByInterest: { mira: 1, freed: 1 },
      basis: "first-observed-eligible-additions",
    },
  ]);
  collector = createNewsletterAudienceCollector({ paseoHome });
  const returning = [fresh, baseline, subscriber(blocked.id)];
  expect((await scan(collector, "2026-12-02T01:30:00Z", returning)).growth).toMatchObject([
    { eligible: 3, firstObservedAdditions: 1, firstObservedByInterest: { mira: 1, freed: 1 } },
  ]);

  const directory = path.join(paseoHome, "dashboard", "newsletter-membership");
  const file = (await readdir(directory)).find((name) => name.endsWith(".json"))!;
  const persisted = path.join(directory, file);
  const contents = await readFile(persisted, "utf8");
  expect(contents).not.toContain("fixture-");
  if (process.platform !== "win32") expect((await stat(persisted)).mode & 0o777).toBe(0o600);
});

test("a failed traversal leaves the last complete state intact and a long gap becomes a baseline", async () => {
  const paseoHome = await homeForTest();
  const collector = createNewsletterAudienceCollector({ paseoHome });
  const existing = subscriber("fixture-existing");
  const failed = subscriber("fixture-failed");
  await expect(scan(collector, "2026-12-01T20:00:00Z", [failed], true)).rejects.toThrow(
    "incomplete page",
  );
  expect((await scan(collector, "2026-12-01T20:30:00Z", [existing])).growth[0]).not.toHaveProperty(
    "firstObservedAdditions",
  );
  await expect(scan(collector, "2026-12-01T21:00:00Z", [existing, failed], true)).rejects.toThrow(
    "incomplete page",
  );
  expect(
    (await scan(collector, "2026-12-01T21:30:00Z", [existing, failed])).growth[0],
  ).toMatchObject({
    eligible: 2,
    firstObservedAdditions: 1,
  });
  const gapMember = subscriber("fixture-gap");
  const recovered = await scan(collector, "2026-12-02T01:00:00Z", [existing, failed, gapMember]);
  expect(recovered.growth[0]).not.toHaveProperty("firstObservedAdditions");
  const next = await scan(collector, "2026-12-02T02:00:00Z", [existing, failed, gapMember]);
  expect(next.growth[0]).toMatchObject({ eligible: 3, firstObservedAdditions: 0 });
});
