import { randomUUID } from "node:crypto";
import type { QueueItem, QueueOperation, QueueSnapshot } from "@getpaseo/protocol/message-queue";
import { QueueAttachmentStore } from "./attachments.js";
import { MessageQueueStore, QueueStoreError, type QueueMutationOptions } from "./store.js";
import { QueueDeliveryWorker, type QueueDeliveryPort } from "./delivery.js";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { answerMessageId } from "../agent/questions/model.js";

type QueueListener = (snapshot: QueueSnapshot) => void;

/** One instance belongs to the daemon. Subscriptions never own stored messages. */
/**
 * It does not say the Host restarted: the installation may have been cancelled after the stop.
 */
const STOPPED_FOR_INSTALL =
  "Your previous turn was stopped for an installation after its wind-down time ended. Check what that turn left unfinished, then continue the work from your saved notes, following the owner's latest instructions.";

export class MessageQueueService {
  private readonly restartOwner = randomUUID();
  private readonly listeners = new Map<string, Set<QueueListener>>();
  private readonly queuedAgents = new Set<string>();
  private closed = false;
  private readonly automaticAdmissionEpoch = new Map<string, number>();
  private readonly automaticAdmissionBusy = new Map<string, number>();
  private initialization: Promise<void> | null = null;
  private delivery: QueueDeliveryWorker | null = null;
  private deliveryPort: Omit<QueueDeliveryPort, "changed"> | null = null;
  private readonly stopGenerations = new Map<string, number>();
  private readonly acceptedListeners = new Set<(agentId: string, item: QueueItem) => void>();
  constructor(
    private readonly store: MessageQueueStore,
    private readonly attachments: QueueAttachmentStore,
  ) {
    store.onAccepted = (agentId, item) => {
      for (const listener of this.acceptedListeners) listener(agentId, item);
    };
  }

  /** Observe every committed acceptance, including steered items and repaired restarts. */
  onMessageAccepted(listener: (agentId: string, item: QueueItem) => void): () => void {
    this.acceptedListeners.add(listener);
    return () => this.acceptedListeners.delete(listener);
  }

  async startDelivery(port: Omit<QueueDeliveryPort, "changed">): Promise<void> {
    await this.initialize();
    if (this.delivery) throw new Error("Queue delivery is already started");
    this.deliveryPort = port;
    this.delivery = new QueueDeliveryWorker(this.store, {
      ...port,
      prepare: async (...args) => {
        if (await this.restartContinuationHeld(args[0])) return false;
        return port.prepare(...args);
      },
      complete: async (...args) => {
        if (await this.restartContinuationHeld(args[0])) return;
        await port.complete?.(...args);
      },
      changed: (snapshot) => this.publish(snapshot),
    });
    const stored = await this.store.listAgentIds();
    const held = (await port.recoveryAgentIds?.()) ?? [];
    for (const agentId of new Set([...stored, ...held])) void this.delivery.wake(agentId);
  }

  captureRestartContinuation(agentId: string, requestId: string): Promise<void> {
    // Revoke pending automatic dispatch before initialization or the store lane yields.
    return this.trackQueueMutation(agentId, async () => {
      await this.initialize();
      await this.store.captureRestartContinuation(agentId, requestId, this.restartOwner);
    });
  }

  async restartContinuationReleased(requestId: string): Promise<boolean> {
    await this.initialize();
    for (const id of await this.store.listAgentIds()) {
      const retained = await this.store.restartContinuation(id);
      if (retained?.requestId === requestId && retained.phase !== "held") return true;
    }
    return false;
  }

  async abandonRestartContinuation(agentId: string): Promise<void> {
    await this.store.abandonRestartContinuation(agentId);
    this.publish(await this.store.read(agentId));
  }

  async restartContinuationHeld(agentId: string): Promise<boolean> {
    return (await this.store.restartContinuation(agentId))?.phase === "held";
  }

  /** steered names agents asked to stop and save work; they keep their nudge on cancellation. */
  async releaseRestartContinuation(
    requestId: string,
    outcome: "ready" | "cancelled",
    steered: ReadonlySet<string> = new Set(),
  ): Promise<boolean> {
    await this.initialize();
    const agents = await this.store.listAgentIds();
    const matching: string[] = [];
    for (const id of agents) {
      const retained = await this.store.restartContinuation(id);
      if (retained?.requestId === requestId) matching.push(id);
    }
    // Any lifetime may release: a cancelled cause from a dead owner still lets tasks continue.
    for (const id of matching)
      await this.store.releaseRestartContinuation(id, {
        requestId,
        owner: this.restartOwner,
        outcome,
        keepContinuation: steered.has(id),
      });
    for (const id of matching) {
      this.publish(await this.store.read(id));
      void this.delivery?.wake(id);
    }
    return true;
  }

  /** Wake released tasks after their daemon admission barrier is gone, including unloaded ones. */
  async wakeRestartContinuation(requestId: string): Promise<void> {
    for (const id of await this.store.listAgentIds()) {
      if ((await this.store.restartContinuation(id))?.requestId === requestId)
        void this.delivery?.wake(id);
    }
  }

  /**
   * The stable operation ID makes a retried answer enqueue at most once.
   * Answered questions jump ahead of ordinary queued messages so an answer that
   * cannot steer into an active turn runs first as soon as the turn ends.
   */
  async queueQuestionAnswer(agentId: string, questionId: string, text: string): Promise<void> {
    const id = answerMessageId(questionId);
    await this.trackQueueMutation(agentId, () =>
      this.mutateQueued(
        agentId,
        {
          kind: "enqueue",
          operationId: id,
          messageId: id,
          attachments: [],
          text,
        },
        undefined,
        { insertAtFront: true },
      ),
    );
  }

  /**
   * Queue a message from the owner that did not come through the composer, such as
   * preview feedback. The caller's stable ID makes a retry enqueue at most once.
   */
  async queueOwnerMessage(agentId: string, messageId: string, text: string): Promise<void> {
    await this.mutate(agentId, {
      kind: "enqueue",
      operationId: messageId,
      messageId,
      attachments: [],
      text,
    });
  }

  /**
   * Steers one queued message into the active turn under a persisted claim, so a restart
   * mid-steer reconciles it from provider history like any other dispatch. `steer` returns
   * null only when the provider certainly did not take the message, which returns it to the
   * queue for normal delivery; a thrown steer is uncertain until provider history decides.
   * The named claim ignores a queue pause, which holds back only ordinary delivery.
   */
  async steerQueuedMessage(
    agentId: string,
    messageId: string,
    steer: (item: QueueItem) => Promise<{ turnId: string } | null>,
  ): Promise<"accepted" | "queued"> {
    await this.initialize();
    if (this.switching.has(agentId)) return "queued";
    const item = await this.store.claim(agentId, messageId);
    if (item?.delivery.status !== "dispatching") return "queued";
    this.publish(await this.store.read(agentId));
    let accepted: { turnId: string } | null;
    try {
      accepted = await steer(item);
    } catch (error) {
      // The provider may hold the message even though its acknowledgement failed, so only
      // provider history may decide. A confirmed refusal returns null instead of throwing.
      const reason = error instanceof Error ? error.message : "The steer could not be confirmed.";
      this.publish(
        await this.store.settle({
          agentId,
          messageId,
          attemptId: item.delivery.attemptId,
          outcome: { status: "uncertain", reason: reason.slice(0, 4000) },
        }),
      );
      this.wake(agentId);
      return "queued";
    }
    if (accepted) {
      this.publish(
        await this.store.settle({
          agentId,
          messageId,
          attemptId: item.delivery.attemptId,
          outcome: { status: "accepted", turnId: accepted.turnId },
        }),
      );
      return "accepted";
    }
    this.publish(await this.store.release(agentId, item));
    this.wake(agentId);
    return "queued";
  }

  /**
   * Queues the prompt that resumes an agent after the restart hold. `interrupted` says what the
   * restart takes from it: a running turn, or background work an idle thread was waiting on.
   */
  async queueRestartContinuation(
    agentId: string,
    requestId: string,
    interrupted: "turn" | "background" = "turn",
  ): Promise<void> {
    const retained = await this.store.restartContinuation(agentId);
    if (retained?.requestId === requestId && (retained.phase !== "held" || retained.abandoned))
      return;

    const snapshot = await this.read(agentId);
    // Existing queued work already supplies continuation. User-paused queues stay paused.
    if (snapshot.paused || snapshot.items.length) return;
    const id = `restart-${requestId}-${agentId}`;
    await this.mutate(agentId, {
      kind: "enqueue",
      operationId: id,
      messageId: id,
      attachments: [],
      text:
        interrupted === "background"
          ? "An installation restart was scheduled while this thread was waiting on background tasks, such as background shells, monitors and subagents. A restart stops them. Check whether each is still running or finished, and restart any you still need, following the owner's latest instructions."
          : "The installation restart hold has ended. Continue the work you saved for this restart, following the owner's latest instructions.",
    });
  }

  /**
   * Makes sure an agent whose turn an installation stopped is told why when it resumes. The
   * continuation queued when the hold began is reworded; an agent that has other queued work,
   * and so got none, gets this one at the front. A paused queue is left as the owner paused it,
   * and the caller must not promise a resume. A turn the owner stopped gets nothing.
   */
  async queueStoppedRestartContinuation(
    agentId: string,
    requestId: string,
  ): Promise<"queued" | "paused" | "none"> {
    const retained = await this.store.restartContinuation(agentId);
    if (retained?.requestId === requestId && retained.abandoned) return "none";
    const id = `restart-${requestId}-${agentId}`;
    const snapshot = await this.read(agentId);
    const item = snapshot.items.find((queued) => queued.id === id);
    const content = { attachments: [], text: STOPPED_FOR_INSTALL };
    // A repeated stop finds the text already there; the same edit twice would conflict.
    if (item?.text === STOPPED_FOR_INSTALL) return snapshot.paused ? "paused" : "queued";
    if (snapshot.paused && !item) return "paused";
    if (item)
      await this.mutate(agentId, {
        kind: "edit",
        operationId: `${id}-stopped-${item.revision}`,
        messageId: id,
        expectedRevision: item.revision,
        ...content,
      });
    else
      await this.trackQueueMutation(agentId, () =>
        this.mutateQueued(
          agentId,
          { kind: "enqueue", operationId: id, messageId: id, ...content },
          undefined,
          { insertAtFront: true },
        ),
      );
    return snapshot.paused ? "paused" : "queued";
  }

  /**
   * Continues an agent whose hosted session ended with the session host, the way a restart
   * continuation would: after an interrupted turn, or after background work the agent was
   * waiting on stopped with the host. Existing queued work already supplies continuation.
   */
  async queueHostedSessionContinuation(
    agentId: string,
    cause: string,
    interrupted: "turn" | "background" = "turn",
  ): Promise<void> {
    const snapshot = await this.read(agentId);
    if (snapshot.paused || snapshot.items.length) return;
    const id = `session-host-${cause}-${agentId}`;
    await this.mutate(agentId, {
      kind: "enqueue",
      operationId: id,
      messageId: id,
      attachments: [],
      text:
        interrupted === "background"
          ? "The session host restarted and stopped this thread's background tasks, such as background shells, monitors and subagents. Check their results and restart any you still need, following the owner's latest instructions."
          : "The session host stopped and interrupted this turn. Continue the work in progress, following the owner's latest instructions.",
    });
  }

  /**
   * Continues a thread after its usage limit resets. A paused queue stays paused and reports
   * it; queued work already supplies continuation, so it is woken instead of adding another.
   */
  async queueUsageLimitContinuation(
    agentId: string,
    holdKey: string,
    text: string,
  ): Promise<"queued" | "existing" | "paused"> {
    const snapshot = await this.read(agentId);
    if (snapshot.paused) return "paused";
    if (snapshot.items.length) {
      this.wake(agentId);
      return "existing";
    }
    const id = `usage-limit-${holdKey}-${agentId}`;
    await this.mutate(agentId, {
      kind: "enqueue",
      operationId: id,
      messageId: id,
      attachments: [],
      text,
    });
    return "queued";
  }

  private readonly switching = new Set<string>();

  /** The stop emits idle before the replacement session owns the thread. Block
   * admission across both operations without overwriting an owner's queue pause. */
  async withProfileSwitch<T>(agentId: string, switchProfile: () => Promise<T>): Promise<T> {
    if (this.switching.has(agentId)) throw new Error("This thread is already switching profiles.");
    if (!this.delivery) throw new Error("Queue delivery is still starting. Try again.");
    this.switching.add(agentId);
    const release = this.delivery.suspend(agentId);
    try {
      return await switchProfile();
    } catch (error) {
      // Never let pending prompts fall back to the account the owner tried to leave.
      if (await this.hasPendingItems(agentId)) {
        this.publish(await this.store.pause(agentId));
        const reason = error instanceof Error ? error.message : "Profile switch failed.";
        throw new Error(reason + " Messages remain queued. Resume the queue when ready.", {
          cause: error,
        });
      }
      throw error;
    } finally {
      this.switching.delete(agentId);
      release();
      this.wake(agentId);
    }
  }

  wake(agentId: string): void {
    if (this.queuedAgents.has(agentId) || this.deliveryPort?.needsCompletion?.(agentId))
      void this.delivery?.wake(agentId);
  }

  close(): void {
    this.closed = true;
    this.delivery?.close();
  }

  async pause(agentId: string): Promise<void> {
    return this.trackQueueMutation(agentId, () => this.pauseQueued(agentId));
  }

  private async pauseQueued(agentId: string): Promise<void> {
    this.delivery?.halt(agentId);
    this.stopGenerations.set(agentId, (this.stopGenerations.get(agentId) ?? 0) + 1);
    await this.deliveryPort?.abandonGoal?.(agentId);
    await this.initialize();
    this.publish(await this.store.pause(agentId));
  }

  initialize(): Promise<void> {
    // A transient recovery failure must stay retryable rather than poisoning every call.
    this.initialization ??= this.recover().catch((error: unknown) => {
      this.initialization = null;
      throw error;
    });
    return this.initialization;
  }

  private async recover(): Promise<void> {
    for (const agentId of await this.store.listAgentIds()) {
      this.publish(await this.store.recover(agentId));
    }
  }

  async read(agentId: string): Promise<QueueSnapshot> {
    await this.initialize();
    return this.store.read(agentId);
  }

  async hasPendingItems(agentId: string): Promise<boolean> {
    const snapshot = await this.read(agentId);
    return (
      !snapshot.paused &&
      snapshot.items.some(
        (item) => item.delivery.status === "queued" || item.delivery.status === "dispatching",
      )
    );
  }

  async acceptedHistory(agentId: string, options?: { passive: boolean }) {
    // Passive timeline reads must not recover pending deliveries or publish queue changes.
    if (!options?.passive) await this.initialize();
    return this.store.acceptedHistory(agentId);
  }

  async suppressHistoryRestoration(agentId: string, messageIds: readonly string[]): Promise<void> {
    await this.initialize();
    await this.store.suppressHistoryRestoration(agentId, messageIds);
  }

  async reconcileHistory(agentId: string, history: readonly AgentStreamEvent[]): Promise<void> {
    await this.initialize();
    const result = await this.store.reconcileHistory(agentId, history);
    if (result.changed) {
      this.publish(result.snapshot);
      this.wake(agentId);
    }
  }

  async recordProviderMessageId(input: {
    agentId: string;
    messageId: string;
    providerMessageId: string;
  }): Promise<void> {
    await this.initialize();
    await this.store.recordProviderMessageId(input);
  }

  async attachment(input: { agentId: string; messageId: string; attachmentId: string }) {
    await this.initialize();
    const attachment = await this.store.attachment(input);
    if (!attachment)
      throw new QueueStoreError("missing", "The attachment is not part of this message.");
    const location = await this.attachments.location(attachment);
    return { attachment, ...location };
  }

  private async trackQueueMutation<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
    this.automaticAdmissionEpoch.set(agentId, (this.automaticAdmissionEpoch.get(agentId) ?? 0) + 1);
    this.automaticAdmissionBusy.set(agentId, (this.automaticAdmissionBusy.get(agentId) ?? 0) + 1);
    try {
      return await operation();
    } finally {
      const remaining = (this.automaticAdmissionBusy.get(agentId) ?? 1) - 1;
      if (remaining) this.automaticAdmissionBusy.set(agentId, remaining);
      else this.automaticAdmissionBusy.delete(agentId);
    }
  }

  async withIdleQueue<T>(
    agentId: string,
    operation: (canStart: () => boolean) => Promise<T>,
  ): Promise<T | null> {
    const epoch = this.automaticAdmissionEpoch.get(agentId) ?? 0;
    const canStart = () =>
      !this.closed &&
      !this.automaticAdmissionBusy.has(agentId) &&
      epoch === (this.automaticAdmissionEpoch.get(agentId) ?? 0);
    await this.initialize();
    if (!canStart()) return null;
    return this.store.withIdleQueue(agentId, async () => {
      if (!canStart()) return null;
      return operation(canStart);
    });
  }

  async mutate(
    agentId: string,
    operation: QueueOperation,
    beforeCommit?: () => Promise<void>,
  ): Promise<QueueSnapshot> {
    return this.trackQueueMutation(agentId, () =>
      this.mutateQueued(agentId, operation, beforeCommit),
    );
  }

  private async mutateQueued(
    agentId: string,
    operation: QueueOperation,
    beforeCommit?: () => Promise<void>,
    options?: QueueMutationOptions,
  ): Promise<QueueSnapshot> {
    await this.initialize();
    const generation = this.stopGenerations.get(agentId) ?? 0;
    const pauseRequested = operation.kind === "pause" && operation.paused;
    const releaseSuspension = pauseRequested ? this.delivery?.suspend(agentId) : undefined;
    let snapshot: QueueSnapshot;
    try {
      if (operation.kind === "enqueue" || operation.kind === "edit")
        await this.attachments.capture(operation.attachments);
      snapshot = await this.store.mutate(agentId, operation, beforeCommit, options);
    } catch (error) {
      releaseSuspension?.();
      this.wake(agentId);
      throw error;
    }
    releaseSuspension?.();
    this.publish(snapshot);
    this.resumeAfterMutation(agentId, operation, snapshot, generation);
    this.wake(agentId);
    return snapshot;
  }

  private resumeAfterMutation(
    agentId: string,
    operation: QueueOperation,
    snapshot: QueueSnapshot,
    generation: number,
  ): void {
    const currentGeneration = this.stopGenerations.get(agentId) ?? 0;
    if (operation.kind === "pause" && !operation.paused && generation === currentGeneration)
      this.delivery?.resume(agentId);
    if (
      operation.kind === "send_now" &&
      snapshot.items[0]?.sendNow &&
      generation === currentGeneration
    ) {
      this.delivery?.resume(agentId);
      void this.delivery?.wakeImmediate(agentId);
    }
  }

  // Register before reading the initial snapshot. Changes may precede the read
  // response; clients retain the highest revision, so reconnect has no gap.
  subscribe(agentId: string, listener: QueueListener): () => void {
    let listeners = this.listeners.get(agentId);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(agentId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(agentId);
    };
  }

  private publish(snapshot: QueueSnapshot): void {
    if (snapshot.items.length > 0 || snapshot.deliveryError)
      this.queuedAgents.add(snapshot.agentId);
    else this.queuedAgents.delete(snapshot.agentId);
    const listeners = this.listeners.get(snapshot.agentId);
    if (!listeners) return;
    for (const listener of listeners) listener(structuredClone(snapshot));
  }
}
