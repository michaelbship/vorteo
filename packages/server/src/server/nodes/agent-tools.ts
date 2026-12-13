import { readlink, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { NodeSummary } from "@getpaseo/protocol/nodes";
import { z } from "zod";
import { ensureValidJson } from "../json-utils.js";
import type { PaseoToolConfig, PaseoToolResult } from "../agent/tools/types.js";
import type { ExecutionNodeRegistry } from "./registry.js";

const MAX_SYMLINK_DEPTH = 40;

export type RegisterNodeToolFn = (
  name: string,
  config: PaseoToolConfig,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (input: any) => Promise<PaseoToolResult>,
) => void;

export interface ExecutionNodeToolScope {
  hostId: string;
  paseoHome?: string;
  callerAgentId?: string;
  resolveScope?: () => {
    workspaceId?: string;
    workspaceCwd?: string;
    attachedNodeIds?: string[];
    primaryNodeId?: string;
  };
}

function expandTildePath(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function isSameOrDescendant(targetPath: string, rootPath: string): boolean {
  const normalizedRoot = path.resolve(rootPath);
  const normalizedTarget = path.resolve(targetPath);
  if (normalizedTarget === normalizedRoot) return true;
  const prefix = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : `${normalizedRoot}${path.sep}`;
  return normalizedTarget.startsWith(prefix);
}

async function resolveRealPathWithNonExistentTail(
  candidatePath: string,
  depth = 0,
): Promise<string> {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new Error(`node_transfer refused: symlink loop resolving "${candidatePath}"`);
  }
  const tail: string[] = [];
  let current = path.resolve(candidatePath);

  while (true) {
    try {
      const resolvedBase = await realpath(current);
      return tail.length > 0 ? path.join(resolvedBase, ...tail) : resolvedBase;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw err;
      }
      const redirected = await tryResolveDanglingSymlink(current, tail);
      if (redirected !== null) {
        return resolveRealPathWithNonExistentTail(redirected, depth + 1);
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return tail.length > 0 ? path.join(current, ...tail) : current;
      }
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

async function tryResolveDanglingSymlink(current: string, tail: string[]): Promise<string | null> {
  try {
    const linkTarget = await readlink(current);
    const targetAbs = path.resolve(path.dirname(current), linkTarget);
    return tail.length > 0 ? path.join(targetAbs, ...tail) : targetAbs;
  } catch {
    return null;
  }
}

async function assertNotDeniedSensitivePath(
  resolvedRealPath: string,
  originalPath: string,
  paseoHome?: string,
): Promise<void> {
  const segments = resolvedRealPath.split(path.sep);
  if (segments.includes(".ssh")) {
    throw new Error(
      `node_transfer refused: localPath "${originalPath}" targets a protected .ssh path`,
    );
  }
  const home = os.homedir();
  const deniedRoots = [path.join(home, ".ssh"), path.join(home, ".paseo")];
  if (paseoHome?.trim()) {
    deniedRoots.push(path.resolve(paseoHome));
  }
  for (const denied of deniedRoots) {
    const realDenied = await resolveRealPathWithNonExistentTail(denied);
    if (isSameOrDescendant(resolvedRealPath, realDenied)) {
      throw new Error(
        `node_transfer refused: localPath "${originalPath}" targets a protected Host directory`,
      );
    }
  }
}

export async function resolveConfinedLocalPath(
  localPath: string,
  options: { workspaceCwd?: string; callerAgentId?: string; paseoHome?: string },
): Promise<{ localPath: string; authorizedRoot: string }> {
  const expanded = expandTildePath(localPath);
  if (!expanded) {
    throw new Error("node_transfer refused: localPath cannot be empty");
  }
  const workspaceCwd = options.workspaceCwd?.trim();
  if (!workspaceCwd) {
    throw new Error("node_transfer refused: caller workspace directory is unavailable");
  }
  const candidate = !path.isAbsolute(expanded)
    ? path.resolve(workspaceCwd, expanded)
    : path.resolve(expanded);
  const resolvedRealPath = await resolveRealPathWithNonExistentTail(candidate);

  await assertNotDeniedSensitivePath(resolvedRealPath, localPath, options.paseoHome);

  const realWorkspaceRoot = await resolveRealPathWithNonExistentTail(path.resolve(workspaceCwd));
  if (!isSameOrDescendant(resolvedRealPath, realWorkspaceRoot)) {
    throw new Error(
      `node_transfer refused: localPath "${localPath}" resolves outside the caller workspace`,
    );
  }

  return { localPath: resolvedRealPath, authorizedRoot: realWorkspaceRoot };
}

async function resolveStatusNodes(
  registry: ExecutionNodeRegistry,
  input: { nodeId?: string; refresh?: boolean },
  attached: readonly string[],
): Promise<NodeSummary[]> {
  if (attached.length === 0) {
    return [];
  }
  if (input.refresh) {
    if (input.nodeId) return registry.refreshNodes(input.nodeId);
    return registry.refreshNodesByIds(attached);
  }
  if (input.nodeId) {
    const one = await registry.getNode(input.nodeId);
    return one ? [one] : [];
  }
  const all = await registry.listNodes();
  return all.filter((n) => attached.includes(n.nodeId));
}

export function registerExecutionNodeTools(
  registerTool: RegisterNodeToolFn,
  registry: ExecutionNodeRegistry,
  scope: ExecutionNodeToolScope,
): void {
  const getAttachedNodeIds = (): string[] => {
    const current = scope.resolveScope?.();
    if (!Array.isArray(current?.attachedNodeIds)) {
      return [];
    }
    return current.attachedNodeIds.filter((id) => id.trim().length > 0);
  };

  const assertAllowedNode = (nodeId: string): void => {
    const attached = getAttachedNodeIds();
    if (!attached.includes(nodeId)) {
      const detail =
        attached.length > 0 ? `attached: ${attached.join(", ")}` : "no execution nodes attached";
      throw new Error(`Node "${nodeId}" is not attached to this workspace/thread (${detail})`);
    }
  };

  const buildAttribution = (requestId?: string) => {
    const current = scope.resolveScope?.();
    return {
      hostId: scope.hostId,
      workspaceId: current?.workspaceId,
      agentId: scope.callerAgentId,
      threadId: scope.callerAgentId,
      requestId,
    };
  };

  registerTool(
    "node_status",
    {
      title: "Execution node status",
      description:
        "Inspect linked Execution Nodes (vorteo-node daemons): online status, OS/arch, live CPU load, free/reserved RAM, GPU, disk space, installed toolchains, queue depth, and DRF fair-share standing.",
      inputSchema: {
        nodeId: z
          .string()
          .optional()
          .describe("Optional single nodeId to query; omit to list all allowed nodes."),
        refresh: z
          .boolean()
          .optional()
          .describe("When true, polls live telemetry from the node(s) before returning."),
      },
    },
    async (input: { nodeId?: string; refresh?: boolean }) => {
      if (input.nodeId) assertAllowedNode(input.nodeId);
      const current = scope.resolveScope?.();
      const attached = getAttachedNodeIds();
      const nodes = await resolveStatusNodes(registry, input, attached);
      const primaryNodeId =
        current?.primaryNodeId && attached.includes(current.primaryNodeId)
          ? current.primaryNodeId
          : null;
      return {
        content: [],
        structuredContent: ensureValidJson({
          primaryNodeId,
          attachedNodeIds: attached,
          nodes,
        }),
      };
    },
  );

  registerTool(
    "node_exec",
    {
      title: "Run command on execution node",
      description:
        "Start, wait on (bounded <=50s with incremental logs), list, or cancel managed shell/program jobs on a linked Execution Node with DRF fair-share priority and memory admission.",
      inputSchema: {
        nodeId: z.string().describe("Target Execution Node ID from node_status."),
        action: z.enum(["start", "wait", "list", "cancel"]).describe("Job operation to perform."),
        command: z.string().optional().describe("Shell command to run (for action=start)."),
        argv: z
          .array(z.string())
          .optional()
          .describe("Direct executable argv without shell (for action=start)."),
        cwd: z
          .string()
          .optional()
          .describe("Working directory on the node (defaults to granted root)."),
        env: z.record(z.string(), z.string()).optional().describe("Extra environment variables."),
        memoryMiB: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Declared memory budget in MiB."),
        priority: z
          .enum(["urgent", "normal", "background"])
          .optional()
          .describe("Fair-share priority class (2x / 1x / 0.5x)."),
        localRank: z
          .number()
          .int()
          .optional()
          .describe("Reorders only your own tenant queue (lower runs first)."),
        restartable: z
          .boolean()
          .optional()
          .describe("Whether this job can safely be requeued if memory is reclaimed."),
        idempotencyKey: z
          .string()
          .optional()
          .describe("Stable key to deduplicate retries on action=start."),
        timeoutSec: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Job timeout (start) or poll wait <=50s (wait)."),
        jobId: z.string().optional().describe("Job ID (required for wait and cancel)."),
        logOffset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Byte offset for incremental log reads (wait)."),
      },
    },
    async (input: {
      nodeId: string;
      action: "start" | "wait" | "list" | "cancel";
      command?: string;
      argv?: string[];
      cwd?: string;
      env?: Record<string, string>;
      memoryMiB?: number;
      priority?: "urgent" | "normal" | "background";
      localRank?: number;
      restartable?: boolean;
      idempotencyKey?: string;
      timeoutSec?: number;
      jobId?: string;
      logOffset?: number;
    }) => {
      assertAllowedNode(input.nodeId);
      let data: unknown;
      if (input.action === "start") {
        data = await registry.execStart(input.nodeId, {
          attribution: buildAttribution(input.idempotencyKey),
          idempotencyKey: input.idempotencyKey,
          command: input.command,
          argv: input.argv,
          cwd: input.cwd,
          env: input.env,
          memoryMiB: input.memoryMiB,
          priority: input.priority ?? "normal",
          localRank: input.localRank,
          restartable: input.restartable,
          timeoutSec: input.timeoutSec,
        });
      } else if (input.action === "wait") {
        if (!input.jobId) throw new Error("jobId is required for action=wait");
        data = await registry.execWait(input.nodeId, {
          jobId: input.jobId,
          logOffset: input.logOffset ?? 0,
          timeoutSec: Math.min(50, input.timeoutSec ?? 30),
        });
      } else if (input.action === "list") {
        data = await registry.execList(input.nodeId);
      } else {
        if (!input.jobId) throw new Error("jobId is required for action=cancel");
        data = await registry.execCancel(input.nodeId, input.jobId);
      }
      return { content: [], structuredContent: ensureValidJson(data) };
    },
  );

  registerTool(
    "node_fs",
    {
      title: "Scoped remote filesystem on execution node",
      description:
        "List, stat, read, write, edit, glob, search, mkdir, or delete files on a linked Execution Node within its locally granted profile boundary.",
      inputSchema: {
        nodeId: z.string().describe("Target Execution Node ID from node_status."),
        action: z.enum([
          "list",
          "stat",
          "read",
          "write",
          "edit",
          "glob",
          "search",
          "mkdir",
          "delete",
        ]),
        path: z.string().describe("Absolute or node-default-root-relative path on the node."),
        content: z.string().optional().describe("File content (action=write)."),
        oldText: z.string().optional().describe("Exact text to replace (action=edit)."),
        newText: z.string().optional().describe("Replacement text (action=edit)."),
        replaceAll: z.boolean().optional().describe("Replace all matches (action=edit)."),
        pattern: z.string().optional().describe("Glob filename pattern (action=glob)."),
        query: z.string().optional().describe("Case-insensitive substring query (action=search)."),
        startLine: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("1-based start line (action=read)."),
        endLine: z.number().int().positive().optional().describe("1-based end line (action=read)."),
        maxEntries: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Result cap for list/glob/search."),
      },
    },
    async (input: Record<string, unknown> & { nodeId: string }) => {
      assertAllowedNode(input.nodeId);
      const { nodeId, ...rest } = input;
      const data = await registry.fsOp(nodeId, {
        attribution: buildAttribution(),
        ...rest,
      });
      return { content: [], structuredContent: ensureValidJson(data) };
    },
  );

  registerTool(
    "node_transfer",
    {
      title: "Resumable SHA-256 file transfer with execution node",
      description:
        "Stream large files (including multi-GB 4K renders and build artifacts) between this Host and a linked Execution Node with 4 MiB chunked resume and SHA-256 verification.",
      inputSchema: {
        nodeId: z.string().describe("Target Execution Node ID from node_status."),
        direction: z.enum(["push", "pull"]).describe("push: Host -> Node; pull: Node -> Host."),
        localPath: z.string().describe("Absolute path on this Host."),
        remotePath: z.string().describe("Path on the target Execution Node."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Allow overwriting destination file (default true for push)."),
        transferId: z
          .string()
          .optional()
          .describe("Optional stable transfer ID for resuming an interrupted push."),
      },
    },
    async (input: {
      nodeId: string;
      direction: "push" | "pull";
      localPath: string;
      remotePath: string;
      overwrite?: boolean;
      transferId?: string;
    }) => {
      assertAllowedNode(input.nodeId);
      const current = scope.resolveScope?.();
      const confined = await resolveConfinedLocalPath(input.localPath, {
        workspaceCwd: current?.workspaceCwd,
        callerAgentId: scope.callerAgentId,
        paseoHome: scope.paseoHome,
      });
      const attribution = buildAttribution(input.transferId);
      const data =
        input.direction === "push"
          ? await registry.transferPush(
              input.nodeId,
              confined.localPath,
              input.remotePath,
              attribution,
              {
                overwrite: input.overwrite,
                transferId: input.transferId,
                authorizedRoot: confined.authorizedRoot,
              },
            )
          : await registry.transferPull(
              input.nodeId,
              input.remotePath,
              confined.localPath,
              attribution,
              {
                overwrite: input.overwrite,
                authorizedRoot: confined.authorizedRoot,
              },
            );
      return { content: [], structuredContent: ensureValidJson(data) };
    },
  );
}
