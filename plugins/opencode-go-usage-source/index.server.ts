import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isSwitchedOff } from "@getpaseo/plugin/server/usage";
import { inputSchema } from "./shared/input.js";
import { discover, fetchUsage } from "./server/usage.js";

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "opencode-go",
    label: "OpenCode Go",
    icon: "icon.svg",
    input: inputSchema,
    discover: (scope) =>
      scope.kind !== "global" || isSwitchedOff(scope, "opencode-go", "opencode")
        ? Promise.resolve([])
        : discover(),
    fetch: fetchUsage,
  });
  return () => {};
}
