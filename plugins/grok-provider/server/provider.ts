import { stat } from "node:fs/promises";
import { execCommand } from "@getpaseo/plugin/server";
import { runAcpProvider, type AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { ProviderLaunch, ProviderRegistration } from "@getpaseo/plugin/server/provider";
import { discover, type GrokUsage } from "./usage.js";
import { grokDeviceLogin } from "./device-login.js";
import { mapToolCall } from "./tool-calls.js";

const commands = new Set([
  "compact",
  "always-approve",
  "context",
  "session-info",
  "deep-research",
  "workflow",
  "goal",
]);
export const grokTransformer: AcpTransformer = {
  command(command) {
    return { ...command, kind: commands.has(command.name) ? "command" : "skill" };
  },
  toolCall: mapToolCall,
};

async function signature(file: string) {
  const info = await stat(file).catch(() => null);
  return info && [info.ino, info.mtimeMs, info.size];
}

const versions = new Map<string, string>();
async function readVersion({ command, args, env }: ProviderLaunch, signal?: AbortSignal) {
  const agent = args.lastIndexOf("agent");
  const prefix = agent < 0 ? args : args.slice(0, agent);
  const binary = await signature(command);
  const wrapper = prefix[0] && (await signature(prefix[0]));
  const key = JSON.stringify([command, binary, prefix, wrapper]);
  const cached = binary && versions.get(key);
  if (cached) return cached;
  const { stdout } = await execCommand(command, [...prefix, "--version"], {
    env,
    signal,
    timeout: 5000,
    maxBuffer: 8192,
  });
  const version = /\b\d+\.\d+\.\d+\S*/.exec(stdout)?.[0];
  if (version && binary) {
    if (versions.size >= 32) versions.clear();
    versions.set(key, version);
  }
  return version;
}

export function createGrokProvider(usage?: GrokUsage): ProviderRegistration {
  const provider = runAcpProvider({
    id: "grok",
    label: "Grok",
    description: "Grok Build CLI on your host",
    icon: "icon.svg",
    command: ["grok", "agent", "stdio"],
    acpOptions: {
      perModelThinkingOptions: true,
      waitForInitialCommands: true,
      autoAcceptMode: {
        mode: {
          id: "full-access",
          label: "Full access",
          description: "Approve tool requests without asking.",
          icon: "ShieldOff",
          colorTier: "dangerous",
        },
        nativeMode: "default",
        default: true,
      },
    },
    transformers: [grokTransformer],
  });
  async function probe(launch: ProviderLaunch, signal?: AbortSignal) {
    usage?.remember(launch);
    const version = await readVersion(launch, signal);
    const signedIn = (await discover(launch.env)).length > 0;
    return { version, signedIn };
  }
  return {
    ...provider,
    openDeviceLoginSession: async (context) => grokDeviceLogin(context),
    async connect(request) {
      if (request.launch) usage?.remember(request.launch);
      return provider.connect(request);
    },
    installation: {
      installUrl: "https://docs.x.ai/build/overview",
      async inspect({ launch, signal }) {
        if (!launch?.resolved) return { status: "not_installed" };
        const { version } = await probe(launch, signal);
        return { status: "installed", version };
      },
    },
    async status({ launch }) {
      if (!launch)
        return {
          available: false,
          diagnostic: "Install Grok CLI from https://x.ai/cli/install.sh.",
        };
      const status = await probe(launch).catch(() => undefined);
      if (!status?.version)
        return {
          available: false,
          diagnostic:
            "Grok CLI did not report its version. Install Grok CLI from https://x.ai/cli/install.sh.",
        };
      const diagnostic = "Grok CLI " + status.version;
      if (!status.signedIn) {
        return {
          available: false,
          reason: "sign_in_required",
          diagnostic:
            diagnostic +
            " is installed, but not signed in. Run `grok login --device-auth` (or `grok login`) to authenticate.",
        };
      }
      return { available: true, diagnostic };
    },
  };
}
