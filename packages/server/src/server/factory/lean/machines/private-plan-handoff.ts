import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { isBuilderPath } from "../builder-git.js";
import type { FactoryEvent, LeanLedger, LeanStateStore } from "../types.js";

const commit = z.string().regex(/^[a-f0-9]{40}$/u);
const revision = z.string().regex(/^[a-f0-9]{64}$/u);
const installation = z.string().regex(/^[^/\s]+\/[^/\s]+$/u);

const binding = z.strictObject({
  repository: z.string().regex(/^[\w-]+\/[\w.-]+$/u),
  primary: installation,
  claimant: installation,
  issue: z.number().int().positive().safe(),
  generation: z.string().uuid(),
  head: commit,
  base: commit,
  config: commit,
  planRevision: revision,
});
export type PrivatePlanBinding = z.infer<typeof binding>;

const requestSchema = binding.extend({ challenge: z.string().uuid() });
type Request = z.infer<typeof requestSchema>;
const approvalSchema = z.strictObject({
  request: requestSchema,
  files: z.array(z.string().min(1).max(512).refine(isBuilderPath)).max(128),
  heavy: z.boolean(),
});
type Approval = z.infer<typeof approvalSchema>;
type ApprovedPaths = Pick<Approval, "files" | "heavy">;

const proposalSchema = approvalSchema.omit({ request: true }).extend({
  binding,
  postedAt: z.iso.datetime(),
});
const sendBackSchema = z.strictObject({
  binding,
  reviewedHead: commit,
  pullNumber: z.number().int().positive().safe(),
  improvements: z.array(z.string().min(1)).min(1),
});
export type PrivatePlanSendBack = z.infer<typeof sendBackSchema>;
export type PrivatePlanProposal = z.infer<typeof proposalSchema>;
export const privatePlanMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("ready"), binding: binding.omit({ planRevision: true }) }),
  z.strictObject({ kind: z.literal("propose"), proposal: proposalSchema }),
  z.strictObject({
    kind: z.literal("review-plan"),
    proposal: proposalSchema,
    head: commit,
    pullNumber: z.number().int().positive(),
  }),
  z.strictObject({ kind: z.literal("approval"), request: requestSchema }),
  z.strictObject({ kind: z.literal("send-back"), decision: sendBackSchema }),
]);
export type PrivatePlanMessage = z.infer<typeof privatePlanMessage>;

export function privatePeerPlanEvent(
  proposed: PrivatePlanProposal,
): Extract<FactoryEvent, { kind: "plan-posted" }> {
  const proposal = proposalSchema.parse(proposed);
  return {
    kind: "plan-posted",
    issue: proposal.binding.issue,
    files: proposal.files,
    planRevision: createHash("sha256")
      .update(JSON.stringify(["private-peer-plan", proposal]))
      .digest("hex"),
  };
}

export function privatePlanMessageIssue(
  message: PrivatePlanMessage,
  recipient: string,
  authenticatedPeer: string,
): number | null {
  let scope: Omit<PrivatePlanBinding, "planRevision">;
  switch (message.kind) {
    case "ready":
      scope = message.binding;
      break;
    case "review-plan":
    case "propose":
      scope = message.proposal.binding;
      break;
    case "approval":
      scope = message.request;
      break;
    case "send-back":
      scope = message.decision.binding;
      return scope.claimant === recipient && scope.primary === authenticatedPeer
        ? scope.issue
        : null;
  }
  return scope.primary === recipient && scope.claimant === authenticatedPeer ? scope.issue : null;
}

interface PeerPlanLedger extends LeanLedger {
  foreignPrivatePlans?: Record<
    string,
    { proposal: PrivatePlanProposal; approved: boolean; direct?: boolean }
  >;
  receivedPeerSendBacks?: Record<string, { digest: string; delivered: boolean }>;
}

/** Serialize retries and remember the original findings even when the Builder is busy. */
export function createPeerSendBackReceiver(input: {
  state: LeanStateStore;
  projectId: string;
  authorize(decision: PrivatePlanSendBack): Promise<boolean>;
  deliver(decision: PrivatePlanSendBack, messageId: string): Promise<boolean>;
}) {
  const { state, projectId } = input;
  const pending = new Map<string, Promise<boolean>>();
  return async (decision: PrivatePlanSendBack): Promise<boolean> => {
    const { binding: scope, reviewedHead } = decision;
    const messageId = createHash("sha256")
      .update(
        JSON.stringify([
          "peer-send-back",
          scope.repository,
          scope.issue,
          scope.generation,
          reviewedHead,
        ]),
      )
      .digest("hex");
    const digest = createHash("sha256").update(JSON.stringify(decision)).digest("hex");
    const receive = (pending.get(messageId) ?? Promise.resolve())
      .catch(() => false)
      .then(async () => {
        if (!(await input.authorize(decision))) return false;
        const data: PeerPlanLedger = await state.read(projectId);
        const saved = data.receivedPeerSendBacks?.[messageId];
        if (saved && saved.digest !== digest) return false;
        if (saved?.delivered) return true;
        if (!saved) {
          await state.mutate(projectId, (ledger: PeerPlanLedger) => {
            (ledger.receivedPeerSendBacks ??= {})[messageId] = { digest, delivered: false };
          });
        }
        if (!(await input.deliver(decision, messageId))) return false;
        await state.mutate(projectId, (ledger: PeerPlanLedger) => {
          ledger.receivedPeerSendBacks![messageId].delivered = true;
        });
        return true;
      });
    pending.set(messageId, receive);
    try {
      return await receive;
    } finally {
      if (pending.get(messageId) === receive) pending.delete(messageId);
    }
  };
}

/** Primary-side persistence. Callers revalidate project, claim and peer authority on each effect. */
export function createPeerPlanStore(state: LeanStateStore, projectId: string, issue: number) {
  return {
    async read() {
      const ledger: PeerPlanLedger = await state.read(projectId);
      return ledger.foreignPrivatePlans?.[issue];
    },
    async record(proposal: PrivatePlanProposal, direct = false): Promise<boolean> {
      const before: PeerPlanLedger = await state.read(projectId);
      const prior = before.foreignPrivatePlans?.[issue]?.proposal.binding;
      const { generation, config } = proposal.binding;
      if (prior?.generation === generation && prior.config === config) return false;
      await state.mutate(
        projectId,
        (ledger: PeerPlanLedger) => {
          (ledger.foreignPrivatePlans ??= {})[issue] = {
            proposal,
            approved: direct,
            ...(direct ? { direct: true } : {}),
          };
        },
        before.revision,
      );
      return true;
    },
    async approveDecision(
      proposal: PrivatePlanProposal,
      eventIds: readonly string[],
    ): Promise<boolean> {
      const event = privatePeerPlanEvent(proposal);
      return state.mutate(projectId, (ledger: PeerPlanLedger) => {
        const current = ledger.foreignPrivatePlans?.[issue];
        if (
          !current ||
          !isDeepStrictEqual(current.proposal, proposal) ||
          !ledger.pendingEvents.some(
            ({ routed }) => eventIds.includes(routed.id) && isDeepStrictEqual(routed.event, event),
          )
        )
          return false;
        current.approved = true;
        return true;
      });
    },
  };
}

export function samePrivatePlanBinding(
  left: PrivatePlanBinding,
  right: PrivatePlanBinding,
): boolean {
  return (
    left.repository === right.repository &&
    left.primary === right.primary &&
    left.claimant === right.claimant &&
    left.issue === right.issue &&
    left.generation === right.generation &&
    left.head === right.head &&
    left.base === right.base &&
    left.config === right.config &&
    left.planRevision === right.planRevision
  );
}

export async function enqueueBoundPrivatePlan(
  approved: PrivatePlanBinding,
  readCurrent: () => Promise<PrivatePlanBinding | null>,
  enqueue: () => Promise<boolean>,
): Promise<boolean> {
  const current = await readCurrent();
  return current !== null && samePrivatePlanBinding(approved, current) && enqueue();
}

interface Reader {
  readCurrent(): Promise<PrivatePlanBinding | null>;
  /** Peer comes from the confidential transport's authenticated connection, never its payload. */
  requestApproval(
    request: Readonly<Request>,
  ): Promise<{ authenticatedPeer: string; payload: unknown } | null>;
}

/** Revalidate on every use. A reply observed during an earlier request carries no authority. */
export async function readPrivatePlanApproval(reader: Reader): Promise<ApprovedPaths | null> {
  const before = await reader.readCurrent();
  if (!before || before.primary === before.claimant) return null;
  const request = Object.freeze(requestSchema.parse({ ...before, challenge: randomUUID() }));
  const received = await reader.requestApproval(request);
  if (!received || received.authenticatedPeer !== request.primary) return null;
  const response = approvalSchema.safeParse(received.payload);
  if (
    !response.success ||
    response.data.request.challenge !== request.challenge ||
    !samePrivatePlanBinding(response.data.request, request)
  )
    return null;
  const after = await reader.readCurrent();
  if (!after || !samePrivatePlanBinding(after, request)) return null;
  return { files: response.data.files, heavy: response.data.heavy };
}

export async function authorizePrivatePlanGo(
  proposal: PrivatePlanProposal,
  reader: Reader,
): Promise<PrivatePlanBinding | null> {
  const approval = await readPrivatePlanApproval({
    async readCurrent() {
      const current = await reader.readCurrent();
      return current && samePrivatePlanBinding(current, proposal.binding) ? current : null;
    },
    requestApproval: (request) => reader.requestApproval(request),
  });
  return approval?.heavy === proposal.heavy &&
    isDeepStrictEqual([...approval.files].sort(), [...proposal.files].sort())
    ? proposal.binding
    : null;
}

interface Approver {
  /** Recheck current primary role and return only the matching durable approved plan. */
  readApproved(binding: PrivatePlanBinding): Promise<ApprovedPaths | null>;
}

export async function servePrivatePlanApproval(
  approver: Approver,
  authenticatedPeer: string,
  input: unknown,
): Promise<Approval | null> {
  const request = requestSchema.safeParse(input);
  if (
    !request.success ||
    request.data.claimant !== authenticatedPeer ||
    request.data.primary === authenticatedPeer
  )
    return null;
  const approved = await approver.readApproved(request.data);
  if (!approved) return null;
  return approvalSchema.parse({ request: request.data, ...approved });
}
