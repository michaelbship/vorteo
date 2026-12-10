import { z } from "zod";
import type { GatewayListResult } from "@getpaseo/protocol/provider-gateway-test";

export type { GatewayListResult } from "@getpaseo/protocol/provider-gateway-test";

import { gatewayAddressAllowed } from "./gateway-address.js";

/** The part of fetch the client calls. Injected, so tests answer in memory. */
export type GatewayFetch = (
  url: string,
  init: {
    method: "GET";
    headers: Record<string, string>;
    signal: AbortSignal;
    redirect: "manual";
  },
) => Promise<Response>;

export interface GatewayClient {
  /** Asks the gateway which models it offers. Never throws, and never logs. */
  listModels(
    address: string,
    key: string,
    options: { plainHttp: boolean },
  ): Promise<GatewayListResult>;
}

export const GATEWAY_TIMEOUT_MS = 5_000;
/** The most of an answer read before it counts as a bad answer. */
export const GATEWAY_MAX_ANSWER_BYTES = 2 * 1024 * 1024;
export const GATEWAY_MAX_MODELS = 2_000;

/** A model id: 1 to 256 printable characters, no spaces. */
const MODEL_ID = /^[\x21-\x7e]{1,256}$/;
const ModelListSchema = z.object({
  data: z.array(z.object({ id: z.string().regex(MODEL_ID) })).max(GATEWAY_MAX_MODELS),
});

/** What an HTTP header value can carry without encoding. Every gateway key is of this kind. */
const HEADER_SAFE = /^[\x21-\x7e]+$/;

export function isGatewayKey(key: string): boolean {
  return HEADER_SAFE.test(key);
}

/**
 * The base an address names: http or https, no user or password, no query or fragment, no
 * trailing slash and no trailing `/v1` (people paste either form; Claude Code and this client both
 * add `/v1/...` themselves). Null when the text is not such an address.
 */
export function normalizeGatewayAddress(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname || url.username || url.password || url.search || url.hash) return null;
  const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "").replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

/** The answer's text, or null when it is larger than the limit. Stops reading at the limit. */
async function readBounded(response: Response, limit: number): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createGatewayClient(options: {
  fetch: GatewayFetch;
  timeoutMs?: number;
}): GatewayClient {
  const timeoutMs = options.timeoutMs ?? GATEWAY_TIMEOUT_MS;
  return {
    async listModels(address, key, { plainHttp }) {
      const base = normalizeGatewayAddress(address);
      if (!base) return { outcome: "unreachable" };
      if (!gatewayAddressAllowed(base, plainHttp)) return { outcome: "refused" };
      if (!isGatewayKey(key)) return { outcome: "key_rejected" };

      let response: Response;
      try {
        response = await options.fetch(`${base}/v1/models`, {
          method: "GET",
          headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(timeoutMs),
          // A redirect is answered as a bad answer, not followed: a key must not travel to a
          // host nobody typed.
          redirect: "manual",
        });
      } catch {
        // Refused, unresolvable, TLS failure or timeout. The error is dropped, not logged: it
        // can name the address, and nothing here may put a request's details in a log.
        return { outcome: "unreachable" };
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        return { outcome: "key_rejected" };
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        return { outcome: "bad_answer" };
      }
      let text: string | null;
      try {
        text = await readBounded(response, GATEWAY_MAX_ANSWER_BYTES);
      } catch {
        return { outcome: "unreachable" };
      }
      if (text === null) return { outcome: "bad_answer" };
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return { outcome: "bad_answer" };
      }
      const parsed = ModelListSchema.safeParse(body);
      if (!parsed.success) return { outcome: "bad_answer" };
      return { outcome: "ok", models: [...new Set(parsed.data.data.map((model) => model.id))] };
    },
  };
}

/** The client's sender over the platform's fetch. */
export function gatewaySender(fetchImplementation: typeof fetch): GatewayFetch {
  return (url, init) => fetchImplementation(url, init);
}
