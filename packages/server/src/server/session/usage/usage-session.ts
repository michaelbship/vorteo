import type { ListUsageReportsOptions } from "../../plugins/usage-sources/index.js";
import type pino from "pino";
import type { AccountOrderStatus } from "@getpaseo/protocol/account-order";
import type { ProviderUsage, UsageReportEntry } from "@getpaseo/protocol/messages";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";

/** The status read is refused with a readable reason the client can show. */
class AccountOrderStatusError extends Error {
  constructor(
    readonly code: "unsupported",
    message: string,
  ) {
    super(message);
    this.name = "AccountOrderStatusError";
  }
}

export interface UsageSessionOptions {
  emit(message: SessionOutboundMessage): void;
  runtime?: {
    listUsageReports(options: ListUsageReportsOptions): Promise<UsageReportEntry[]>;
    listLegacyUsage(): Promise<{ fetchedAt: string; providers: ProviderUsage[] }>;
  };
  isEnabled: () => boolean;
  logger: pino.Logger;
  /** What the move rule sees for each row; absent on daemons that do not report it. */
  readAccountOrderStatus?: (model?: string) => Promise<AccountOrderStatus>;
}

export class UsageSession {
  constructor(private readonly options: UsageSessionOptions) {}

  async handleListReports(
    msg: Extract<SessionInboundMessage, { type: "usage.list_reports.request" }>,
  ): Promise<void> {
    try {
      if (!this.options.isEnabled()) throw new Error("Usage is off on this host.");
      if (!this.options.runtime) throw new Error("Plugin runtime is unavailable");
      await this.options.runtime.listUsageReports({
        forceRefresh: msg.forceRefresh,
        reportIds: msg.reportIds,
        agentId: msg.agentId,
        onReport: (report) =>
          this.options.emit({
            type: "usage.list_reports.update",
            payload: { requestId: msg.requestId, report },
          }),
      });
      this.options.emit({
        type: "usage.list_reports.response",
        payload: { requestId: msg.requestId, error: null },
      });
    } catch (error) {
      this.options.emit({
        type: "usage.list_reports.response",
        payload: {
          requestId: msg.requestId,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  // COMPAT(providerUsageList): added in v0.9.3, remove after 2027-03-26.
  async handleLegacyList(
    msg: Extract<SessionInboundMessage, { type: "provider.usage.list.request" }>,
  ): Promise<void> {
    if (!this.options.isEnabled()) {
      this.options.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: "Usage is off on this host.",
          code: "provider_usage_list_failed",
        },
      });
      return;
    }
    try {
      if (!this.options.runtime) throw new Error("Plugin runtime is unavailable");
      const usage = await this.options.runtime.listLegacyUsage();
      this.options.emit({
        type: "provider.usage.list.response",
        payload: {
          requestId: msg.requestId,
          fetchedAt: usage.fetchedAt,
          providers: usage.providers,
        },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.options.logger.error({ err }, "Failed to list provider usage");
      this.options.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to list provider usage: ${err.message}`,
          code: "provider_usage_list_failed",
        },
      });
    }
  }

  async handleAccountOrderStatus(
    msg: Extract<SessionInboundMessage, { type: "usage.account_order.status.request" }>,
  ): Promise<void> {
    try {
      const read = this.options.readAccountOrderStatus;
      if (!read)
        throw new AccountOrderStatusError(
          "unsupported",
          "This Vorteo does not report the account order's status.",
        );
      const status = await read(msg.model);
      this.options.emit({
        type: "usage.account_order.status.response",
        payload: { requestId: msg.requestId, ...status },
      });
    } catch (error) {
      const known = error instanceof AccountOrderStatusError;
      if (!known) this.options.logger.error({ err: error }, "Account order status failed");
      this.options.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          code: known ? `account_order_${error.code}` : "account_order_status_failed",
          error: known ? error.message : "The account order's status could not be read.",
        },
      });
    }
  }
}
