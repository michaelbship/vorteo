import { z } from "zod";
import { AccountRefSchema } from "./account-quota-policy.js";

/**
 * The owner's account order: the accounts that threads move along, first to last, when the
 * account they run on is about to run out. A thread moves only to rows of its own provider.
 *
 * There is one order for the installation: Settings > Accounts orders provider families and the
 * accounts within each, and each daemon reads it from its accounts' projected `order`. Whether
 * threads move and what happens after the last account come from the shared `accountOrderMoves`
 * setting. The per-daemon order and its get and set requests are retired; they never shipped.
 * The version 1 shape below is what the move rule judges.
 */

export const ACCOUNT_ORDER_VERSION = 1;

/** An installation has a handful of accounts; the account quota policy allows the same count. */
export const ACCOUNT_ORDER_MAX_ROWS = 64;
export const ACCOUNT_ORDER_MAX_RESET_KINDS = 8;

/**
 * What a row does with one kind of limit reset when it runs out: spend it and stay, raise one
 * question, or keep it and move on. `use` is part of the stored shape from the start so that
 * adding automatic spending changes no wire shape; a daemon refuses an order containing it until
 * it advertises that it can spend resets.
 */
export const ACCOUNT_ORDER_RESET_CHOICES = ["use", "ask", "keep"] as const;
export type AccountOrderResetChoice = (typeof ACCOUNT_ORDER_RESET_CHOICES)[number];

/** A reset kind with no choice stored keeps its resets. */
export const DEFAULT_ACCOUNT_ORDER_RESET_CHOICE: AccountOrderResetChoice = "keep";

/** What happens when no row in the order has room: one question to the owner, or wait. */
export const ACCOUNT_ORDER_AFTER_LAST_CHOICES = ["ask", "wait"] as const;
export type AccountOrderAfterLastChoice = (typeof ACCOUNT_ORDER_AFTER_LAST_CHOICES)[number];

/** Lowercase names such as `weekly` or `fable`; room for later kinds without free-form text. */
const ResetKindSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/u);

export const AccountOrderRowSchema = z.strictObject({
  /** `installationProviderReference` of the account, as the account quota policy keys it. */
  account: AccountRefSchema,
  /** Per reset kind; a kind not listed keeps its resets. */
  resets: z
    .record(ResetKindSchema, z.enum(ACCOUNT_ORDER_RESET_CHOICES))
    .refine(
      (record) => Object.keys(record).length <= ACCOUNT_ORDER_MAX_RESET_KINDS,
      `at most ${ACCOUNT_ORDER_MAX_RESET_KINDS} reset kinds`,
    )
    .optional(),
});
export type AccountOrderRow = z.infer<typeof AccountOrderRowSchema>;

/**
 * The only shape a daemon stores. Strict: an unknown field is refused, not dropped, so a newer
 * client never loses data silently. A new field therefore requires a new version.
 */
export const AccountOrderSchema = z.strictObject({
  version: z.literal(ACCOUNT_ORDER_VERSION),
  /** The "Move to the next, in this order" switch. Off keeps the order but moves nothing. */
  enabled: z.boolean(),
  rows: z
    .array(AccountOrderRowSchema)
    .max(ACCOUNT_ORDER_MAX_ROWS)
    .refine(
      (rows) => new Set(rows.map((row) => row.account)).size === rows.length,
      "each account appears once",
    ),
  afterLast: z.enum(ACCOUNT_ORDER_AFTER_LAST_CHOICES),
});
export type AccountOrder = z.infer<typeof AccountOrderSchema>;

/*
 * COMPAT(accountOrderStatus): added 2026-12-09, retain until 2027-06-09. What the move rule
 * sees for each row of the order right now. Only daemons advertising `accountOrderStatus`
 * answer; older clients never send it, and a client facing an older daemon estimates instead.
 */

/**
 * Why a row can or cannot take a moved thread now, in the move rule's own terms. Clients show
 * an unknown later reason as "not eligible" rather than refusing the reply.
 * - room: measured subscription headroom for the model; a moved thread can arrive.
 * - low / out: the window that limits the model has 1% or less left, or is used up.
 * - resets-soon: limited, but its own reset is within 15 minutes, so threads on it wait there.
 * - unmeasured: no fresh, complete reading for the model.
 * - model: the account does not offer this exact model.
 * - route: not a measured Pro or Max subscription with extra usage off.
 * - not-ready: disabled, signed out, or not available on this host.
 * - unsupported: the mover does not act on this kind of account yet (only direct Claude sign-ins).
 * - missing: the reference names no account on this host.
 */
export const ACCOUNT_ORDER_ROW_REASONS = [
  "room",
  "low",
  "out",
  "resets-soon",
  "unmeasured",
  "model",
  "route",
  "not-ready",
  "unsupported",
  "missing",
] as const;
export type AccountOrderRowReason = (typeof ACCOUNT_ORDER_ROW_REASONS)[number];

export const AccountOrderRowStatusSchema = z.object({
  account: z.string(),
  /** This host's provider for the reference, or null when it names none here. */
  providerId: z.string().nullable(),
  /** The mover acts on this kind of account at all. */
  movable: z.boolean(),
  /** A thread could move onto this row now for the model judged. */
  eligible: z.boolean(),
  reason: z.string(),
  /** The limiting window's remaining percent, when measured. */
  remainingPct: z.number().nullable(),
  /** When the limiting window or recorded stop resets, when known. */
  resetsAt: z.string().nullable(),
  /** Loaded ordinary threads on this account. */
  threads: z.number().int().nonnegative(),
  /** Of those elsewhere, threads that moved off this account and may not return before its reset. */
  heldOff: z.number().int().nonnegative(),
});
export type AccountOrderRowStatus = z.infer<typeof AccountOrderRowStatusSchema>;

export const AccountOrderStatusRequestSchema = z.object({
  type: z.literal("usage.account_order.status.request"),
  requestId: z.string(),
  /** The model to judge rows for; the daemon picks one when omitted. */
  model: z.string().optional(),
});

export const AccountOrderStatusResponseSchema = z.object({
  type: z.literal("usage.account_order.status.response"),
  payload: z.object({
    requestId: z.string(),
    /** False when no usable order is stored or it is switched off; rows are still described. */
    enabled: z.boolean(),
    /** The model the rows were judged for, or null when none could be chosen. */
    model: z.string().nullable(),
    rows: z.array(AccountOrderRowStatusSchema),
    /** The first row threads stay on: room, or limited with its reset within 15 minutes. */
    now: z.string().nullable(),
    /** Where a thread on `now` would move when it runs low: the first other eligible row. */
    next: z.string().nullable(),
  }),
});
export type AccountOrderStatus = Omit<
  z.infer<typeof AccountOrderStatusResponseSchema>["payload"],
  "requestId"
>;
