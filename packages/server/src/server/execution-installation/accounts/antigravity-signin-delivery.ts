import { createHash } from "node:crypto";
import { z } from "zod";
import {
  HostProjectionService,
  ProjectionBindingRequestSchema,
  ProjectionReceiptSchema,
  projectionDeliverySchema,
  type HostProjectionPorts,
} from "./host-owned-projection.js";

/**
 * Host-owned Antigravity sign-in: the Host account's isolated directory holds the only refresh
 * grant (`antigravity-oauth-token`) and Host `agy` is its only refresh writer. Dev receives
 * strict access-only `StoredToken` projections (no `refresh_token`).
 *
 * Strict: any `refreshToken` or `refresh_token` field fails validation and the delivery is refused.
 */
export const AntigravityAccessProjectionSchema = z.strictObject({
  accessToken: z.string().min(1).max(65536),
  tokenType: z.string().min(1).max(64),
  /** Access token expiry in milliseconds since epoch. */
  expiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** Display/verification identity only (`id_token_email`); never a refresh secret. */
  email: z.string().min(1).max(320).nullable(),
  authMethod: z.string().min(1).max(64).nullable().optional(),
  projectId: z.string().min(1).max(256).nullable().optional(),
  region: z.string().min(1).max(128).nullable().optional(),
  userTier: z.string().min(1).max(128).nullable().optional(),
});
export type AntigravityAccessProjection = z.infer<typeof AntigravityAccessProjectionSchema>;

/** Daemon routes, behind daemon bearer authentication. */
export const ANTIGRAVITY_SIGNIN_BINDING_ROUTE = "/api/installation/antigravity/signin/binding";
export const ANTIGRAVITY_SIGNIN_LEASE_ROUTE = "/api/installation/antigravity/signin/lease";
export const ANTIGRAVITY_SIGNIN_PROJECTION_ROUTE =
  "/api/installation/antigravity/signin/projection";

export const AntigravitySignInBindingRequestSchema = ProjectionBindingRequestSchema;
export type AntigravitySignInBindingRequest = z.infer<typeof AntigravitySignInBindingRequestSchema>;

/** The binding's verified isolated account directory on the Host. Never a credential. */
export const AntigravitySignInBindingResponseSchema = z.strictObject({
  providerId: z.string().min(1),
  accountDir: z.string().startsWith("/"),
});

export const AntigravitySignInLeaseRequestSchema = z.discriminatedUnion("operation", [
  AntigravitySignInBindingRequestSchema.extend({ operation: z.literal("acquire") }),
  AntigravitySignInBindingRequestSchema.extend({
    operation: z.literal("release"),
    leaseId: z.string().uuid(),
  }),
]);
export type AntigravitySignInLeaseRequest = z.infer<typeof AntigravitySignInLeaseRequestSchema>;

export const AntigravitySignInLeaseResponseSchema = z.discriminatedUnion("granted", [
  z.strictObject({
    granted: z.literal(true),
    leaseId: z.string().uuid(),
    expiresAt: z.number().int().positive(),
    loaded: z.boolean(),
  }),
  z.strictObject({ granted: z.literal(false) }),
]);

export const AntigravitySignInProjectionDeliverySchema = projectionDeliverySchema(
  AntigravityAccessProjectionSchema,
).extend({
  /** Expected Host account email for Dev post-write verification (optional/nullable). */
  expectedEmail: z.string().min(1).max(320).nullable().optional(),
});
export type AntigravitySignInProjectionDelivery = z.infer<
  typeof AntigravitySignInProjectionDeliverySchema
>;

export const AntigravitySignInProjectionReceiptSchema = ProjectionReceiptSchema;
export type AntigravitySignInProjectionReceipt = z.infer<
  typeof AntigravitySignInProjectionReceiptSchema
>;

export class AntigravitySignInDeliveryError extends Error {
  constructor() {
    super(
      "Antigravity sign-in synchronization is pending. Retry after reconnecting the environment.",
    );
  }
}

/** A daemon answered and refused, distinct from being unreachable. Carries a fixed code only. */
export class AntigravitySignInRefused extends AntigravitySignInDeliveryError {
  constructor(readonly reason: "target_changed" | "existing_sign_in" | null) {
    super();
  }
}

/** Reads the fixed refusal code from a 409 body; anything else is no code. */
export function antigravityRefusalReason(body: unknown): AntigravitySignInRefused["reason"] {
  const parsed = z
    .object({ reason: z.enum(["target_changed", "existing_sign_in"]) })
    .safeParse(body);
  return parsed.success ? parsed.data.reason : null;
}

/** Key order is fixed so the coordinator and Dev compute the same digest. */
export function antigravityProjectionDigest(access: AntigravityAccessProjection | null): string {
  const canonical = access && {
    accessToken: access.accessToken,
    tokenType: access.tokenType,
    expiresAt: access.expiresAt,
    email: access.email,
    authMethod: access.authMethod ?? null,
    projectId: access.projectId ?? null,
    region: access.region ?? null,
    userTier: access.userTier ?? null,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** One serialized writer per Dev binding. Its journal holds digests, never tokens. */
export class AntigravitySignInProjectionService extends HostProjectionService<
  AntigravityAccessProjection,
  AntigravitySignInProjectionDelivery
> {
  constructor(
    ports: HostProjectionPorts<AntigravityAccessProjection, AntigravitySignInProjectionDelivery>,
  ) {
    super(ports, {
      schema: AntigravitySignInProjectionDeliverySchema,
      digest: antigravityProjectionDigest,
      error: () => new AntigravitySignInDeliveryError(),
    });
  }
}
