import { Command } from "commander";
import { parseGitHubRemoteUrl } from "@getpaseo/protocol/git-remote";
import { factoryLeanConfigRead } from "@getpaseo/server/factory-lean";
import { factoryProjectGet, type ProjectFactoryState } from "@getpaseo/server/factory-project";
import { cliCommand } from "@getpaseo/server/vorteo-cli";
import { withOutput, type CommandOptions, type OutputSchema } from "../../output/index.js";
import { connectToDaemon } from "../../utils/client.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import { resolveProjectPath } from "../project/create.js";
import { configureHostPublisher, readHostPublisherStatus } from "./host-publisher.js";

interface SetupResult {
  projectId: string;
  repository: string;
  status: "policy-required" | "activation-required" | "admission-required" | "paused" | "complete";
  next: string | null;
  hostPublisher: boolean | null;
}

const setupSchema: OutputSchema<SetupResult> = {
  idField: "projectId",
  columns: [],
  renderHuman(result) {
    const value = result.data as SetupResult;
    return [
      `Factory setup for ${value.repository} (${value.projectId})`,
      value.next ?? "Lean Factory is on.",
      ...(value.hostPublisher === null
        ? []
        : [`Host publisher ${value.hostPublisher ? "enabled" : "disabled"}.`]),
    ].join("\n");
  },
};

function verifyProject(project: ProjectFactoryState, projectId: string, serverId: string) {
  if (project.projectId !== projectId || project.serverId !== serverId)
    throw new Error("The selected daemon returned a different Factory project.");
  if (project.state === "unavailable")
    throw new Error(project.reason ?? "Factory is unavailable for this project.");
  if (project.repository && project.mode !== "lean")
    throw new Error("This checkout has another Factory mode. Use the owner's migration controls.");
}

type Client = Awaited<ReturnType<typeof connectToDaemon>>;

async function registerCheckout(client: Client, path: string) {
  const checkout = await client.getCheckoutStatus(path);
  const remote = checkout.remoteUrl && parseGitHubRemoteUrl(checkout.remoteUrl);
  if (!checkout.isGit || !remote) throw new Error("Choose a GitHub repository checkout.");
  const added = await client.addProject(checkout.mainRepoRoot ?? checkout.repoRoot);
  if (!added.project) throw new Error(added.error ?? "Could not register the project.");
  if (added.project.projectKind !== "git") throw new Error("Choose a GitHub repository checkout.");
  return { projectId: added.project.projectId, repository: remote.repo };
}

export function createFactorySetupCommand(): Command {
  const command = addJsonAndDaemonHostOptions(
    new Command("setup")
      .description("Set up a GitHub repository for Lean Factory and show the next approval")
      .argument("[path]", "Repository checkout on the selected daemon (default: current directory)")
      .option(
        "--publisher-path <absolute>",
        "Configure this local Host Codex executable after activation",
      )
      .allowExcessArguments(false),
  );
  return command.action(
    withOutput(async (pathArg: string | undefined, options: CommandOptions, _command: Command) => {
      const target = options.daemonTarget;
      const publisherPath =
        typeof options.publisherPath === "string" ? options.publisherPath : null;
      if (publisherPath && (target.kind !== "instance" || process.platform !== "darwin"))
        throw new Error("Configure the publisher from the local managed native Host.");
      const path = resolveProjectPath({
        pathArg,
        cwd: process.cwd(),
        daemonTarget: target.kind === "endpoint" ? target.host : undefined,
      });
      const client = await connectToDaemon({ target });
      try {
        const info = client.getLastServerInfoMessage();
        if (!info?.serverId || !info.features?.plugins || !info.features.factoryLeanSetup)
          throw new Error("Choose a daemon that supports Lean Factory.");

        const registered = await registerCheckout(client, path);
        const { projectId } = registered;
        const input = { projectId };
        const project = factoryProjectGet.output.parse(
          await client.invokePluginRpc("factory", factoryProjectGet.name, input),
        );
        verifyProject(project, projectId, info.serverId);

        const policy = factoryLeanConfigRead.output.parse(
          await client.invokePluginRpc("factory", factoryLeanConfigRead.name, input),
        );
        const { repository } = policy;
        if (!repository)
          throw new Error("Update the daemon to read the setup repository identity.");
        if (repository.toLowerCase() !== registered.repository.toLowerCase())
          throw new Error(
            "The checkout repository changed during setup. Verify the Git remote and retry.",
          );
        return await finishSetup(
          { target, serverId: info.serverId, project },
          policy,
          repository,
          publisherPath,
        );
      } finally {
        await client.close().catch(() => undefined);
      }
    }),
  );
}

async function finishSetup(
  identity: Parameters<typeof readHostPublisherStatus>[0],
  policy: ReturnType<typeof factoryLeanConfigRead.output.parse>,
  repository: string,
  publisherPath: string | null,
) {
  const { project } = identity;
  const { projectId } = project;
  const result = (
    status: SetupResult["status"],
    next: string | null,
    hostPublisher: boolean | null = null,
  ) => ({
    type: "single" as const,
    data: { projectId, repository, status, next, hostPublisher },
    schema: setupSchema,
  });

  const retry = `Run ${cliCommand()} factory setup again with the same checkout and options.`;
  if (policy.effective.sectionErrors.length || policy.effective.value.mode !== "lean") {
    return result(
      "policy-required",
      `Open Turn on Lean Factory in the project's menu. Review the policy and follow the proposal instructions, then merge the pull request on GitHub. ${retry}`,
    );
  }
  if (policy.activationBlock) return result("admission-required", policy.activationBlock);
  if (project.state === "off")
    return result(
      "activation-required",
      `Confirm Turn on Lean Factory in the project's menu for ${repository}. ${retry}`,
    );
  if (project.state === "paused" || project.drain)
    return result("paused", `This Factory is paused. Check its hold in the app. ${retry}`);
  if (project.mode !== "lean" || project.repository?.toLowerCase() !== repository.toLowerCase())
    throw new Error("The running Factory does not match the approved Lean repository.");

  const publisher = publisherPath
    ? await configureHostPublisher(identity, {
        action: "enable",
        projectId,
        repository,
        provider: "codex",
        path: publisherPath,
      })
    : await readHostPublisherStatus(identity);
  return result("complete", null, publisher?.enabled ?? null);
}
