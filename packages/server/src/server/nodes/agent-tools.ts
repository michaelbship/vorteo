import { z } from "zod";
import { ensureValidJson } from "../json-utils.js";
import type { PaseoToolConfig, PaseoToolResult } from "../agent/tools/types.js";
import type { ExecutionNodeRegistry } from "./registry.js";

export type RegisterNodeToolFn = (
  name: string,
  config: PaseoToolConfig,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (input: any) => Promise<PaseoToolResult>,
) => void;

export interface ExecutionNodeToolScope {
  hostId: string;
  callerAgentId?: string;
  resolveScope?: () => {
    workspaceId?: string;
    attachedNodeIds?: string[];
    primaryNodeId?: string;
  };
}

export function registerExecutionNodeTools(
  registerTool: RegisterNodeToolFn,
  registry: ExecutionNodeRegistry,
  scope: ExecutionNodeToolScope,
): void {
  const assertAllowedNode = (nodeId: string): void => {
    const current = scope.resolveScope?.();
    if (current?.attachedNodeIds && current.attachedNodeIds.length > 0) {
      if (!current.attachedNodeIds.includes(nodeId)) {
        throw new Error(
          `Node "${nodeId}" is not attached to this workspace/thread (attached: ${current.attachedNodeIds.join(", ")})`,
        );
      }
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
      let all;
      if (input.refresh) {
        all = await registry.refreshNodes(input.nodeId);
      } else if (input.nodeId) {
        const one = await registry.getNode(input.nodeId);
        all = one ? [one] : [];
      } else {
        all = await registry.listNodes();
      }
      const filtered =
        current?.attachedNodeIds && current.attachedNodeIds.length > 0
          ? all.filter((n) => current.attachedNodeIds!.includes(n.nodeId))
          : all;
      return {
        content: [],
        structuredContent: ensureValidJson({
          primaryNodeId: current?.primaryNodeId ?? null,
          attachedNodeIds: current?.attachedNodeIds ?? null,
          nodes: filtered,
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
      const attribution = buildAttribution(input.transferId);
      const data =
        input.direction === "push"
          ? await registry.transferPush(
              input.nodeId,
              input.localPath,
              input.remotePath,
              attribution,
              {
                overwrite: input.overwrite,
                transferId: input.transferId,
              },
            )
          : await registry.transferPull(
              input.nodeId,
              input.remotePath,
              input.localPath,
              attribution,
            );
      return { content: [], structuredContent: ensureValidJson(data) };
    },
  );
}
