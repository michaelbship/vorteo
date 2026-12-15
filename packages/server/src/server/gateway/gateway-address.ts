/**
 * Whether a gateway key may be sent to this address. Over https always. Over plain http only to
 * this machine, or when the account carries the owner's opt-in (`gateway.plainHttp`), which the
 * form sets after showing that the key would travel unencrypted.
 */
export function gatewayAddressAllowed(address: string, plainHttp: boolean): boolean {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  return plainHttp || isLoopback(url.hostname);
}

/** Only the names a proxy bypass list conventionally holds, so plain http never reaches a proxy. */
function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}
