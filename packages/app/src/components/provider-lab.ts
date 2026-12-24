/**
 * Whether a provider is shown as its app (Claude, Codex) or as the lab that makes it (Anthropic,
 * OpenAI). People who think of their accounts by lab pick the second.
 */
export const PROVIDER_MARKS = ["app", "lab"] as const;

export type ProviderMark = (typeof PROVIDER_MARKS)[number];

export const DEFAULT_PROVIDER_MARK: ProviderMark = "app";

/** Keyed by provider family: the provider ID up to its first hyphen. */
const PROVIDER_LABS: ReadonlyMap<string, string> = new Map([
  ["antigravity", "Google"],
  ["claude", "Anthropic"],
  ["codex", "OpenAI"],
  ["copilot", "GitHub"],
  ["gemini", "Google"],
  ["grok", "xAI"],
  ["kimi", "Moonshot AI"],
]);

/** The lab that makes a provider family's app; null for custom and third-party providers. */
export function providerLab(family: string): string | null {
  return PROVIDER_LABS.get(family) ?? null;
}

/** Lab and app together, such as "Anthropic Claude"; the app alone when its lab is not known. */
export function providerLabAndApp(family: string): string {
  const app = family.charAt(0).toUpperCase() + family.slice(1);
  const lab = providerLab(family);
  return lab ? `${lab} ${app}` : app;
}
