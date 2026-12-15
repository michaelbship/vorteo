import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isSwitchedOff } from "@getpaseo/plugin/server/usage";
import { inputSchema } from "./shared/input.js";
import { fetchUsage, discover, discoverSession } from "./server/usage.js";

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "cursor",
    label: "Cursor",
    icon: "icon.svg",
    input: inputSchema,
    discover: (scope) => {
      if (scope.kind === "session") return discoverSession(scope);
      return isSwitchedOff(scope, "cursor") ? Promise.resolve([]) : discover();
    },
    fetch: fetchUsage,
  });
  return () => {};
}
