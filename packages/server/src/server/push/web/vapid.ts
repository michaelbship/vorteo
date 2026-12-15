import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

import { ensurePrivateFile, writePrivateFileAtomicSync } from "../../private-files.js";

const TOKEN_LIFETIME_SECONDS = 12 * 60 * 60;
/** Push services require a contact; installations have no operator address to give. */
const CONTACT = "https://github.com/terran-labs/vorteo";

const storedKey = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string().min(1),
  y: z.string().min(1),
  d: z.string().min(1),
});
type StoredKey = z.infer<typeof storedKey>;

export interface VapidIdentity {
  /** Uncompressed P-256 point, base64url: what a browser takes as applicationServerKey. */
  publicKey: string;
  /** The Authorization header that proves to `endpoint`'s push service who is sending. */
  authorization(endpoint: string, nowMs: number): string;
}

function generateStoredKey(): StoredKey {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return storedKey.parse(privateKey.export({ format: "jwk" }));
}

function encodeSegment(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signToken(privateKey: KeyObject, endpoint: string, nowMs: number): string {
  const header = encodeSegment({ typ: "JWT", alg: "ES256" });
  const claims = encodeSegment({
    aud: new URL(endpoint).origin,
    exp: Math.floor(nowMs / 1000) + TOKEN_LIFETIME_SECONDS,
    sub: CONTACT,
  });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${claims}.${signature.toString("base64url")}`;
}

/**
 * Loads the installation's VAPID key pair (RFC 8292), creating it on first use. The private key
 * never leaves this file's owner-only JSON; replacing it invalidates every browser subscription.
 */
export function loadVapidIdentity(filePath: string): VapidIdentity {
  let key: StoredKey;
  if (existsSync(filePath)) {
    ensurePrivateFile(filePath);
    key = storedKey.parse(JSON.parse(readFileSync(filePath, "utf-8")));
  } else {
    key = generateStoredKey();
    writePrivateFileAtomicSync(filePath, JSON.stringify(key, null, 2) + "\n");
  }
  const privateKey = createPrivateKey({ key, format: "jwk" });
  const publicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(key.x, "base64url"),
    Buffer.from(key.y, "base64url"),
  ]).toString("base64url");
  return {
    publicKey,
    authorization(endpoint, nowMs) {
      return `vapid t=${signToken(privateKey, endpoint, nowMs)}, k=${publicKey}`;
    },
  };
}
