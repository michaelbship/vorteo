import { z } from "zod";

export const miraCampaignRefSchema = z.string().regex(/^[a-z0-9-]{1,24}$/);

const countSchema = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER));

const totalsSchema = z.array(z.object({ joins: countSchema, maxWeight: countSchema })).max(1);
const playerLimit = 10_000;
const playerRowsSchema = z
  .array(
    z.object({
      aid: z.string().regex(/^[0-9a-f]{32}$/),
      joins: countSchema,
      maxWeight: countSchema,
    }),
  )
  .max(playerLimit);

interface MiraCampaignOptions {
  campaignRef: string;
  now: Date;
  query: (sql: string) => Promise<unknown>;
}

/** Read accepted production room joins from UTC midnight through the sample cutoff. */
export async function collectMiraCampaign({ campaignRef, now, query }: MiraCampaignOptions) {
  const ref = miraCampaignRefSchema.parse(campaignRef);
  const iso = now.toISOString();
  const midnight = iso.slice(0, 10) + " 00:00:00";
  const cutoff = iso.slice(0, 19).replace("T", " ");
  const where = `WHERE blob1 = 'session_start' AND blob2 = 'production' AND blob16 = '${ref}'
    AND timestamp >= toDateTime('${midnight}') AND timestamp < toDateTime('${cutoff}')`;
  // Grouping distinguishes a successful empty result from a malformed aggregate row.
  const [totals] = totalsSchema.parse(
    await query(`
      SELECT SUM(_sample_interval) AS joins, MAX(_sample_interval) AS maxWeight
      FROM mira_events
      ${where}
      GROUP BY blob16
      FORMAT JSON
    `),
  );
  const values: Record<string, number> = { [`miraCampaignJoins:${ref}`]: totals?.joins ?? 0 };
  const playersKey = `miraCampaignPlayers:${ref}`;
  if (!totals) {
    values[playersKey] = 0;
    return { values, unavailable: [] };
  }

  const unavailable = { values, unavailable: ["Mira campaign player count has incomplete data."] };
  if (totals.maxWeight !== 1) return unavailable;

  try {
    const rows = playerRowsSchema.parse(
      await query(`
        SELECT blob10 AS aid, COUNT() AS joins, MAX(_sample_interval) AS maxWeight
        FROM mira_events
        ${where}
        GROUP BY blob10
        LIMIT ${playerLimit}
        FORMAT JSON
      `),
    );
    // Reconcile both reads in case the provider sampled, truncated, or ingested rows between them.
    const ids = new Set(rows.map((row) => row.aid));
    const rowCount = rows.reduce((sum, row) => sum + row.joins, 0);
    const complete =
      rows.length < playerLimit &&
      ids.size === rows.length &&
      rowCount === totals.joins &&
      rows.every((row) => row.maxWeight === 1 && row.joins > 0);
    if (!complete) return unavailable;
    values[playersKey] = ids.size;
    return { values, unavailable: [] };
  } catch {
    return unavailable;
  }
}
