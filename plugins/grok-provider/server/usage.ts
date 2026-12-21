import { inputSchema, type UsageInput } from "../shared/input.js";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  toneFromUsedPct,
  hashAccountKey,
  isSwitchedOff,
  type UsageSourceRegistration,
  usedPctOf,
  unavailable,
  type UsageAccount,
  windowFromUsedPct,
  type UsageReport,
  type UsageWindow,
  type UsageBalance,
} from "@getpaseo/plugin/server/usage";

const ApiNumberSchema = z.coerce.number().finite();
const ApiOptionalStringSchema = z.preprocess(
  (value) => (value == null ? undefined : value),
  z.coerce.string().optional(),
);

const GrokUsageResponseSchema = z.object({
  config: z
    .object({
      monthlyLimit: z
        .object({
          val: ApiNumberSchema.optional(),
        })
        .nullish(),
      used: z
        .object({
          val: ApiNumberSchema.optional(),
        })
        .nullish(),
      creditUsagePercent: ApiNumberSchema.optional(),
      currentPeriod: z
        .object({
          type: ApiOptionalStringSchema,
          end: ApiOptionalStringSchema,
        })
        .nullish(),
    })
    .nullish(),
  usage: z
    .object({
      creditUsage: ApiNumberSchema.optional(),
    })
    .nullish(),
});

/** Resolve a Grok CLI token from ~/.grok/auth.json (legacy or current nested shape). */
export function extractGrokTokenFromAuth(auth: unknown): string | null {
  if (auth == null || typeof auth !== "object" || Array.isArray(auth)) return null;
  const record = auth as Record<string, unknown>;

  const topLevel = record["access_token"];
  if (typeof topLevel === "string" && topLevel.trim().length > 0) {
    return topLevel;
  }

  const entries = Object.entries(record);
  const preferred = entries.filter(([key]) => key.startsWith("https://auth.x.ai::"));
  const candidates = preferred.length > 0 ? preferred : entries;

  for (const [, value] of candidates) {
    if (value == null || typeof value !== "object" || Array.isArray(value)) continue;
    const nestedKey = (value as Record<string, unknown>)["key"];
    if (typeof nestedKey === "string" && nestedKey.trim().length > 0) {
      return nestedKey;
    }
  }

  return null;
}

function grokCreditBalance(response: z.infer<typeof GrokUsageResponseSchema>): UsageBalance | null {
  const limit = response.config?.monthlyLimit?.val ?? null;
  const used = response.config?.used?.val ?? response.usage?.creditUsage ?? null;
  if (limit === null && used === null) return null;
  return {
    // Only the named monthly allowance establishes a monthly credit bucket.
    id: limit === null ? "credits" : "monthly_credits",
    label: limit === null ? "Credits" : "Monthly credits",
    used,
    remaining: limit !== null && used !== null ? Math.max(0, limit - used) : null,
    limit,
    unit: "credits",
    tone: toneFromUsedPct(usedPctOf(used, limit)),
  };
}

function grokUsageWindow(response: z.infer<typeof GrokUsageResponseSchema>): UsageWindow | null {
  const percent = response.config?.creditUsagePercent;
  if (typeof percent !== "number") return null;
  const period = response.config?.currentPeriod;
  const names = {
    USAGE_PERIOD_TYPE_WEEKLY: { id: "weekly", label: "Weekly", shortLabel: "wk" },
    USAGE_PERIOD_TYPE_MONTHLY: { id: "monthly", label: "Monthly", shortLabel: "mo" },
  };
  // An absent or unfamiliar enum does not establish a monthly duration.
  const name = names[period?.type as keyof typeof names] ?? {
    id: `period:${period?.type || "unknown"}`,
    label: period?.type || "Current period",
    shortLabel: "",
  };
  return windowFromUsedPct({
    ...name,
    utilizationPct: percent,
    resetsAt: period?.end ?? null,
    tone: toneFromUsedPct(percent),
  });
}

export async function fetchUsage(
  input: UsageInput,
  fetchApi: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<UsageReport> {
  const token = await readToken(input, env);
  if (!token) throw new Error("Grok login store no longer exists");

  // The Grok CLI's /usage uses ?format=credits; without it, unified-billing accounts
  // get a zeroed legacy monthly shape (monthlyLimit.val 0) instead of real usage.
  const res = await fetchApi("https://cli-chat-proxy.grok.com/v1/billing?format=credits", {
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      "X-XAI-Token-Auth": "xai-grok-cli",
      Accept: "application/json",
    },
  });

  if (res.status === 401 || res.status === 403)
    return unavailable({ kind: "rejected", status: res.status });
  if (!res.ok) throw new Error(`Grok usage API returned ${res.status}`);

  const resp = GrokUsageResponseSchema.parse(await res.json());
  const balance = grokCreditBalance(resp);
  const window = grokUsageWindow(resp);

  return {
    status: "available",
    planLabel: undefined,
    windows: window ? [window] : [],
    balances: balance ? [balance] : [],
    details: [],
  };
}

async function readToken(input: UsageInput, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (input.store === "env") return env[input.locator]?.trim();
  try {
    return (
      extractGrokTokenFromAuth(JSON.parse(await fs.readFile(input.locator, "utf8"))) ?? undefined
    );
  } catch {
    return undefined;
  }
}

function home(env: NodeJS.ProcessEnv) {
  return resolve(env.GROK_HOME || join(env.HOME || homedir(), ".grok"));
}

function accountKey(env: NodeJS.ProcessEnv) {
  return env.GROK_HOME || home(env) !== resolve(homedir(), ".grok")
    ? hashAccountKey(home(env))
    : "default";
}

export async function discover(env: NodeJS.ProcessEnv = process.env): Promise<UsageAccount[]> {
  const key = accountKey(env);
  for (const locator of ["GROK_API_KEY", "GROK_TOKEN"]) {
    if (env[locator]?.trim()) return [{ key, input: { store: "env", locator } }];
  }
  const input = { store: "file", locator: join(home(env), "auth.json") } as const;
  return (await readToken(input, env)) ? [{ key, input }] : [];
}

export class GrokUsage {
  private readonly homes = new Map<string, NodeJS.ProcessEnv>();

  remember({ env }: { env: NodeJS.ProcessEnv }) {
    const { HOME, GROK_HOME, GROK_API_KEY, GROK_TOKEN } = env;
    this.homes.set(accountKey(env), { HOME, GROK_HOME, GROK_API_KEY, GROK_TOKEN });
  }

  private async scoped(env: NodeJS.ProcessEnv) {
    const accounts = await discover(env);
    for (const account of accounts) {
      const input = inputSchema.parse(account.input);
      // A launch override may not exist in the plugin process. Keep its value out of RPC data.
      if (input.store === "env")
        account.input = { ...input, locator: account.key + ":" + input.locator };
    }
    return accounts;
  }

  registration(): UsageSourceRegistration {
    return {
      id: "grok",
      label: "Grok",
      icon: "icon.svg",
      input: inputSchema,
      discover: async (scope) => {
        if (scope.kind === "session") {
          if (scope.provider !== "grok") return [];
          this.remember(scope);
          return this.scoped(scope.env);
        }
        if (isSwitchedOff(scope, "grok")) {
          // A switched-off Grok keeps no remembered home or key.
          this.homes.clear();
          return [];
        }
        const accounts = await discover();
        for (const [key, env] of this.homes) {
          if (accounts.some((account) => account.key === key)) continue;
          const found = await this.scoped(env);
          // Signed out, or its home is gone: forget it until a launch remembers it again.
          if (found.length === 0) this.homes.delete(key);
          accounts.push(...found);
        }
        return accounts;
      },
      fetch: async (raw) => {
        const input = inputSchema.parse(raw);
        if (input.store === "file") return fetchUsage(input);
        const match = /^(?:([\w.-]+):)?(GROK_API_KEY|GROK_TOKEN)$/.exec(input.locator);
        if (!match) throw new Error("Invalid Grok login locator");
        const env = match[1] ? this.homes.get(match[1]) : process.env;
        if (!env) throw new Error("Grok login store no longer exists");
        return fetchUsage({ store: "env", locator: match[2] }, fetch, env);
      },
    };
  }
}
