import { expect, test } from "vitest";
import { collectMiraCampaign } from "./dashboard-mira-campaign.js";

const campaignRef = "mira-launch-email";
const now = new Date("2026-12-01T17:04:05.250-08:00");

test("counts weighted accepted production joins for the exact campaign and UTC sample window", async () => {
  const metric = await collectMiraCampaign({
    campaignRef,
    now,
    async query(sql) {
      if (sql.includes("GROUP BY blob10")) {
        expect(sql).toContain("LIMIT 10000");
        return [
          { aid: "a".repeat(32), joins: "5", maxWeight: 1 },
          { aid: "b".repeat(32), joins: 2, maxWeight: 1 },
        ];
      }
      expect(sql.replace(/\s+/g, " ").trim()).toBe(
        "SELECT SUM(_sample_interval) AS joins, MAX(_sample_interval) AS maxWeight FROM mira_events " +
          "WHERE blob1 = 'session_start' AND blob2 = 'production' AND blob16 = 'mira-launch-email' " +
          "AND timestamp >= toDateTime('2026-12-02 00:00:00') AND timestamp < toDateTime('2026-12-02 01:04:05') " +
          "GROUP BY blob16 FORMAT JSON",
      );
      return [{ joins: "7", maxWeight: "1" }];
    },
  });
  expect(metric).toEqual({
    values: {
      "miraCampaignJoins:mira-launch-email": 7,
      "miraCampaignPlayers:mira-launch-email": 2,
    },
    unavailable: [],
  });
});

test("returns zero for a successful empty result and refuses malformed provider data", async () => {
  await expect(collectMiraCampaign({ campaignRef, now, query: async () => [] })).resolves.toEqual({
    values: {
      "miraCampaignJoins:mira-launch-email": 0,
      "miraCampaignPlayers:mira-launch-email": 0,
    },
    unavailable: [],
  });
  await expect(
    collectMiraCampaign({ campaignRef, now, query: async () => [{ joins: null }] }),
  ).rejects.toThrow();
});

test("refuses an invalid campaign tag before reaching the query adapter", async () => {
  const queries: string[] = [];
  await expect(
    collectMiraCampaign({
      campaignRef: "x' OR 1=1",
      now,
      async query(sql) {
        queries.push(sql);
        return [];
      },
    }),
  ).rejects.toThrow();
  expect(queries).toEqual([]);
});

test.each([
  { maxWeight: 2, playerRows: [] },
  { maxWeight: 1, playerRows: [{ aid: "a".repeat(32), joins: 1, maxWeight: 1 }] },
  { maxWeight: 1, playerRows: [{ aid: "", joins: 2, maxWeight: 1 }] },
])(
  "retains joins and omits players when the anonymous ID count is incomplete",
  async ({ maxWeight, playerRows }) => {
    const result = await collectMiraCampaign({
      campaignRef,
      now,
      query: async (sql) =>
        sql.includes("GROUP BY blob10") ? playerRows : [{ joins: 2, maxWeight }],
    });
    expect(result).toEqual({
      values: { "miraCampaignJoins:mira-launch-email": 2 },
      unavailable: ["Mira campaign player count has incomplete data."],
    });
  },
);
