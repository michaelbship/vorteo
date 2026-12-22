import type { ProviderCliUpdate } from "@getpaseo/protocol/messages";

/**
 * Draft for a Host task that upgrades an outdated provider CLI. The owner reviews
 * and submits it; preparing the draft never starts an agent.
 */
export function buildCliUpgradePrompt(update: ProviderCliUpdate, environment?: string): string {
  const where = environment ? `the ${environment} environment` : "the environment that reported it";
  const versionDetail = update.latestVersion
    ? `It reports version ${update.installedVersion}, and ${update.latestVersion} is available.`
    : `It reports version ${update.installedVersion}.`;
  const models = update.affectedModels
    .map((model) => `${model.label} needs ${model.minimumVersion} or later`)
    .join("; ");
  const verifyTarget = update.latestVersion
    ? `reaches ${update.latestVersion} or newer`
    : "satisfies every model listed above";
  return `Upgrade ${update.cli} in ${where}. ${versionDetail}${models ? ` ${models}.` : ""}

The environment suggested: ${update.instructions}

Find how this installation installs ${update.cli} in that environment before changing anything, and upgrade it through that mechanism so the next installation update does not revert it. Refresh the provider afterwards and verify that the reported ${update.cli} version ${verifyTarget} and any newly available models appear. Do not restart a daemon outside the installation-maintenance workflow.`;
}
