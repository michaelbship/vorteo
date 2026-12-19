import type pino from "pino";
import { z } from "zod";

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /** Require Expo to accept the notification for at least one registered device. */
  requireAcceptance?: boolean;
  /**
   * Delivers at the highest priority the platforms give an ordinary app: immediate on Android,
   * and time-sensitive on iOS, which shows through Focus where the app holds that entitlement
   * and as a normal alert where it does not. Never iOS "critical", which needs Apple's approval.
   */
  urgent?: boolean;
}

interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  sound?: "default";
  priority?: "high";
  interruptionLevel?: "time-sensitive";
}

const expoTicket = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), id: z.string().trim().min(1) }),
  z.object({
    status: z.literal("error"),
    message: z.string().optional(),
    details: z.object({ error: z.string().optional() }).passthrough().optional(),
  }),
]);
const expoResponse = z.object({ data: z.array(z.unknown()) });

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const MAX_BATCH_SIZE = 100;
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Service for sending Expo push notifications.
 * Handles batching and invalid token removal.
 */
export class PushService {
  private readonly logger: pino.Logger;
  private readonly revokeToken: (token: string) => void;

  constructor(logger: pino.Logger, revokeToken: (token: string) => void) {
    this.logger = logger.child({ component: "push-service" });
    this.revokeToken = revokeToken;
  }

  async sendPush(tokens: string[], payload: PushPayload): Promise<void> {
    if (tokens.length === 0) {
      if (payload.requireAcceptance) throw new Error("No registered device can accept this push.");
      return;
    }

    const messages: ExpoPushMessage[] = tokens.map((token) => ({
      to: token,
      title: payload.title,
      body: payload.body,
      data: payload.data,
      sound: "default",
      ...(payload.urgent
        ? { priority: "high" as const, interruptionLevel: "time-sensitive" as const }
        : {}),
    }));

    // Batch tokens (max 100 per request per Expo limits)
    const batches: ExpoPushMessage[][] = [];
    for (let i = 0; i < messages.length; i += MAX_BATCH_SIZE) {
      batches.push(messages.slice(i, i + MAX_BATCH_SIZE));
    }

    const results = await Promise.all(batches.map((batch) => this.sendBatch(batch)));
    if (payload.requireAcceptance && !results.includes(true))
      throw new Error("The push service did not accept the notification for any device.");
  }

  private async sendBatch(messages: ExpoPushMessage[]): Promise<boolean> {
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: "POST",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(messages),
      });

      if (!response.ok) {
        this.logger.error(
          { status: response.status, statusText: response.statusText },
          "Expo push API error",
        );
        return false;
      }

      const result = expoResponse.safeParse(await response.json());
      if (!result.success || result.data.data.length !== messages.length) {
        this.logger.error("Expo push response did not include one ticket per request");
        return false;
      }
      return this.handleTickets(messages, result.data.data);
    } catch (error) {
      this.logger.error({ err: error }, "Failed to send push notifications");
      return false;
    }
  }

  private handleTickets(messages: ExpoPushMessage[], tickets: unknown[]): boolean {
    let accepted = false;
    for (const [i, message] of messages.entries()) {
      const parsed = expoTicket.safeParse(tickets[i]);
      if (!parsed.success) {
        this.logger.error("Expo push response included an invalid ticket");
        continue;
      }
      const ticket = parsed.data;
      if (ticket.status === "ok") {
        accepted = true;
        continue;
      }

      this.logger.error(
        { token: message.to, message: ticket.message, details: ticket.details },
        "Push failed for token",
      );

      // Remove invalid tokens
      if (
        ticket.details?.error === "DeviceNotRegistered" ||
        ticket.details?.error === "InvalidCredentials"
      ) {
        this.revokeToken(message.to);
      }
    }
    return accepted;
  }
}
