import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import type { Logger } from "pino";

import {
  formatOwnerCommandBody,
  ownerCommandTimelineItem,
  ownerCommandDeliveryNotice,
  type OwnerCommandSource,
  type OwnerCommandDeliveryOutcome,
} from "../agent/agent-messages/index.js";
import type { PromptDispatchDisposition } from "../agent/agent-prompt.js";
import type { AgentPromptInput, AgentTimelineItem } from "../agent/agent-sdk-types.js";
import type { SessionCredentialKind } from "../authorization/index.js";
import { withTimeout } from "../../utils/promise-timeout.js";
import { createExternalProcessEnv, type ExternalProcessEnv } from "../paseo-env.js";
import type { OwnerCommandLedger } from "./owner-command-ledger.js";
import {
  runOwnerCommand,
  type OwnerCommandResult,
  type OwnerCommandRunner,
} from "./run-owner-command.js";

const OWNER_COMMAND_MAX_LENGTH = 10_000;
const OWNER_COMMAND_THREAD_LOAD_TIMEOUT_MS = 60_000;
/** Output arrives in bursts; clients get at most one live update per interval. */
const LIVE_UPDATE_INTERVAL_MS = 150;

export type OwnerCommandRefusalCode =
  | "owner_app_only"
  | "direct_connection_only"
  | "invalid_command"
  | "busy"
  | "stopped"
  | "shutting_down"
  | "submission_key_conflict"
  | "previous_command_alive";

export class OwnerCommandRefusal extends Error {
  constructor(
    public readonly code: OwnerCommandRefusalCode,
    message: string,
    public readonly commandId?: string,
  ) {
    super(message);
    this.name = "OwnerCommandRefusal";
  }
}

/**
 * An owner command runs as the daemon's OS user and its record tells the agent "the owner ran
 * this". Only a socket that proved it knows the daemon password may ask: the local credential
 * file is readable by every agent process, and service, plugin and hub sessions are not the
 * owner's app.
 *
 * A session routed through a host link is refused too. It carries the credential another
 * daemon saved for this one, and any session on that daemon, an agent's shell included, can
 * open such a route. The owner's app must be connected to this daemon directly.
 */
export function admitOwnerCommand(caller: {
  principalId: string | null | undefined;
  credential: SessionCredentialKind | null;
  routed: boolean;
}): OwnerCommandRefusal | null {
  if (caller.principalId !== "owner" || caller.credential !== "password") {
    return new OwnerCommandRefusal(
      "owner_app_only",
      "Only the owner's app, signed in with the daemon password, can run a command here",
    );
  }
  if (caller.routed) {
    return new OwnerCommandRefusal(
      "direct_connection_only",
      "A command can only be run from a direct connection to this server, not through another server",
    );
  }
  return null;
}

/**
 * A daemon started with a redirected HOME, as an installation that isolates its agents' home
 * may be, can give owner commands the owner's real home with VORTEO_OWNER_COMMAND_HOME.
 */
export function ownerCommandEnvOverrides(env: NodeJS.ProcessEnv): Record<string, string> {
  const home = env.VORTEO_OWNER_COMMAND_HOME?.trim();
  return home ? { HOME: home } : {};
}

/**
 * A variable whose name has one of these parts holds a credential: PASEO_PASSWORD, provider
 * keys such as ANTHROPIC_API_KEY, OAuth tokens and GITHUB_PAT.
 */
const CREDENTIAL_NAME_PARTS = new Set([
  "KEY",
  "APIKEY",
  "TOKEN",
  "PAT",
  "SECRET",
  "PASSWORD",
  "PASSWD",
  "CREDENTIAL",
  "CREDENTIALS",
  "COOKIE",
]);

function isCredentialName(name: string): boolean {
  return name
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .some((part) => CREDENTIAL_NAME_PARTS.has(part));
}

/**
 * The daemon's environment without its credentials. The command's output goes to the thread's
 * agent, so a plain `env` would otherwise hand the daemon password and provider keys to the
 * model provider. The login shell still loads the owner's own profile.
 */
function ownerCommandEnv(
  daemonEnv: NodeJS.ProcessEnv,
  overrides: Record<string, string>,
): ExternalProcessEnv {
  const env = createExternalProcessEnv(daemonEnv, overrides);
  for (const name of Object.keys(env)) {
    if (isCredentialName(name)) delete env[name];
  }
  return env;
}

/** The OS account owner commands run as, for the composer to show before one is sent. */
export function ownerCommandAccount(): string {
  try {
    return userInfo().username;
  } catch {
    return process.env.USER ?? process.env.USERNAME ?? "unknown";
  }
}

/** Where the command came from: the owner's own text, or a code block in the agent's reply. */
export type OwnerCommandOrigin = "reply";

/**
 * The owner evidence receipt's text. A command run from a reply is marked, so nothing in it,
 * comments included, reads as the owner's own words.
 */
export function ownerCommandReceiptText(command: string, origin?: OwnerCommandOrigin): string {
  return origin === "reply" ? `[Ran from the agent's reply] ! ${command}` : `! ${command}`;
}

/** The command to run, or null when it is empty or too long. */
export function readOwnerCommand(command: string): string | null {
  const trimmed = command.trim();
  if (trimmed.length === 0 || trimmed.length > OWNER_COMMAND_MAX_LENGTH) return null;
  return trimmed;
}

interface OwnerCommandDelivery {
  recipientId: string;
  messageId: string;
  source: OwnerCommandSource;
  prompt: AgentPromptInput;
  onDispatch: (disposition: PromptDispatchDisposition) => void;
  onOwnerCommandSettled: (outcome: OwnerCommandDeliveryOutcome) => void;
}

export interface OwnerCommandServiceDependencies {
  /** The daemon's own record of what it ran; the only source of the owner mark. */
  ledger: Pick<
    OwnerCommandLedger,
    | "begin"
    | "finish"
    | "forget"
    | "findSubmission"
    | "hasSurvivingCommand"
    | "spawned"
    | "settleDelivery"
    | "isInterrupted"
  >;
  /** Only durable, unarchived threads can keep the receipt and timeline entry. */
  threadRecord(agentId: string): { internal?: boolean; archivedAt?: string | null } | null;
  /** Loads the thread if needed and returns its working folder. */
  resolveCwd(agentId: string): Promise<string>;
  appendTimelineItem(agentId: string, item: AgentTimelineItem): Promise<unknown>;
  appendFinalTimelineItem?(agentId: string, item: AgentTimelineItem): Promise<unknown>;
  emitLiveTimelineItem(agentId: string, item: AgentTimelineItem): Promise<unknown>;
  /** Hands the finished command to the thread's agent; resolves once the provider has it. */
  deliver(message: OwnerCommandDelivery): Promise<unknown>;
  logger: Logger;
  /** Variables added to the daemon's environment for owner commands only. */
  envOverrides?: Record<string, string>;
  run?: OwnerCommandRunner;
}

interface OwnerCommandStart {
  agentId: string;
  command: string;
  submissionKey?: string;
  caller?: { clientId?: string; credential?: string };
  origin?: OwnerCommandOrigin;
  /** Writes the owner evidence receipt, given its text. */
  recordReceipt?: (commandId: string, text: string) => Promise<unknown>;
}

interface RunningOwnerCommand {
  id: string;
  command: string;
  submissionKey?: string;
  abort: AbortController;
  phase: "loading" | "starting" | "running" | "finishing";
  /** Settles when the request to start it has either launched the command or given up. */
  starting: Promise<{ commandId: string }>;
  finished: Promise<void>;
}

export class OwnerCommandService {
  private readonly running = new Map<string, RunningOwnerCommand>();
  /** The number of operations fencing new command admission per thread. */
  private readonly admissionFences = new Map<string, number>();
  private readonly pendingDeliveryWrites = new Set<Promise<void>>();
  private closed = false;

  constructor(private readonly dependencies: OwnerCommandServiceDependencies) {}

  /**
   * Starts the command and returns once its entry is in the thread. The daemon's record and
   * the caller's receipt are both written first: a command that cannot be recorded never runs.
   */
  async start(input: OwnerCommandStart): Promise<{ commandId: string }> {
    const command = readOwnerCommand(input.command);
    if (!command)
      throw new OwnerCommandRefusal("invalid_command", "The command is empty or too long");
    const { agentId, submissionKey } = input;
    const conflict = () =>
      new OwnerCommandRefusal(
        "submission_key_conflict",
        "This submission key belongs to a different command.",
      );
    const running = this.running.get(agentId);
    if (submissionKey && running?.submissionKey === submissionKey) {
      if (running.command !== command) throw conflict();
      return running.starting;
    }
    const recorded = this.dependencies.ledger.findSubmission(agentId, submissionKey, command);
    if (recorded) {
      if (!recorded.matches) throw conflict();
      if (recorded.stoppedBeforeLaunch) {
        throw new OwnerCommandRefusal(
          "stopped",
          "The original command stopped before it started.",
          recorded.id,
        );
      }
      return { commandId: recorded.id };
    }
    if (this.closed) {
      throw new OwnerCommandRefusal("shutting_down", "The server is shutting down.");
    }
    if (running) {
      throw new OwnerCommandRefusal("busy", "Another command is still running in this thread");
    }
    if (this.isUnavailable(agentId)) throw this.stopped();
    const entry: RunningOwnerCommand = {
      id: randomUUID(),
      command,
      submissionKey,
      abort: new AbortController(),
      phase: "loading",
      starting: Promise.resolve().then(() => this.startClaimed(input, entry)),
      finished: Promise.resolve(),
    };
    this.running.set(agentId, entry);
    return entry.starting;
  }

  private isUnavailable(agentId: string): boolean {
    const record = this.dependencies.threadRecord(agentId);
    return this.admissionFences.has(agentId) || !record || !!record.internal || !!record.archivedAt;
  }

  private stopped(): OwnerCommandRefusal {
    return new OwnerCommandRefusal("stopped", "Commands require a saved, unarchived thread");
  }

  private async startClaimed(input: OwnerCommandStart, entry: RunningOwnerCommand) {
    const { agentId } = input;
    const { id, abort, command } = entry;
    let startedCwd: string | undefined;
    try {
      if (await this.dependencies.ledger.hasSurvivingCommand(agentId)) {
        throw new OwnerCommandRefusal(
          "previous_command_alive",
          "The earlier command may still be running on the Host. A new command can run when it ends.",
        );
      }
      if (abort.signal.aborted || this.isUnavailable(agentId)) throw this.stopped();
      const cwd = await withTimeout(
        this.dependencies.resolveCwd(agentId),
        OWNER_COMMAND_THREAD_LOAD_TIMEOUT_MS,
        "The thread could not be loaded in time. The command did not start.",
      );
      if (abort.signal.aborted || this.isUnavailable(agentId)) throw this.stopped();
      entry.phase = "starting";
      await this.dependencies.ledger.begin({
        id,
        agentId,
        command,
        cwd,
        ...input.caller,
        submissionKey: input.submissionKey,
      });
      startedCwd = cwd;
      await input.recordReceipt?.(id, ownerCommandReceiptText(command, input.origin));
      await this.dependencies.appendTimelineItem(agentId, runningItem({ id, command, cwd }));
      if (abort.signal.aborted || this.isUnavailable(agentId)) throw this.stopped();
      entry.phase = "running";
      entry.finished = this.run({ agentId, id, command, cwd, origin: input.origin, entry }).finally(
        () => {
          if (this.running.get(agentId) === entry) this.running.delete(agentId);
        },
      );
      return { commandId: id };
    } catch (error) {
      if (startedCwd) await this.closeUnstarted({ agentId, id, command, cwd: startedCwd });
      if (this.running.get(agentId) === entry) this.running.delete(agentId);
      throw error;
    }
  }

  private async closeUnstarted(input: {
    agentId: string;
    id: string;
    command: string;
    cwd: string;
  }): Promise<void> {
    const { agentId, id, command, cwd } = input;
    const result = { outcome: "canceled" as const, output: "Stopped before it started." };
    await this.dependencies.ledger
      .finish(agentId, id, { ...result, command, cwd, stoppedBeforeLaunch: true })
      .catch(() => undefined);
    await this.appendFinalTimelineItem(
      agentId,
      ownerCommandTimelineItem({ id, command, cwd, ...result }),
    ).catch(() => undefined);
  }

  cancel(input: { agentId: string; commandId: string }): boolean {
    const entry = this.running.get(input.agentId);
    if (
      entry?.id !== input.commandId &&
      this.dependencies.ledger.isInterrupted(input.agentId, input.commandId)
    ) {
      throw new OwnerCommandRefusal(
        "stopped",
        "The server restarted before it recorded how this command ended.",
      );
    }
    if (
      !entry ||
      entry.id !== input.commandId ||
      entry.phase === "finishing" ||
      entry.abort.signal.aborted
    )
      return false;
    entry.abort.abort();
    return true;
  }

  /**
   * An archived or deleted thread runs nothing: its command stops and is not given to the
   * agent. Resolves once the command has ended and its entry is written.
   */
  async stopThread(agentId: string, reason?: "archive"): Promise<void> {
    const entry = this.running.get(agentId);
    if (!entry) return;
    entry.abort.abort();
    // Loading waits for the archive lifecycle lock. No record exists yet and the abort
    // check after loading prevents launch, so the archive must not wait for that lock here.
    if (reason === "archive" && entry.phase === "loading") return;
    // A command still being started sees the stop before it launches anything.
    await entry.starting.catch(() => undefined);
    await entry.finished;
  }

  hasRunningCommand(agentId: string): boolean {
    return this.running.has(agentId);
  }

  /** Hold command admission for the lifetime of a delete, including failed deletes. */
  async closeThread(agentId: string): Promise<() => void> {
    const release = this.fenceAdmission(agentId);
    try {
      await this.stopThread(agentId);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  /** A native copy unloads the runtime until the replacement has been resumed. */
  reserveIdleThreadForNativeCopy(agentId: string): () => void {
    if (this.hasRunningCommand(agentId)) {
      throw new OwnerCommandRefusal(
        "busy",
        "Wait for the current owner command to finish, then continue in a copy.",
      );
    }
    return this.fenceAdmission(agentId);
  }

  private fenceAdmission(agentId: string): () => void {
    this.admissionFences.set(agentId, (this.admissionFences.get(agentId) ?? 0) + 1);
    return () => {
      const count = this.admissionFences.get(agentId) ?? 0;
      if (count <= 1) this.admissionFences.delete(agentId);
      else this.admissionFences.set(agentId, count - 1);
    };
  }

  async forgetThread(agentId: string): Promise<void> {
    await this.dependencies.ledger.forget(agentId);
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.running.keys()].map((agentId) => this.stopThread(agentId)));
  }

  async flushDeliveryWrites(): Promise<void> {
    while (this.pendingDeliveryWrites.size > 0) {
      await Promise.all(this.pendingDeliveryWrites);
    }
  }

  private appendFinalTimelineItem(agentId: string, item: AgentTimelineItem): Promise<unknown> {
    const append =
      this.dependencies.appendFinalTimelineItem ?? this.dependencies.appendTimelineItem;
    return append(agentId, item);
  }

  private trackDelivery(task: Promise<void>): void {
    this.pendingDeliveryWrites.add(task);
    void task
      .finally(() => this.pendingDeliveryWrites.delete(task))
      .catch((error: unknown) =>
        this.dependencies.logger.warn({ err: error }, "Owner command delivery bookkeeping failed"),
      );
  }

  private async settleDelivery(
    agentId: string,
    id: string,
    event: Parameters<OwnerCommandLedger["settleDelivery"]>[2],
  ): Promise<void> {
    await this.dependencies.ledger
      .settleDelivery(agentId, id, event)
      .catch((err: unknown) =>
        this.dependencies.logger.warn(
          { err, agentId, commandId: id },
          "Could not record owner command delivery",
        ),
      );
  }

  private async deliverResult(
    message: Omit<OwnerCommandDelivery, "onDispatch" | "onOwnerCommandSettled">,
  ): Promise<void> {
    const { recipientId, messageId, source } = message;
    let awaitingProvider = false;
    let settled = false;
    const recordFailure = async (outcome: "failed" | "unconfirmed") => {
      await this.settleDelivery(
        recipientId,
        messageId,
        outcome === "failed" ? "delivery-failed" : "delivery-unconfirmed",
      );
      await this.appendFinalTimelineItem(
        recipientId,
        ownerCommandDeliveryNotice(messageId, source.command, outcome),
      ).catch(() => undefined);
    };

    let outcome: "failed" | "unconfirmed" = "failed";
    try {
      await this.dependencies.deliver({
        ...message,
        onDispatch: (disposition) => {
          awaitingProvider = disposition === "turn_started";
        },
        onOwnerCommandSettled: (result) => {
          if (settled) return;
          settled = true;
          this.trackDelivery(
            result === "accepted"
              ? this.settleDelivery(recipientId, messageId, "delivered")
              : recordFailure("failed"),
          );
        },
      });
    } catch (err) {
      if (settled || awaitingProvider) return;
      outcome = "unconfirmed";
      this.dependencies.logger.warn(
        { err, agentId: recipientId, commandId: messageId },
        "Owner command delivery did not confirm acceptance",
      );
    }
    // The batch's startup wait can end before the provider answers. Once a run has been
    // selected, its iterator settles delivery even if that wait has already timed out.
    if (!settled && !awaitingProvider) await recordFailure(outcome);
  }

  private async run(input: {
    agentId: string;
    id: string;
    command: string;
    cwd: string;
    origin?: OwnerCommandOrigin;
    entry: RunningOwnerCommand;
  }): Promise<void> {
    const { agentId, id, command, cwd, origin } = input;
    const { logger } = this.dependencies;
    let latest = "";
    let timer: ReturnType<typeof setTimeout> | null = null;
    const emitLive = () => {
      timer = null;
      void this.dependencies
        .emitLiveTimelineItem(agentId, runningItem({ id, command, cwd, output: latest }))
        .catch((err: unknown) => logger.debug({ err, agentId }, "Owner command update dropped"));
    };

    let result: OwnerCommandResult;
    try {
      result = await (this.dependencies.run ?? runOwnerCommand)({
        command,
        cwd,
        env: ownerCommandEnv(process.env, this.dependencies.envOverrides ?? {}),
        signal: input.entry.abort.signal,
        onSpawn: (identity) =>
          this.dependencies.ledger
            .spawned(agentId, id, identity)
            .catch((err: unknown) =>
              logger.warn(
                { err, agentId, commandId: id },
                "Could not record owner command process identity",
              ),
            ),
        onOutput: (output) => {
          latest = output;
          timer ??= setTimeout(emitLive, LIVE_UPDATE_INTERVAL_MS);
        },
      });
    } catch (error) {
      result = {
        outcome: "failed",
        output: error instanceof Error ? error.message : String(error),
      };
    } finally {
      input.entry.phase = "finishing";
      if (timer) clearTimeout(timer);
    }

    // An accepted stop wins even if the runner had already resolved in this turn.
    if (input.entry.abort.signal.aborted) result = { outcome: "canceled", output: result.output };
    try {
      // Recorded before the agent can be told. Without the record the agent still gets the
      // output, but as quoted text, and a rebuilt thread shows it as a plain message.
      try {
        await this.dependencies.ledger.finish(agentId, id, { ...result, command, cwd, origin });
      } catch (err) {
        logger.warn({ err, agentId, commandId: id }, "Owner command record was not completed");
      }
      await this.appendFinalTimelineItem(
        agentId,
        ownerCommandTimelineItem({ id, command, cwd, ...result }),
      );
      // The owner stopped it, so the thread keeps the entry and the agent is not prompted.
      if (result.outcome === "canceled" || input.entry.abort.signal.aborted) return;
      const source: OwnerCommandSource = {
        kind: "owner-command",
        command,
        outcome: result.outcome,
        ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
        cwd,
      };
      const body = formatOwnerCommandBody(result.output, origin);
      // Not awaited: a busy agent takes the record at its next turn boundary, and the owner
      // can run another command meanwhile.
      this.trackDelivery(
        this.deliverResult({
          recipientId: agentId,
          messageId: id,
          source,
          prompt: body,
        }),
      );
    } catch (err) {
      logger.warn(
        { err, agentId, commandId: id },
        "Owner command result could not be recorded in the thread",
      );
      await this.appendFinalTimelineItem(
        agentId,
        ownerCommandDeliveryNotice(id, command, "failed"),
      ).catch(() => undefined);
    }
  }
}

function runningItem(input: { id: string; command: string; cwd: string; output?: string }) {
  return ownerCommandTimelineItem({ ...input, outcome: "running", output: input.output ?? "" });
}
