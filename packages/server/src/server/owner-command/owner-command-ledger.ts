import { createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Logger } from "pino";
import { z } from "zod";

import {
  formatAgentMessage,
  formatOwnerCommandBody,
  ownerCommandTimelineItem,
  ownerCommandDeliveryNotice,
  OwnerCommandDelivery,
  type OwnerCommandDeliveryOutcome,
  type OwnerCommandRecords,
} from "../agent/agent-messages/index.js";
import type { AgentTimelineItem } from "../agent/agent-sdk-types.js";
import { readOwnerCommandProcessIdentity } from "./run-owner-command.js";

const common = { id: z.string().min(1), agentId: z.string().min(1), at: z.string() };
const ProcessIdentitySchema = z.object({
  pid: z.number().int().positive(),
  start: z.string().min(1),
});
const LineSchema = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("started"),
    ...common,
    command: z.string().min(1),
    cwd: z.string().min(1),
    submissionKey: z.string().optional(),
    /** Who asked, as transport admission established it. */
    clientId: z.string().optional(),
    credential: z.string().optional(),
  }),
  z.object({ event: z.literal("spawned"), ...common, process: ProcessIdentitySchema }),
  z.object({
    event: z.literal("finished"),
    ...common,
    outcome: z.enum(["exited", "timed-out", "failed", "canceled", "interrupted"]),
    exitCode: z.number().int().optional(),
    /** Digest of the record prepared for the agent, without the command output. */
    record: z.string().optional(),
    trackDelivery: z.literal(true).optional(),
    stoppedBeforeLaunch: z.literal(true).optional(),
  }),
  z.object({ event: z.literal("delivered"), ...common }),
  z.object({ event: z.literal("delivery-failed"), ...common }),
  z.object({ event: z.literal("delivery-unconfirmed"), ...common }),
]);
type Line = z.infer<typeof LineSchema>;
type StartedLine = Extract<Line, { event: "started" }>;
type FinishedLine = Extract<Line, { event: "finished" }>;
type DeliveryLine = Extract<
  Line,
  { event: "delivered" | "delivery-failed" | "delivery-unconfirmed" }
>;
type ProcessIdentity = z.infer<typeof ProcessIdentitySchema>;

interface CommandRecord {
  start: StartedLine;
  restored: boolean;
  finish?: FinishedLine;
  process?: ProcessIdentity;
  delivery?: DeliveryLine;
}

export interface OwnerCommandLedgerResult {
  outcome: "exited" | "timed-out" | "failed" | "canceled";
  exitCode?: number;
  output: string;
  /** Run from a code block in the agent's reply: the record says so. */
  origin?: "reply";
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** The daemon's durable command receipts and provenance for records issued to agents. */
export class OwnerCommandLedger implements OwnerCommandRecords {
  private readonly root: string;
  private readonly records = new Map<string, Map<string, CommandRecord>>();
  private readonly submissions = new Map<
    string,
    Map<string, { id: string; commandDigest: string }>
  >();
  private readonly survivingProcesses = new Map<string, ProcessIdentity[]>();
  private readonly unreadable = new Set<string>();
  private readonly writes = new Map<string, Promise<void>>();
  private readonly forgotten = new Set<string>();
  private rootUnavailable = false;

  constructor(
    paseoHome: string,
    private readonly now: () => Date = () => new Date(),
    private readonly logger?: Pick<Logger, "warn">,
    private readonly identifyProcess = readOwnerCommandProcessIdentity,
  ) {
    this.root = resolve(paseoHome, "owner-commands");
  }

  private file(agentId: string): string {
    return join(this.root, `${digest(agentId)}.jsonl`);
  }

  private remember(line: Line, restoring = false): void {
    if (line.event === "started") {
      const byId = this.records.get(line.agentId) ?? new Map<string, CommandRecord>();
      this.records.set(line.agentId, byId);
      byId.set(line.id, { start: line, restored: restoring });
      if (line.submissionKey !== undefined) {
        const byKey = this.submissions.get(line.agentId) ?? new Map();
        this.submissions.set(line.agentId, byKey);
        byKey.set(line.submissionKey, { id: line.id, commandDigest: digest(line.command) });
      }
      return;
    }
    const record = this.records.get(line.agentId)?.get(line.id);
    if (!record) return;
    switch (line.event) {
      case "spawned":
        record.process = line.process;
        break;
      case "finished":
        record.finish = line;
        if (line.outcome !== "interrupted") record.process = undefined;
        break;
      case "delivered":
      case "delivery-failed":
      case "delivery-unconfirmed":
        record.delivery = line;
        break;
    }
  }

  /** Call once before admitting a command or projecting a thread. */
  async load(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch (error) {
      if (!isMissing(error)) {
        this.rootUnavailable = true;
        this.logger?.warn({ file: basename(this.root) }, "Could not list owner command records");
      }
      return;
    }
    for (const name of names.filter((entry) => entry.endsWith(".jsonl"))) {
      let text: string;
      try {
        text = await readFile(join(this.root, name), "utf8");
      } catch (error) {
        if (!isMissing(error)) {
          this.unreadable.add(name);
          this.logger?.warn({ file: name }, "Could not read owner command records");
        }
        continue;
      }
      for (const row of text.split("\n")) {
        if (!row) continue;
        try {
          const line = LineSchema.safeParse(JSON.parse(row));
          if (line.success && this.file(line.data.agentId) === join(this.root, name)) {
            this.remember(line.data, true);
          }
        } catch {
          // A torn final line was never acknowledged as durable.
        }
      }
    }
    await this.recoverInterruptedCommands();
  }

  private async recoverInterruptedCommands(): Promise<void> {
    for (const [agentId, records] of this.records) {
      for (const record of records.values()) {
        const { start, finish, process } = record;
        if (!finish) await this.closeInterrupted(start);
        if (record.finish?.outcome === "interrupted" && process) {
          const identities = this.survivingProcesses.get(agentId) ?? [];
          identities.push(process);
          this.survivingProcesses.set(agentId, identities);
        }
      }
    }
  }

  private recoveredOutput(finish: FinishedLine): string {
    if (finish.outcome === "interrupted") return "";
    if (finish.stoppedBeforeLaunch) return "Stopped before it started.";
    return "This command's output is not saved, so it cannot be shown again. Its result comes from the server's record.";
  }

  private async closeInterrupted(start: StartedLine): Promise<void> {
    const { agentId, id } = start;
    const line = {
      event: "finished",
      id,
      agentId,
      outcome: "interrupted",
      at: this.now().toISOString(),
    } as const;
    try {
      await this.append(line);
    } catch {
      // Preserve a truthful projection while refusing writes to the unavailable ledger.
      const name = basename(this.file(agentId));
      this.remember(line);
      this.unreadable.add(name);
      this.logger?.warn({ file: name }, "Could not close an interrupted owner command record");
    }
  }

  private assertAvailable(agentId: string): void {
    if (this.forgotten.has(agentId)) throw new Error("The thread was deleted");
    if (this.rootUnavailable || this.unreadable.has(basename(this.file(agentId)))) {
      throw new Error("The server could not read this thread's command receipts.");
    }
  }

  findSubmission(agentId: string, key: string | undefined, command: string) {
    this.assertAvailable(agentId);
    if (key === undefined) return undefined;
    const stored = this.submissions.get(agentId)?.get(key);
    if (!stored) return undefined;
    return {
      id: stored.id,
      matches: stored.commandDigest === digest(command),
      stoppedBeforeLaunch:
        this.records.get(agentId)?.get(stored.id)?.finish?.stoppedBeforeLaunch === true,
    };
  }

  isInterrupted(agentId: string, commandId: string): boolean {
    return this.records.get(agentId)?.get(commandId)?.finish?.outcome === "interrupted";
  }

  async hasSurvivingCommand(agentId: string): Promise<boolean> {
    const candidates = this.survivingProcesses.get(agentId);
    for (const saved of candidates ?? []) {
      const live = await this.identifyProcess(saved.pid);
      if (live && live.start === saved.start) return true;
    }
    this.survivingProcesses.delete(agentId);
    return false;
  }

  private async append(line: Line): Promise<void> {
    const { agentId } = line;
    const previous = this.writes.get(agentId);
    const task = (async () => {
      await previous?.catch(() => undefined);
      this.assertAvailable(agentId);
      const created = await mkdir(this.root, { recursive: true, mode: 0o700 });
      const file = await open(this.file(agentId), "a", 0o600);
      try {
        // A delimiter before every record prevents a torn line from swallowing its successor.
        await file.writeFile(`\n${JSON.stringify(line)}\n`);
        await file.sync();
      } finally {
        await file.close();
      }
      if (line.event === "started" && process.platform !== "win32") {
        await this.syncDirectory(this.root);
        if (created) await this.syncDirectory(dirname(this.root));
      }
      this.remember(line);
    })();
    this.writes.set(agentId, task);
    try {
      await task;
    } finally {
      if (this.writes.get(agentId) === task) this.writes.delete(agentId);
    }
  }

  private async syncDirectory(path: string): Promise<void> {
    const folder = await open(path, "r");
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  }

  async begin(input: Omit<StartedLine, "event" | "at">): Promise<void> {
    await this.append({ event: "started", ...input, at: this.now().toISOString() });
  }

  async spawned(agentId: string, id: string, process: ProcessIdentity): Promise<void> {
    await this.append({ event: "spawned", agentId, id, process, at: this.now().toISOString() });
  }

  async finish(
    agentId: string,
    id: string,
    result: OwnerCommandLedgerResult & { command: string; cwd: string; stoppedBeforeLaunch?: true },
  ): Promise<void> {
    const lifecycle = this.records.get(agentId)?.get(id);
    if (!lifecycle || lifecycle.finish) throw new Error("No open owner command record to finish");
    const { outcome, exitCode } = result;
    const record =
      outcome === "canceled"
        ? undefined
        : formatAgentMessage({
            id,
            source: {
              kind: "owner-command",
              command: result.command,
              outcome,
              ...(exitCode !== undefined ? { exitCode } : {}),
              cwd: result.cwd,
            },
            text: formatOwnerCommandBody(result.output, result.origin),
          });
    await this.append({
      event: "finished",
      id,
      agentId,
      outcome,
      ...(exitCode !== undefined ? { exitCode } : {}),
      at: this.now().toISOString(),
      ...(record ? { record: digest(record), trackDelivery: true } : {}),
      ...(result.stoppedBeforeLaunch ? { stoppedBeforeLaunch: true } : {}),
    });
  }

  async settleDelivery(agentId: string, id: string, event: DeliveryLine["event"]): Promise<void> {
    if (!this.records.get(agentId)?.get(id)?.finish?.trackDelivery) return;
    await this.append({ event, agentId, id, at: this.now().toISOString() });
  }

  recoveryTimeline(agentId: string): readonly { timestamp: string; item: AgentTimelineItem }[] {
    const rows: { timestamp: string; item: AgentTimelineItem }[] = [];
    for (const { start, finish, delivery, restored } of this.records.get(agentId)?.values() ?? []) {
      rows.push({
        timestamp: start.at,
        item: ownerCommandTimelineItem({
          id: start.id,
          command: start.command,
          cwd: start.cwd,
          outcome: finish?.outcome ?? "running",
          exitCode: finish?.exitCode,
          output: finish ? this.recoveredOutput(finish) : "",
        }),
      });
      if (finish?.trackDelivery && delivery?.event !== "delivered" && (delivery || restored)) {
        rows.push({
          timestamp: delivery?.at ?? finish.at,
          item: ownerCommandDeliveryNotice(
            start.id,
            start.command,
            delivery?.event === "delivery-failed" ? "failed" : "unconfirmed",
          ),
        });
      }
    }
    return rows;
  }

  hasCommand(agentId: string, commandId: string): boolean {
    return this.records.get(agentId)?.has(commandId) ?? false;
  }

  isIssuedRecord(agentId: string, messageId: string, record: string): boolean {
    return this.records.get(agentId)?.get(messageId)?.finish?.record === digest(record);
  }

  permitDelivery(
    agentId: string,
    ids: readonly string[],
    onSettled?: (id: string, outcome: OwnerCommandDeliveryOutcome) => void,
  ): OwnerCommandDelivery {
    return new OwnerCommandDelivery(agentId, ids, onSettled);
  }

  takeDelivery(permit: unknown, agentId: string, messageId: string, record: string): boolean {
    return (
      permit instanceof OwnerCommandDelivery &&
      this.isIssuedRecord(agentId, messageId, record) &&
      permit.take(agentId, messageId)
    );
  }

  /** Remove this ledger. The separately persisted owner evidence is independent. */
  async forget(agentId: string): Promise<void> {
    this.forgotten.add(agentId);
    await this.writes.get(agentId)?.catch(() => undefined);
    await rm(this.file(agentId), { force: true });
    this.records.delete(agentId);
    this.submissions.delete(agentId);
    this.survivingProcesses.delete(agentId);
  }
}
