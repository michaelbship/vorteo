import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const grokSearchSettings = defineSettings({
  id: "x_search",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(false),
    model: z.string().trim().min(1).default("grok-4.5"),
    reasoningEffort: z.enum(["low", "medium", "high", "xhigh"]).default("low"),
    includeWeb: z.boolean().default(false),
    timeoutMs: z.int().min(1000).max(120_000).default(45_000),
    cacheTtlSeconds: z.int().min(0).max(3600).default(300),
    grokHome: z.string().trim().min(1).optional(),
  }),
});
export type SearchSettings = z.output<typeof grokSearchSettings.schema>;
