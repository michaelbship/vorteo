import {
  createHash,
  createPublicKey,
  createSign,
  generateKeyPairSync,
  randomBytes,
  X509Certificate,
} from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export interface HostNodeIdentity {
  certPem: string;
  keyPem: string;
  fingerprint: string;
}

export interface NodePairingTokenPayload {
  v: 1;
  hostId: string;
  hostLabel: string;
  hostEndpoint: string;
  hostFingerprint: string;
  hostCertPem: string;
  nonce: string;
  expiresAt: number;
  direction: "inbound" | "outbound" | "both";
}

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(buf: Buffer): Buffer {
  let b = buf;
  while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) {
    b = b.subarray(1);
  }
  if (b[0] & 0x80) {
    b = Buffer.concat([Buffer.from([0x00]), b]);
  }
  return derTag(0x02, b);
}

function derBitString(buf: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOctetString(buf: Buffer): Buffer {
  return derTag(0x04, buf);
}

function derOid(oid: string): Buffer {
  const parts = oid.split(".").map(Number);
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    const tmp: number[] = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      tmp.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    out.push(...tmp);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8(s: string): Buffer {
  return derTag(0x0c, Buffer.from(s, "utf8"));
}

function derUtcTime(d: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const yy = pad(d.getUTCFullYear() % 100);
  const str = `${yy}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(str, "ascii"));
}

export function fingerprintCertPem(certPem: string): string {
  const cert = new X509Certificate(certPem);
  return createHash("sha256").update(cert.raw).digest("hex");
}

export function generateSelfSignedEcdsaCert(commonName: string): HostNodeIdentity {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const keyPem = privateKey.export({ type: "sec1", format: "pem" }).toString();

  const serial = randomBytes(16);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const sigAlg = derSeq(derOid("1.2.840.10045.4.3.2"));
  const name = derSeq(derSet(derSeq(derOid("2.5.4.3"), derUtf8(commonName))));
  const now = new Date(Date.now() - 5 * 60_000);
  const exp = new Date(Date.now() + 5 * 365 * 24 * 3600_000);
  const validity = derSeq(derUtcTime(now), derUtcTime(exp));

  const sanExt = derSeq(
    derOid("2.5.29.17"),
    derOctetString(derSeq(derTag(0x82, Buffer.from("vorteo-node", "ascii")))),
  );
  const ekuExt = derSeq(
    derOid("2.5.29.37"),
    derOctetString(derSeq(derOid("1.3.6.1.5.5.7.3.1"), derOid("1.3.6.1.5.5.7.3.2"))),
  );
  const extensions = derTag(0xa3, derSeq(sanExt, ekuExt));

  const tbs = derSeq(
    derTag(0xa0, derInt(Buffer.from([0x02]))),
    derInt(serial),
    sigAlg,
    name,
    validity,
    name,
    spkiDer,
    extensions,
  );

  const signer = createSign("SHA256");
  signer.update(tbs);
  const sig = signer.sign(privateKey);

  const certDer = derSeq(tbs, sigAlg, derBitString(sig));
  const b64 = certDer.toString("base64");
  const lines = b64.match(/.{1,64}/g)?.join("\n") ?? b64;
  const certPem = `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`;

  const fp = fingerprintCertPem(certPem);
  createPublicKey(certPem);
  return { certPem, keyPem, fingerprint: fp };
}

export async function atomicWritePrivateFile(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
  await writeFile(tmp, content, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, filePath);
}

export async function loadOrCreateHostNodeIdentity(
  paseoHome: string,
  serverId: string,
): Promise<HostNodeIdentity> {
  const dir = path.join(paseoHome, "node-identity");
  const certPath = path.join(dir, "host.crt");
  const keyPath = path.join(dir, "host.key");
  try {
    const [certPem, keyPem] = await Promise.all([
      readFile(certPath, "utf8"),
      readFile(keyPath, "utf8"),
    ]);
    return { certPem, keyPem, fingerprint: fingerprintCertPem(certPem) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
    const generated = generateSelfSignedEcdsaCert(`Vorteo Host ${serverId}`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    await atomicWritePrivateFile(certPath, generated.certPem);
    await atomicWritePrivateFile(keyPath, generated.keyPem);
    return generated;
  }
}

export function encodeNodePairingToken(payload: NodePairingTokenPayload): string {
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  return `vnode1.${raw.toString("base64url")}`;
}
