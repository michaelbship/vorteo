import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isSwitchedOff } from "@getpaseo/plugin/server/usage";
import { inputSchema } from "./shared/input.js";
import { fetchUsage, discover } from "./server/usage.js";

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "minimax",
    label: "MiniMax",
    icon: "icon.svg",
    input: inputSchema,
    discover: (scope) =>
      scope.kind !== "global" || isSwitchedOff(scope, "minimax") ? Promise.resolve([]) : discover(),
    fetch: fetchUsage,
  });
  return () => {};
}
