import { resolve } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { grokSearchSettings } from "./shared/settings.js";
import { discover, GrokUsage } from "./server/usage.js";
import { createGrokProvider } from "./server/provider.js";
import { createXSearch } from "./server/x-search.js";

/** Whether the Grok CLI that X search runs is signed in: in the settings' Grok home, if set. */
export async function grokSignedIn(
  grokHome: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return (await discover(grokHome ? { ...env, GROK_HOME: resolve(grokHome) } : env)).length > 0;
}

export default function contribute(
  server: Pick<
    PluginServerContext,
    "registerSettings" | "registerUsageSource" | "registerProvider" | "addHook"
  >,
  options: { signedIn?: (grokHome: string | undefined) => Promise<boolean> } = {},
) {
  const signedIn = options.signedIn ?? grokSignedIn;
  const settings = server.registerSettings(grokSearchSettings);
  const usage = new GrokUsage();
  server.registerUsageSource(usage.registration());
  server.registerProvider(createGrokProvider(usage));
  async function readSettings() {
    const state = await settings.read();
    return state.status === "ready" ? state.values : undefined;
  }
  const tool = createXSearch(readSettings);
  return server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive" || /^grok(?:$|[:-])/.test(request.provider)) return;
    if (request.tools.some((item) => item.name === tool.name)) return;
    const values = await readSettings();
    if (!values?.enabled) return;
    // Threads get the tool only while the Grok CLI that search runs is signed in.
    if (!(await signedIn(values.grokHome))) return;
    return { ...request, tools: [...request.tools, tool] };
  });
}
