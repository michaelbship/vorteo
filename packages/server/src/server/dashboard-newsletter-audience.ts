import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

interface NewsletterSubscriber {
  id: string;
  eligible: boolean;
  attributes: Record<string, unknown>;
}

interface NewsletterAudienceProvider {
  id: string;
  listSubscribers(listId: string): AsyncIterable<NewsletterSubscriber>;
}

export interface NewsletterAudienceOptions {
  provider: NewsletterAudienceProvider;
  listId: string;
  now: Date;
  interestNames?: readonly string[];
  sourceNames?: readonly string[];
  signal?: AbortSignal;
}

interface ObservedAdditions {
  count: number;
  interests: Record<string, number>;
}

export interface AudienceGrowthDay {
  provider: string;
  listId: string;
  day: string;
  eligible: number;
  firstObservedAdditions?: number;
  firstObservedByInterest?: Record<string, number>;
  basis?: string;
}

const countSchema = z.number().int().nonnegative();
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const stateSchema = z.object({
  lastAt: z.string().datetime(),
  seen: z.array(hashSchema),
  additions: z
    .object({ count: countSchema, interests: z.record(z.string(), countSchema) })
    .optional(),
});
const observationGapMs = 2 * 3_600_000;
const labelPattern = /^[a-z0-9][a-z0-9.-]{0,119}$/;

function allowedLabels(names: readonly string[] = []): Map<string, number> {
  const allowed = new Map<string, number>();
  for (const name of names) {
    const label = name.trim().toLowerCase();
    if (labelPattern.test(label)) allowed.set(label, 0);
  }
  return allowed;
}

function contactLabels(attribute: unknown, allowed: ReadonlyMap<string, number>): Set<string> {
  if (typeof attribute !== "string") return new Set();
  return new Set(
    attribute
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter((value) => allowed.has(value)),
  );
}

function increment(counts: Map<string, number>, labels: ReadonlySet<string>) {
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
}

async function readOptional(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

async function writePrivateFile(file: string, data: string | Buffer) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, data, { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

interface MembershipScan {
  scope: string;
  key: Buffer;
  seen: ReadonlySet<string>;
  continuous: boolean;
  priorAdditions: ObservedAdditions | undefined;
}

async function readAudience(options: NewsletterAudienceOptions, membership: MembershipScan) {
  const { provider, listId, signal } = options;
  const { scope, key, seen, continuous, priorAdditions } = membership;
  const observed = new Set<string>();
  const interests = allowedLabels(options.interestNames);
  const sources = allowedLabels(options.sourceNames);
  const dailyInterests = allowedLabels(options.interestNames);
  const priorInterests = new Map(Object.entries(priorAdditions?.interests ?? {}));
  for (const label of dailyInterests.keys()) {
    dailyInterests.set(label, priorInterests.get(label) ?? 0);
  }
  let eligible = 0;
  let firstObserved = priorAdditions?.count ?? 0;
  for await (const contact of provider.listSubscribers(listId)) {
    signal?.throwIfAborted();
    const member = createHmac("sha256", key)
      .update(JSON.stringify([scope, contact.id]))
      .digest("hex");
    if (observed.has(member))
      throw new Error("Newsletter membership scan contained a duplicate contact");
    observed.add(member);
    if (!contact.eligible) continue;
    eligible++;
    const labels = contactLabels(contact.attributes.INTERESTS, interests);
    increment(interests, labels);
    increment(sources, contactLabels(contact.attributes.SOURCES, sources));
    if (continuous && !seen.has(member)) {
      firstObserved++;
      increment(dailyInterests, labels);
    }
  }
  return { eligible, interests, sources, observed, firstObserved, dailyInterests };
}

/** Instantiate once per daemon so full scans and private membership writes are serialized. */
export function createNewsletterAudienceCollector({ paseoHome }: { paseoHome: string }) {
  const directory = path.join(paseoHome, "dashboard", "newsletter-membership");
  let pending: Promise<unknown> = Promise.resolve();

  async function collect(options: NewsletterAudienceOptions) {
    const { provider, listId, now, signal } = options;
    signal?.throwIfAborted();
    const observedAt = now.toISOString();
    const day = observedAt.slice(0, 10);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const scope = JSON.stringify([provider.id, listId]);
    const name = createHash("sha256").update(scope).digest("hex");
    const file = path.join(directory, name + ".json");
    const keyFile = path.join(directory, name + ".key");
    const [storedKey, storedState] = await Promise.all([readOptional(keyFile), readOptional(file)]);
    const key = storedKey ?? randomBytes(32);
    if (key.length !== 32 || (storedState && !storedKey)) {
      throw new Error("Newsletter membership state lost its local key");
    }
    const previous = storedState && stateSchema.parse(JSON.parse(storedState.toString("utf8")));
    const elapsed = previous ? now.getTime() - Date.parse(previous.lastAt) : Infinity;
    if (elapsed <= 0) throw new Error("Newsletter observation time did not advance");
    const continuous = elapsed <= observationGapMs;
    const seen = new Set(previous?.seen);
    const priorAdditions = previous?.lastAt.startsWith(day) ? previous.additions : undefined;
    const { eligible, interests, sources, observed, firstObserved, dailyInterests } =
      await readAudience(options, { scope, key, seen, continuous, priorAdditions });

    signal?.throwIfAborted();
    const daily: AudienceGrowthDay = { provider: provider.id, listId, day, eligible };
    const hasObservedAdditions = continuous || priorAdditions !== undefined;
    let additions: ObservedAdditions | undefined;
    if (hasObservedAdditions) {
      additions = { count: firstObserved, interests: Object.fromEntries(dailyInterests) };
      daily.firstObservedAdditions = additions.count;
      daily.firstObservedByInterest = additions.interests;
      daily.basis = "first-observed-eligible-additions";
    }
    for (const member of observed) seen.add(member);
    if (!storedKey) await writePrivateFile(keyFile, key);
    signal?.throwIfAborted();
    await writePrivateFile(
      file,
      JSON.stringify({ lastAt: observedAt, seen: [...seen], additions }),
    );
    const audience = {
      provider: provider.id,
      listId,
      observedAt,
      eligible,
      interests: Object.fromEntries(interests),
      sources: Object.fromEntries(sources),
    };
    return { audience, growth: [daily] };
  }

  return {
    collect(options: NewsletterAudienceOptions) {
      const result = pending.then(() => collect(options));
      pending = result.catch(() => undefined);
      return result;
    },
  };
}
