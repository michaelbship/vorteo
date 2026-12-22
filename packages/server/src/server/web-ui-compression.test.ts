import zlib, { brotliDecompressSync, gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ExecutionInstallationSchema } from "@getpaseo/protocol/execution-installation";
import { prepareWebUiHtml } from "./web-ui.js";

const HTML =
  "<!doctype html><html><head></head><body>" +
  "bounded startup payload ".repeat(2000) +
  "</body></html>";
const LABEL = "fixture </script><script>private sentinel</script>";

const HAS_ZSTD =
  typeof Reflect.get(zlib, "zstdCompressSync") === "function" &&
  typeof Reflect.get(zlib, "zstdDecompressSync") === "function";

/** Node 22.15+/24 decodes zstd; the declared Node types predate it. */
function zstdDecompressSync(input: Buffer): Buffer {
  const decode: unknown = Reflect.get(zlib, "zstdDecompressSync");
  if (typeof decode !== "function") throw new Error("This Node has no zstd decoder");
  const output: unknown = Reflect.apply(decode, zlib, [input]);
  if (!Buffer.isBuffer(output)) throw new Error("zstd did not return bytes");
  return output;
}

async function response(acceptEncoding?: string) {
  return prepareWebUiHtml({
    html: HTML,
    label: LABEL,
    req: {
      protocol: "https",
      headers: { host: "fixture.invalid", "accept-encoding": acceptEncoding },
    },
  });
}

describe("final injected HTML content encoding", () => {
  const supportedEncodings: ReadonlyArray<readonly [string, (input: Buffer) => Buffer]> = [
    ...(HAS_ZSTD ? ([["zstd", zstdDecompressSync]] as const) : []),
    ["br", brotliDecompressSync],
    ["gzip", gunzipSync],
  ];

  it.each(supportedEncodings)(
    "compresses final injected bytes using %s without a second payload download",
    async (encoding, decode) => {
      const identity = await response();
      const encoded = await response(encoding);
      const decoded = decode(encoded.body);
      expect(encoded.status).toBe(200);
      expect(encoded.contentEncoding).toBe(encoding);
      expect(decoded).toEqual(identity.body);
      expect(encoded.body.length).toBeLessThan(identity.body.length / 4);
      expect(decoded.toString()).toContain("window.__PASEO_INITIAL_DAEMON_CONNECTION__");
      expect(decoded.toString()).toContain('"listen":"fixture.invalid:443"');
      expect(decoded.toString()).toContain('"useTls":true');
      expect(decoded.toString()).not.toContain(LABEL);
      expect(decoded.toString().match(/__PASEO_INITIAL_DAEMON_CONNECTION__/g)).toHaveLength(1);
    },
  );

  it.each([
    [undefined, null],
    ["", null],
    ["br, gzip", "br"],
    ["gzip, deflate, br, zstd", HAS_ZSTD ? "zstd" : "br"],
    ["zstd;q=0.5, br, gzip", "br"],
    ["br;q=0, gzip", "gzip"],
    ["gzip;q=0.5, identity;q=0", "gzip"],
    ["gzip;q=0.5", null],
    ["br;q=0.8, *;q=0.1", "br"],
    ["*;q=0.5, identity;q=0", HAS_ZSTD ? "zstd" : "br"],
    ["br;q=invalid, gzip", "gzip"],
  ])("negotiates %s with explicit exclusions and quality", async (header, expected) => {
    const result = await response(header);
    expect(result.status).toBe(200);
    expect(result.contentEncoding).toBe(expected);
  });

  it.each(["*;q=0", "identity;q=0,br;q=0,gzip;q=0,zstd;q=0"])(
    "refuses %s when no available representation is acceptable",
    async (header) => {
      const result = await response(header);
      expect(result.status).toBe(406);
      expect(result.contentEncoding).toBeNull();
      expect(result.body.length).toBe(0);
    },
  );

  it("preserves the installation descriptor in every encoding and does not inject a second hint", async () => {
    const installation = ExecutionInstallationSchema.parse({
      version: 1,
      installationId: "00000000-0000-4000-8000-000000000001",
      // Replacement patterns in an owner-chosen name must stay literal.
      name: "Lab $' $& $`",
      origin: "https://fixture.invalid",
      environments: [
        { kind: "host", serverId: "fixture-host", endpoint: "fixture.invalid/host", useTls: true },
        {
          kind: "container",
          serverId: "fixture-dev",
          endpoint: "fixture.invalid/dev",
          useTls: true,
        },
      ],
    });
    const descriptorEncodings = [undefined, ...(HAS_ZSTD ? ["zstd"] : []), "br", "gzip"] as const;
    for (const encoding of descriptorEncodings) {
      const result = await prepareWebUiHtml({
        html: HTML.replace("<head>", "<head><title>Vorteo</title>"),
        label: "fixture",
        installation,
        req: {
          protocol: "https",
          headers: { host: "fixture.invalid", "accept-encoding": encoding },
        },
      });
      let decoded = result.body;
      if (encoding === "br") decoded = brotliDecompressSync(decoded);
      if (encoding === "gzip") decoded = gunzipSync(decoded);
      if (encoding === "zstd") decoded = zstdDecompressSync(decoded);
      const descriptor = /__VORTEO_EXECUTION_INSTALLATION__=(.*?)<\/script>/.exec(
        decoded.toString(),
      )?.[1];
      expect(JSON.parse(descriptor ?? "null")).toEqual(installation);
      expect(decoded.toString()).not.toContain("__PASEO_INITIAL_DAEMON_CONNECTION__");
      expect(decoded.toString().match(/__VORTEO_EXECUTION_INSTALLATION__/g)).toHaveLength(1);
      expect(decoded.toString()).toContain("<title>Lab $' $&amp; $`</title>");
    }
  });
});
