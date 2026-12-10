import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Claude flags the SDK fills with inline JSON. `--mcp-config` carries every MCP server's
 * headers, including the daemon's agent-tool bearer token, and `--settings` can carry a
 * settings `env` block. A command line is readable by every account on the machine, so these
 * values go into private files and Claude, which reads either flag as "file or JSON", gets
 * the path instead.
 */
const FILE_BACKED_FLAGS = ["--mcp-config", "--settings"] as const;

export interface ClaudeLaunchConfigFiles {
  args: string[];
  /** Removes the launch's private folder. Safe to call more than once. */
  cleanup: () => void;
}

function isInlineJson(value: string): boolean {
  return value.trimStart().startsWith("{");
}

/**
 * Rewrites inline JSON values of the file-backed flags, in both the `--flag value` and the
 * `--flag=value` forms, into 0600 files inside a fresh 0700 folder owned by this account.
 * Arguments without such a value are returned unchanged and no folder is made.
 */
export function moveInlineClaudeConfigToFiles(args: readonly string[]): ClaudeLaunchConfigFiles {
  const folder: { path: string | null; files: number } = { path: null, files: 0 };
  const removeFolder = () => {
    if (folder.path) rmSync(folder.path, { recursive: true, force: true });
  };
  const writePrivateFile = (flag: string, content: string): string => {
    // mkdtemp makes the folder 0700; "wx" refuses to reuse a file someone planted.
    folder.path ??= mkdtempSync(path.join(tmpdir(), "paseo-claude-launch-"));
    folder.files += 1;
    const filePath = path.join(folder.path, `${flag.replace(/^-+/, "")}-${folder.files}.json`);
    writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    return filePath;
  };

  const rewritten: string[] = [];
  try {
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index]!;
      const flag = FILE_BACKED_FLAGS.find(
        (candidate) => arg === candidate || arg.startsWith(`${candidate}=`),
      );
      if (!flag) {
        rewritten.push(arg);
        continue;
      }
      if (arg === flag) {
        const value = args[index + 1];
        rewritten.push(arg);
        if (value !== undefined && isInlineJson(value)) {
          rewritten.push(writePrivateFile(flag, value));
          index += 1;
        }
        continue;
      }
      const value = arg.slice(flag.length + 1);
      rewritten.push(isInlineJson(value) ? `${flag}=${writePrivateFile(flag, value)}` : arg);
    }
  } catch (error) {
    removeFolder();
    throw error;
  }
  return { args: rewritten, cleanup: removeFolder };
}
