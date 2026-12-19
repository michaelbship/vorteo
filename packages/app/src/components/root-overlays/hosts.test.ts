import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const configPath = require.resolve("../../../metro.config.cjs");
const originModulePath = fileURLToPath(new URL("../../app/_layout.tsx", import.meta.url));
const hostModule = fileURLToPath(new URL("./hosts", import.meta.url));

it.each([
  ["web", "web", "hosts.web.tsx"],
  ["electron", "web", "hosts.web.tsx"],
  ["ios", "ios", "hosts.tsx"],
  ["android", "android", "hosts.tsx"],
])("resolves the platform overlay hosts for %s", (variant, platform, filename) => {
  const originalConfig = require.cache[configPath];
  vi.stubEnv("PASEO_WEB_PLATFORM", variant);
  delete require.cache[configPath];

  try {
    const { resolver } = require(configPath);
    const result = resolver.resolveRequest(
      {
        assetExts: new Set(resolver.assetExts),
        sourceExts: resolver.sourceExts,
        originModulePath,
        preferNativePlatform: platform !== "web",
        getPackageForModule: () => null,
        fileSystemLookup(file: string) {
          const info = statSync(file, { throwIfNoEntry: false });
          if (!info) return { exists: false };
          return { exists: true, type: info.isDirectory() ? "d" : "f", realPath: file };
        },
      },
      hostModule,
      platform,
    );
    expect(result.filePath).toBe(fileURLToPath(new URL(filename, import.meta.url)));
  } finally {
    delete require.cache[configPath];
    if (originalConfig) require.cache[configPath] = originalConfig;
    vi.unstubAllEnvs();
  }
});

it("keeps the web host confirmation sheet eager, because it answers a waiting request", async () => {
  const webHosts = await import("./hosts.web");
  const sheet = await import("@/hosts/host-confirmation-sheet");
  expect(webHosts.HostConfirmationSheet).toBe(sheet.HostConfirmationSheet);
}, 60_000);
