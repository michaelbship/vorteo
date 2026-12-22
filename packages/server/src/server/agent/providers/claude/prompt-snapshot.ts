import { promises as fs } from "node:fs";

import { getProviderProbeCwd } from "../../../../utils/provider-probe-cwd.js";
import { execCommand } from "../../../../utils/spawn.js";
import {
  createProviderEnvSpec,
  type ProviderRuntimeSettings,
} from "../../provider-launch-config.js";
import type { ClaudeOptions } from "./query.js";

/**
 * Claude Code records a thread's system prompt and tool descriptions on its first request and
 * sends that record on every later request and resume, whatever a later launch passes. Paseo
 * passes its instructions at launch, so a recorded thread would keep those of the day it was
 * created. This launch argument set to "off" makes Claude Code render the prompt from the
 * current launch and leave a record already in the transcript unread.
 */
export const PROMPT_SNAPSHOT_ARG = "system-prompt-snapshot";

const HELP_TIMEOUT_MS = 5_000;
// A start too slow to answer, such as on a busy machine, is asked again after this long.
const RETRY_UNREADABLE_HELP_MS = 60_000;

/** Turns the prompt record off unless the user's own launch argument already decides it. */
export function withoutPromptSnapshot(options: ClaudeOptions): ClaudeOptions {
  if (options.extraArgs?.[PROMPT_SNAPSHOT_ARG] !== undefined) return options;
  return { ...options, extraArgs: { ...options.extraArgs, [PROMPT_SNAPSHOT_ARG]: "off" } };
}

export interface PromptSnapshotArgCheck {
  runtimeSettings?: ProviderRuntimeSettings;
  timeoutMs?: number;
}

interface HelpAnswer {
  file: string;
  accepted: Promise<boolean>;
  /** Set once the help text turned out unreadable; the answer stands until then. */
  askAgainAt: number | null;
}

/**
 * Whether an executable's own help lists the argument. A Claude Code that does not know it
 * refuses to start when given it, so the answer decides whether a launch may send it. Each
 * executable file is asked once and launches share that answer; one that cannot be read, fails
 * or does not answer in time counts as not accepting it.
 */
export class PromptSnapshotArgProbe {
  // Keyed by executable path and invalidated when the file changes, so an upgrade is seen at once.
  private readonly answers = new Map<string, HelpAnswer>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  async accepts(executable: string, check: PromptSnapshotArgCheck = {}): Promise<boolean> {
    let file: string;
    try {
      const info = await fs.stat(executable);
      file = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    } catch {
      return false;
    }
    const known = this.answers.get(executable);
    if (known?.file === file && (known.askAgainAt === null || this.now() < known.askAgainAt)) {
      return known.accepted;
    }

    const answer: HelpAnswer = { file, accepted: Promise.resolve(false), askAgainAt: null };
    answer.accepted = readHelp(executable, check).then((help) => {
      if (help === null) answer.askAgainAt = this.now() + RETRY_UNREADABLE_HELP_MS;
      return help ? listsOption(help, PROMPT_SNAPSHOT_ARG) : false;
    });
    this.answers.set(executable, answer);
    return answer.accepted;
  }
}

/** The exact option, not a longer one that starts with it (`--name` then space, `=`, `,` or end). */
function listsOption(help: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[\\s,])--${escaped}(?=[\\s=,]|$)`, "m").test(help);
}

async function readHelp(executable: string, check: PromptSnapshotArgCheck): Promise<string | null> {
  try {
    const { stdout } = await execCommand(executable, ["--help"], {
      cwd: await getProviderProbeCwd(),
      ...createProviderEnvSpec({ runtimeSettings: check.runtimeSettings }),
      timeout: check.timeoutMs ?? HELP_TIMEOUT_MS,
    });
    return stdout;
  } catch {
    // Not runnable, a non-zero exit or no answer in time: a launch must not wait on or fail from
    // this question, so the executable is treated as one that does not know the argument.
    return null;
  }
}
