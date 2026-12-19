import { setTimeout, clearTimeout } from "node:timers";
import { randomUUID } from "node:crypto";
import type { ProviderAccountLoginSession } from "@getpaseo/plugin/server/provider";
import type { ProviderLoginState } from "@getpaseo/protocol/provider-login";
import type { ProviderLoginSession } from "./session.js";

// React Native overloads global timers when browser fixtures import this Node-only module.
const nodeTimeout = setTimeout as (callback: () => void, delay: number) => NodeJS.Timeout;

const START_FAILURE =
  "Could not start account sign-in. Check the host connection and update this account’s CLI, then try again.";
/** Codex device sign-in also needs device codes allowed on the ChatGPT account. */
export const CODEX_START_FAILURE =
  "Could not start Codex sign-in. Check the host connection and update the Codex CLI. For ChatGPT accounts, enable device-code sign-in in ChatGPT security settings. Then try again.";
export const CLAUDE_START_FAILURE =
  "Could not start Claude sign-in. Check the host connection and that the Claude CLI is installed and up to date on the Host, then try again.";

/** A sign-in the provider accepted but that this account must refuse; its message is shown. */
export class ProviderLoginRefusal extends Error {}

type AnyProviderLoginSession = ProviderLoginSession | ProviderAccountLoginSession;

/**
 * Why a provider sign-in request was refused: it did not come from the owner's app. Names the
 * fallback, so agents, MCP tools and the CLI can tell the owner what to run instead.
 */
export const PROVIDER_LOGIN_OWNER_APP_REQUIRED =
  "Provider sign-in is only available from the owner's app. On the Host, run the provider's sign-in command instead (for example `claude`, `codex login`, `grok login --device-auth`).";

/** Who asks for a sign-in. Only the owner's own app may sign a provider in. */
export interface ProviderLoginRequester {
  /** The requesting client connection. Its cleanup cancels the default logins it started. */
  connection: object;
  /**
   * The requesting socket passes the owner fence (Session.canMutateExecutionNodes): the owner's
   * app, admitted with the daemon password its owner unlock installed, neither routed nor a host
   * link. Every provider sign-in request needs it.
   */
  ownerApp: boolean;
  /**
   * The requesting socket passes the owner fence (Session.canRunHostDeviceLogin): fenced until
   * #525 like the other owner gates, and refused for everyone on a passwordless daemon.
   */
  ownerAppOnHost: boolean;
}

/**
 * Whether this daemon may run a CLI's own login: it is bound as the installation's Host and
 * runs outside a container. A daemon without that binding fails closed.
 */
export function runsHostDeviceLogin(
  installationEnvironment: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return installationEnvironment === "host" && !env.PASEO_NETWORK_MODE;
}

/** Refused before any process starts: the caller is not the owner's app on the Host. */
export class ProviderLoginAccessError extends Error {
  constructor() {
    super("Sign in to this provider from the owner's app connected to the Host.");
  }
}

interface LoginClient {
  openDeviceLoginSession?(): Promise<AnyProviderLoginSession>;
  openAccountLoginSession?(): Promise<AnyProviderLoginSession>;
  startFailureMessage?: string;
  accounts?: { startFailureMessage?: string };
}
interface LoginServiceOptions {
  getClient(providerId: string): LoginClient | null;
  onConnected(providerId: string): void;
  /**
   * Runs while the attempt is verifying, after the provider CLI saved the sign-in. A throw fails
   * the attempt instead of reporting success; a ProviderLoginRefusal message is shown as is.
   */
  verify?: (providerId: string) => Promise<void>;
  now?: () => number;
  schedule?: (callback: () => void, delay: number) => () => void;
  /** Shown when the provider CLI cannot open a sign-in; says what to check for this provider. */
  startFailureMessage?: (providerId: string) => string | undefined;
  logger?: { warn(details: object, message: string): void };
}
interface Attempt {
  /** The connection that started a default CLI login; only it may read or cancel the attempt. */
  owner?: object;
  providerId: string;
  state: ProviderLoginState;
  session: AnyProviderLoginSession | null;
  expiresAt: string;
  stopTimer: () => void;
  task: Promise<void>;
}
const SIGN_IN_LIFETIME_MS = 15 * 60_000;
async function openLoginSession(
  client: LoginClient | null,
  attempt: Attempt,
): Promise<AnyProviderLoginSession> {
  if (client?.openDeviceLoginSession) {
    // Checked again here: the provider may have gained its own login since start.
    if (!attempt.owner) throw new ProviderLoginAccessError();
    return client.openDeviceLoginSession();
  }
  if (!client?.openAccountLoginSession) throw new Error("Provider does not support device sign-in");
  return client.openAccountLoginSession();
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
function isActive(state: ProviderLoginState): boolean {
  return state.status === "starting" || state.status === "waiting" || state.status === "verifying";
}
function scheduleTimeout(callback: () => void, delay: number): () => void {
  const timer = nodeTimeout(callback, delay);
  timer.unref();
  return () => clearTimeout(timer);
}

/** Daemon-owned attempts survive client reconnects; codes never enter persistent storage. */
export class ProviderLoginService {
  private readonly attempts = new Map<string, Attempt>();
  private readonly scopes = new Map<string, Attempt>();
  private readonly now: () => number;
  private readonly schedule: NonNullable<LoginServiceOptions["schedule"]>;
  private disposed = false;
  constructor(private readonly options: LoginServiceOptions) {
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? scheduleTimeout;
  }

  read(providerId: string): ProviderLoginState {
    return this.attempts.get(providerId)?.state ?? { status: "idle" };
  }

  /**
   * Whether this requester may read, start or cancel the provider's sign-in. A CLI's default
   * login runs a process on the Host, so it is open only to the owner's app there, and an
   * active attempt only to the connection that started it.
   */
  canAccess(providerId: string, requester?: ProviderLoginRequester): boolean {
    const attempt = this.attempts.get(providerId);
    if (attempt?.owner && isActive(attempt.state))
      return attempt.owner === requester?.connection && requester.ownerAppOnHost;
    if (!this.options.getClient(providerId)?.openDeviceLoginSession) return true;
    return requester?.ownerAppOnHost === true;
  }

  /** Cancels the default logins a client connection started, once that connection is gone. */
  async disconnect(connection: object): Promise<void> {
    const owned = [...this.attempts.values()].filter(
      (attempt) => attempt.owner === connection && isActive(attempt.state),
    );
    await Promise.all(
      owned.map((attempt) =>
        attempt.state.status === "idle"
          ? undefined
          : this.cancel(attempt.providerId, attempt.state.attemptId),
      ),
    );
  }

  start(providerId: string, requester?: ProviderLoginRequester): ProviderLoginState {
    if (!this.canAccess(providerId, requester)) throw new ProviderLoginAccessError();
    const current = this.attempts.get(providerId);
    if (current && isActive(current.state)) return current.state;
    const attemptId = randomUUID();
    const deviceLogin = Boolean(this.options.getClient(providerId)?.openDeviceLoginSession);
    const attempt: Attempt = {
      ...(deviceLogin && requester ? { owner: requester.connection } : {}),
      providerId,
      state: { status: "starting", attemptId },
      expiresAt: new Date(this.now() + SIGN_IN_LIFETIME_MS).toISOString(),
      session: null,
      stopTimer: () => {},
      task: Promise.resolve(),
    };
    this.attempts.set(providerId, attempt);
    if (this.disposed) {
      attempt.state = {
        status: "failed",
        attemptId,
        message: "The host is shutting down. Reconnect and try again.",
      };
      return attempt.state;
    }
    attempt.stopTimer = this.schedule(() => {
      if (!isActive(attempt.state)) return;
      attempt.state = {
        status: "failed",
        attemptId,
        message: "The sign-in code expired. Start again to get a new code.",
      };
      void this.release(attempt);
    }, SIGN_IN_LIFETIME_MS);
    attempt.task = this.begin(attempt, attemptId);
    return attempt.state;
  }

  private async begin(attempt: Attempt, attemptId: string): Promise<void> {
    let client: LoginClient | null = null;
    try {
      client = this.options.getClient(attempt.providerId);
      const session = await openLoginSession(client, attempt);
      if (!isActive(attempt.state)) {
        await session.dispose();
        return;
      }
      const shared = this.scopes.get(session.scope);
      if (shared && isActive(shared.state)) {
        attempt.stopTimer();
        this.attempts.set(attempt.providerId, shared);
        await session.dispose();
        return;
      }
      this.scopes.set(session.scope, attempt);
      attempt.session = session;
      const challenge = await session.start((success) => {
        void this.complete(attempt, attemptId, success);
      });
      // A plugin's own login hands the app a link to open; only an https page is accepted.
      if (attempt.owner && !isHttpsUrl(challenge.verificationUrl))
        throw new Error("The sign-in link is not an https address");
      if (attempt.state.status === "starting") {
        attempt.state = {
          status: "waiting",
          attemptId,
          ...challenge,
          expiresAt: attempt.expiresAt,
        };
      }
    } catch (error) {
      // A CLI's own login can fail with its output, which may hold tokens: log only the error's
      // class for those. Account sign-ins keep their full error, as before.
      this.options.logger?.warn(
        attempt.owner
          ? { providerId: attempt.providerId, errorName: errorName(error) }
          : { err: error, providerId: attempt.providerId },
        "Account sign-in could not start",
      );
      if (isActive(attempt.state)) {
        attempt.state = {
          status: "failed",
          attemptId,
          message: this.startFailure(attempt, client),
        };
      }
      await this.release(attempt);
    }
  }

  private startFailure(attempt: Attempt, client: LoginClient | null): string {
    return (
      this.options.startFailureMessage?.(attempt.providerId) ??
      client?.startFailureMessage ??
      client?.accounts?.startFailureMessage ??
      START_FAILURE
    );
  }

  private async complete(attempt: Attempt, attemptId: string, success: boolean): Promise<void> {
    if (!isActive(attempt.state) || attempt.state.status === "verifying") return;
    if (!success) {
      attempt.state = {
        status: "failed",
        attemptId,
        message:
          "Sign-in did not complete. The code may have expired or access was denied. Start again for a new code.",
      };
      await this.release(attempt);
      return;
    }
    attempt.state = { status: "verifying", attemptId };
    let accountLabel: string | null = null;
    const session = attempt.session;
    try {
      if (session?.readAccountLabel) accountLabel = await session.readAccountLabel();
    } catch {
      /* Login completion already proves credentials were saved. */
    }
    if (attempt.state.status !== "verifying") return;
    if (this.options.verify) {
      try {
        await this.options.verify(attempt.providerId);
      } catch (error) {
        // A refusal's message is user copy that can name accounts; log only that it happened.
        this.options.logger?.warn(
          error instanceof ProviderLoginRefusal
            ? { refused: true, providerId: attempt.providerId }
            : { err: error, providerId: attempt.providerId },
          "Account sign-in could not be verified",
        );
        if (attempt.state.status !== "verifying") return;
        attempt.state = {
          status: "failed",
          attemptId,
          message:
            error instanceof ProviderLoginRefusal
              ? error.message
              : "Sign-in completed, but this account could not be updated. Nothing changed; try again.",
        };
        await this.release(attempt);
        return;
      }
      if (attempt.state.status !== "verifying") return;
    }
    attempt.state = { status: "succeeded", attemptId, accountLabel };
    this.options.onConnected(attempt.providerId);
    await this.release(attempt);
  }

  async submitCode(
    providerId: string,
    attemptId: string,
    code: string,
  ): Promise<ProviderLoginState> {
    const attempt = this.attempts.get(providerId);
    if (
      !attempt ||
      attempt.state.status !== "waiting" ||
      attempt.state.attemptId !== attemptId ||
      !attempt.session?.submitCode
    )
      throw new Error("This sign-in attempt is no longer accepting a code. Refresh its status.");
    await attempt.session.submitCode(code);
    return attempt.state;
  }

  async cancel(providerId: string, attemptId: string): Promise<ProviderLoginState> {
    const attempt = this.attempts.get(providerId);
    if (
      !attempt ||
      attempt.state.status === "idle" ||
      attempt.state.attemptId !== attemptId ||
      !isActive(attempt.state)
    )
      return this.read(providerId);
    attempt.state = { status: "cancelled", attemptId };
    try {
      await attempt.session?.cancel();
    } catch {
      /* Disposing the dedicated process also cancels its polling. */
    }
    await this.release(attempt);
    return attempt.state;
  }

  private async release(attempt: Attempt): Promise<void> {
    attempt.stopTimer();
    const session = attempt.session;
    attempt.session = null;
    if (!session) return;
    if (this.scopes.get(session.scope) === attempt) this.scopes.delete(session.scope);
    try {
      await session.dispose();
    } catch {
      /* The transport already force-kills its dedicated process. */
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const attempts = [...new Set(this.attempts.values())];
    await Promise.all(
      attempts.map(async (attempt) => {
        if (attempt.state.status !== "idle")
          await this.cancel(attempt.providerId, attempt.state.attemptId);
        await attempt.task;
        await this.release(attempt);
      }),
    );
    this.attempts.clear();
    this.scopes.clear();
  }
}
