import type { Express } from "express";
import type { Logger } from "pino";
import type { ProviderAccountSupport } from "@getpaseo/plugin/server/provider";
import type { DaemonConfigStore } from "../../daemon-config-store.js";
import type { HostKeyStore } from "../../host-keys/host-key-store.js";
import { mountAntigravitySignInConsumer } from "./antigravity-signin-consumer.js";
import { mountClaudeOAuthConsumer } from "./claude-oauth-consumer.js";
import { mountClaudeSetupConsumer } from "./claude-setup-consumer.js";
import { mountCodexSignInConsumer } from "./codex-signin-consumer.js";
import { ProviderRefreshLeases } from "./codex-signin-lease.js";
import { mountProviderSecretsConsumer } from "./provider-secrets-consumer.js";

export interface InstallationAccountConsumerOptions {
  paseoHome: string;
  store: DaemonConfigStore;
  hostKeys: HostKeyStore;
  /** Called with the provider whose installation account credentials changed. */
  onApplied(providerId: string): void;
  /** Called after a gateway key was delivered to this daemon, even an unchanged one. */
  onGatewayKeyDelivered?(providerId: string): void;
  /**
   * Releases idle agent sessions on this provider after a token rotation so runtimes that load
   * credentials only at startup (such as `agy acp`) pick up the rotated access token cleanly.
   */
  releaseIdleProviderSessions?(providerId: string): Promise<unknown> | unknown;
  /** Resolves plugin-provided account support for a base provider ID (e.g. `antigravity`). */
  getProviderAccountSupport?(baseProviderId: string): ProviderAccountSupport | undefined;
  /**
   * `busy` while a session on this provider starts or runs a turn, `loaded` while one is idle.
   * Called only for requests after startup.
   */
  providerSessionActivity(providerId: string): "busy" | "loaded" | "none";
  /** Whether an agent session, or one being started, uses this provider ID. */
  providerInUse(providerId: string): boolean;
  /** Raw titles of the sessions on this provider that start or run a turn. */
  providerBusyTitles(providerId: string): string[];
  logger: Logger;
}

/** What agent sessions need from the account consumers: a wait before a provider starts. */
export interface InstallationAccountSessionHooks {
  /** Resolves when a credential refresh holding this provider ends; undefined when none does. */
  holdProviderStart(providerId: string): Promise<void> | undefined;
}

/**
 * Mounts the routes that receive installation account deliveries from the coordinator. Keeps
 * provider-specific account wiring out of the generic server bootstrap.
 */
export function mountInstallationAccountConsumers(
  app: Express,
  options: InstallationAccountConsumerOptions,
): InstallationAccountSessionHooks {
  const refreshLeases = new ProviderRefreshLeases({
    activity: (providerId) => options.providerSessionActivity(providerId),
  });
  mountClaudeSetupConsumer(app, options);
  // Inert until the installation coordinator delivers a Host-refreshed Claude sign-in.
  mountClaudeOAuthConsumer(app, options);
  // Inert until the coordinator delivers a Host-owned Codex sign-in.
  mountCodexSignInConsumer(app, { ...options, codexRefreshLeases: refreshLeases });
  // Inert until the coordinator delivers a Host-owned Antigravity sign-in.
  mountAntigravitySignInConsumer(app, { ...options, refreshLeases });
  mountProviderSecretsConsumer(app, options);
  return { holdProviderStart: (providerId) => refreshLeases.hold(providerId) };
}
