import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

const RECORD_SIZE = 4096;
const P256_PUBLIC_KEY_BYTES = 65;
const AUTH_SECRET_BYTES = 16;
const HEADER_BYTES = 16 + 4 + 1 + P256_PUBLIC_KEY_BYTES;
/** Push services cap a message at 4096 bytes: header, plaintext, delimiter byte and GCM tag. */
export const MAX_PUSH_PLAINTEXT_BYTES = RECORD_SIZE - HEADER_BYTES - 1 - 16;

export interface PushSubscriptionKeys {
  /** The browser's P-256 public key, base64url, uncompressed. */
  p256dh: string;
  /** The browser's 16-byte authentication secret, base64url. */
  auth: string;
}

export class InvalidPushKeysError extends Error {
  constructor() {
    super("The push subscription keys are not a P-256 public key and a 16-byte secret.");
    this.name = "InvalidPushKeysError";
  }
}

interface DecodedKeys {
  publicKey: Buffer;
  authSecret: Buffer;
}

function decodeKeys(keys: PushSubscriptionKeys): DecodedKeys {
  const publicKey = Buffer.from(keys.p256dh, "base64url");
  const authSecret = Buffer.from(keys.auth, "base64url");
  const wellFormed =
    publicKey.length === P256_PUBLIC_KEY_BYTES &&
    publicKey[0] === 0x04 &&
    authSecret.length === AUTH_SECRET_BYTES;
  if (!wellFormed) throw new InvalidPushKeysError();
  return { publicKey, authSecret };
}

function hkdf(secret: Buffer, salt: Buffer, info: Buffer, length: number): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, salt, info, length));
}

/**
 * Encrypts one message for one browser as RFC 8291 specifies (`aes128gcm`, RFC 8188). Only that
 * browser can read it: the push service relays ciphertext. Throws InvalidPushKeysError when the
 * keys are malformed or the public key is not a point on the curve.
 */
export function encryptPushMessage(plaintext: Buffer, keys: PushSubscriptionKeys): Buffer {
  const { publicKey, authSecret } = decodeKeys(keys);
  if (plaintext.length > MAX_PUSH_PLAINTEXT_BYTES)
    throw new RangeError("Push message exceeds one encryption record.");

  const sender = createECDH("prime256v1");
  const senderPublicKey = sender.generateKeys();
  let sharedSecret: Buffer;
  try {
    sharedSecret = sender.computeSecret(publicKey);
  } catch {
    throw new InvalidPushKeysError();
  }

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), publicKey, senderPublicKey]);
  const inputKey = hkdf(sharedSecret, authSecret, keyInfo, 32);
  const salt = randomBytes(16);
  const contentKey = hkdf(inputKey, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(inputKey, salt, Buffer.from("Content-Encoding: nonce\0"), 12);

  const cipher = createCipheriv("aes-128-gcm", contentKey, nonce);
  // 0x02 marks the last record.
  const ciphertext = Buffer.concat([
    cipher.update(plaintext),
    cipher.update(Buffer.from([0x02])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([
    salt,
    recordSize,
    Buffer.from([senderPublicKey.length]),
    senderPublicKey,
    ciphertext,
  ]);
}

/** Whether the keys could encrypt a message; used to refuse a bad subscription up front. */
export function assertUsablePushKeys(keys: PushSubscriptionKeys): void {
  encryptPushMessage(Buffer.alloc(0), keys);
}
