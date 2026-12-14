import { z } from "zod";
import { reviewInstructionLines } from "@/execution-installation/instruction-diff";
import {
  FACTORY_CONFIG_VERSION,
  FactoryConfigV1Schema,
  InstallationSchema,
} from "../../../../../../plugins/factory/shared/lean";

const policySchema = FactoryConfigV1Schema.extend({
  version: z.literal(FACTORY_CONFIG_VERSION),
  scratch: z.boolean().optional(),
  mode: z.literal("lean"),
  machines: z
    .record(
      InstallationSchema,
      z.looseObject({
        friendlyName: z.string().trim().min(1).optional(),
      }),
    )
    .optional(),
  providers: z
    .looseObject({
      builder: z.string().min(1).optional(),
      reviewer: z.string().min(1).optional(),
      acceptance: z.string().min(1).optional(),
    })
    .optional(),
});

const lanes = ["intake", "merge", "delivery", "releaseBuild", "mechanic"] as const;

type Policy = z.infer<typeof policySchema>;

function primaryMachine(parsed: Policy) {
  const order = parsed.order ?? [];
  const holders = new Set(order);
  if (order.length > 1) throw new Error("Expected one primary machine.");
  for (const name of lanes) {
    const lane = parsed.lanes?.[name];
    if (lane === undefined) continue;
    if (typeof lane === "string") {
      holders.add(lane);
      continue;
    }
    const ids = Array.isArray(lane) ? lane : lane.holders;
    if (ids.length !== 1) throw new Error("Expected one holder per lane.");
    holders.add(ids[0]);
  }
  if (holders.size > 1) throw new Error("All lanes must use the same primary machine.");
  const host = parsed.runners?.placement === "host";
  if (parsed.machines) {
    if (order.length !== 1 || Object.keys(parsed.lanes ?? {}).length > 0)
      throw new Error("Coordinated machines require one primary and no lane overrides.");
    if (host && !Object.hasOwn(parsed.machines, order[0]))
      throw new Error("The primary must be in the Host roster.");
  }
  return holders.values().next().value ?? null;
}

function providerFor(parsed: Policy, role: "reviewer" | "builder") {
  const provider = parsed[role]?.provider;
  const alias = parsed.providers?.[role];
  if (provider && alias && provider !== alias) throw new Error("Conflicting provider aliases.");
  return provider ?? alias ?? null;
}

function readPolicy(text: string) {
  const value: unknown = JSON.parse(text);
  const parsed = policySchema.parse(value);
  providerFor(parsed, "reviewer");
  // Keep the file's own keys and ordering. Schema parsing may drop fields it doesn't use.
  return {
    value: value as z.input<typeof policySchema>,
    fields: {
      primary: primaryMachine(parsed),
      host: parsed.runners?.placement === "host",
      roster:
        parsed.machines &&
        Object.entries(parsed.machines).map(([id, machine]) => ({
          value: id,
          label: machine.friendlyName || id,
        })),
      builderProvider: providerFor(parsed, "builder"),
      scratch: parsed.scratch === true,
    },
  };
}

export function parsePolicy(text: string) {
  try {
    return readPolicy(text).fields;
  } catch {
    return null;
  }
}

function setPrimary(value: Policy, primary: string) {
  if (value.order || !value.lanes || !lanes.some((name) => value.lanes?.[name]))
    value.order = [primary];
  const configured = value.lanes;
  if (configured) {
    for (const name of lanes) {
      const lane = configured[name];
      if (lane === undefined) continue;
      if (typeof lane === "string") configured[name] = primary;
      else if (Array.isArray(lane)) configured[name] = [primary];
      else lane.holders = [primary];
    }
  }
}
// Picker edits usually replace existing strings. Keep inline arrays, whitespace and escape
// sequences intact, and only accept the result if it matches the structured edit exactly.
function replacePolicyStrings(text: string, before: string, after: string) {
  const token = /"(?:[^"\\]|\\.)*"/g;
  const previous = before.match(token) ?? [];
  const next = after.match(token) ?? [];
  if (previous.length !== next.length) return null;
  let index = 0;
  const result = text.replace(token, (original) => {
    const position = index++;
    return previous[position] === next[position] ? original : next[position];
  });
  if (index !== previous.length) return null;
  return JSON.stringify(JSON.parse(result)) === after ? result : null;
}

export function editPolicy(
  text: string,
  edit: { primary?: string; builderProvider?: string },
): string {
  const { value, fields } = readPolicy(text);
  const before = JSON.stringify(value);
  const { primary, builderProvider } = edit;
  if (primary !== undefined && primary !== fields.primary) {
    setPrimary(value, primary);
  }
  if (builderProvider !== undefined && builderProvider !== fields.builderProvider) {
    if (fields.host && builderProvider !== "codex") throw new Error("Host Builders require Codex.");
    if (fields.scratch) throw new Error("Scratch roles share one account.");
    if (value.providers?.builder) value.providers.builder = builderProvider;
    if (value.builder?.provider || !value.providers?.builder) {
      value.builder = { ...value.builder, provider: builderProvider };
    }
  }
  const after = JSON.stringify(value);
  if (after === before) return text;
  readPolicy(after);
  const replaced = replacePolicyStrings(text, before, after);
  if (replaced !== null) return replaced;
  const indent = text.match(/\n([ \t]+)"/)?.[1] ?? "";
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const content =
    JSON.stringify(value, null, indent).replaceAll("\n", newline) +
    (text.endsWith("\n") ? newline : "");
  return content;
}

export function policyDiff(before: string, after: string) {
  return reviewInstructionLines(before, after)
    .filter((line) => line.kind !== "same")
    .map(({ kind, text }) => ({
      kind: kind === "added" ? ("add" as const) : ("remove" as const),
      text,
    }));
}
