import { X509Certificate } from "node:crypto";
import { createServer, request } from "node:https";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { checkServerIdentity, TLSSocket } from "node:tls";
import type { IncomingMessage } from "node:http";
import { promisify } from "node:util";
import { z } from "zod";

const path = "/factory/private-plan/v1";
const byteLimit = 64 * 1024;
const timeout = 5_000;
const identity = z.string().regex(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/u);
const fingerprint = z.string().regex(/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/u);
const configSchema = z.strictObject({
  installation: identity,
  host: z.string().refine((value) => isIP(value) !== 0 && !["0.0.0.0", "::"].includes(value)),
  port: z.number().int().min(1).max(65535),
  ca: z.string().min(1),
  cert: z.string().min(1),
  key: z.string().min(1),
  peers: z.record(
    identity,
    z.strictObject({
      origin: z.url({ protocol: /^https$/ }),
      fingerprint,
    }),
  ),
});

interface PeerResponse {
  authenticatedPeer: string;
  payload: unknown;
}

type Handler = (peer: string, payload: unknown) => Promise<unknown>;

async function readBody(message: IncomingMessage): Promise<unknown> {
  const buffers: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of message) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > byteLimit) throw new Error("Factory private plan message exceeds its size bound.");
    buffers.push(buffer);
  }
  return JSON.parse(Buffer.concat(buffers).toString("utf8"));
}

/** Configuration and key material come from protected native Host state. */
export function createPrivatePlanPeer(
  rawConfig: unknown,
  serverId: string,
  verifyCustody: () => Promise<boolean> = async () => true,
) {
  const { installation, host, port, ca, cert, key, peers } = configSchema.parse(rawConfig);
  if (installation.split("/")[0] !== serverId)
    throw new Error("Factory private plan configuration names a different Host.");
  const ownFingerprint = new X509Certificate(cert).fingerprint256;
  const byFingerprint = new Map<string, string>();
  const origins = new Map<string, URL>();
  for (const [id, peer] of Object.entries(peers)) {
    const origin = new URL(peer.origin);
    if (
      id === installation ||
      origin.href !== origin.origin + "/" ||
      peer.fingerprint === ownFingerprint ||
      byFingerprint.has(peer.fingerprint)
    )
      throw new Error("Factory private plan peers require distinct identities and HTTPS origins.");
    byFingerprint.set(peer.fingerprint, id);
    origins.set(id, origin);
  }
  const tls = { ca, cert, key, minVersion: "TLSv1.3" as const, rejectUnauthorized: true };
  const revoked = new AbortController();
  let closeListener: (() => Promise<void>) | undefined;

  async function authorized(): Promise<boolean> {
    if (revoked.signal.aborted) return false;
    if (await verifyCustody().catch(() => false)) return !revoked.signal.aborted;
    revoked.abort();
    void closeListener?.().catch(() => {});
    return false;
  }

  return {
    installation,
    hasPeer: (id: string) => !revoked.signal.aborted && origins.has(id),
    async listen(handle: Handler): Promise<() => Promise<void>> {
      if (!(await authorized()) || closeListener)
        throw new Error("Factory private plan listener is unavailable.");
      const sockets = new Set<Duplex>();
      let closing: Promise<void> | undefined;
      const server = createServer(
        { ...tls, requestCert: true, handshakeTimeout: timeout },
        async (incoming, response) => {
          incoming.setTimeout(timeout, () => incoming.destroy());
          const socket = incoming.socket;
          const peer =
            socket instanceof TLSSocket && socket.authorized
              ? byFingerprint.get(socket.getPeerCertificate()?.fingerprint256)
              : undefined;
          if (!peer || incoming.method !== "POST" || incoming.url !== path) {
            response.writeHead(404).end();
            return;
          }
          try {
            if (!(await authorized()) || closing) return;
            const message = await readBody(incoming);
            if (!(await authorized()) || closing) return;
            const payload = await handle(peer, message);
            if (!(await authorized()) || closing) return;
            response
              .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
              .end(JSON.stringify(payload ?? null));
          } catch {
            response.writeHead(400).end();
          }
        },
      );
      function dispose(): Promise<void> {
        if (closing) return closing;
        closing = promisify(server.close.bind(server))().finally(() => {
          if (closeListener === dispose) closeListener = undefined;
        });
        for (const socket of sockets) socket.destroy();
        return closing;
      }
      closeListener = dispose;
      server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      server.requestTimeout = timeout;
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve();
        });
      }).catch((error: unknown) => {
        if (closeListener === dispose) closeListener = undefined;
        throw error;
      });
      if (!(await authorized())) throw new Error("Factory private plan listener lost custody.");
      return dispose;
    },
    async exchange(peer: string, payload: unknown): Promise<PeerResponse | null> {
      const origin = origins.get(peer);
      const expected = peers[peer]?.fingerprint;
      if (!origin || !expected || !(await authorized())) return null;
      const body = JSON.stringify(payload);
      if (!body || Buffer.byteLength(body) > byteLimit) return null;
      return new Promise<PeerResponse | null>((resolve, reject) => {
        const outgoing = request(
          new URL(path, origin),
          {
            ...tls,
            agent: false,
            signal: AbortSignal.any([revoked.signal, AbortSignal.timeout(timeout)]),
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
            },
            checkServerIdentity(hostname, remote) {
              const invalid = checkServerIdentity(hostname, remote);
              if (invalid) return invalid;
              if (remote.fingerprint256 !== expected)
                return new Error("Factory private plan peer certificate did not match enrollment.");
            },
          },
          (incoming) => {
            if (incoming.statusCode !== 200) {
              incoming.resume();
              resolve(null);
              return;
            }
            void (async () => {
              const value = await readBody(incoming);
              resolve((await authorized()) ? { authenticatedPeer: peer, payload: value } : null);
            })().catch(reject);
          },
        );
        outgoing.setTimeout(timeout, () =>
          outgoing.destroy(new Error("Factory private plan peer timed out.")),
        );
        outgoing.once("error", reject);
        outgoing.once("socket", (socket: TLSSocket) => {
          socket.once("secureConnect", () => {
            void (async () => {
              if ((await authorized()) && !outgoing.destroyed) outgoing.end(body);
            })().catch(reject);
          });
        });
      });
    },
  };
}

export type PrivatePlanPeer = ReturnType<typeof createPrivatePlanPeer>;
