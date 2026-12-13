import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";

interface ProviderHome {
  TMPDIR: string;
  TEMP: string;
  TMP: string;
  HOME: string;
  USERPROFILE: string;
  PATH: string;
  PASEO_HOME: string;
  CLAUDE_CONFIG_DIR: string;
  CODEX_HOME: string;
}

// Provider clients read account state before calling their injected adapters.
// These tests run sequentially in their own Vitest fork.
export async function withProviderHome<T>(run: (env: ProviderHome) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "provider-home-"));
  const originalEnv = process.env;
  try {
    const env: ProviderHome = {
      TMPDIR: home,
      TEMP: home,
      TMP: home,
      HOME: home,
      USERPROFILE: home,
      PATH: join(home, "bin"),
      PASEO_HOME: join(home, "paseo"),
      CLAUDE_CONFIG_DIR: join(home, "claude"),
      CODEX_HOME: join(home, "codex"),
    };
    // os.homedir() reads the native environment as well.
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    // These synthetic keys stand for the host's environment. The temporary home must hide them,
    // so a test that sees them in a provider's environment has leaked the host's credentials.
    vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-parent-key");
    vi.stubEnv("OPENAI_API_KEY", "synthetic-parent-key");
    process.env = { ...env };
    await mkdir(env.CLAUDE_CONFIG_DIR);
    await mkdir(env.PATH);
    await mkdir(env.CODEX_HOME);
    return await run(env);
  } finally {
    process.env = originalEnv;
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
}
