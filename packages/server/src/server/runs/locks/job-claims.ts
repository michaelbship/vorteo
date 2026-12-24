import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  createClaimLock,
  type ClaimFormat,
  type ClaimStore,
  type EncodedClaim,
} from "./claim-lock.js";
import { isSignedBy, signFor, type ClaimKeys } from "./claim-signature.js";
import type { HoldVerdict, WorkClaims } from "./work-claims.js";
import { sameRepository, type JobItem, type WorkItem } from "./work-item.js";

/** Claims on jobs that run one at a time in a repository, such as merge, release and intake. */

const recordSchema = z.strictObject({
  version: z.literal(1),
  installation: z.string().regex(/^[A-Za-z0-9_/-]{1,160}$/),
  generation: z.string().uuid(),
  nonce: z.string().uuid(),
  expiresAt: z.number().int().positive().max(8_640_000_000_000).safe(),
  released: z.boolean(),
});
const subject = { repository: z.string(), job: z.string(), record: recordSchema };
const signedSchema = z.strictObject({
  kind: z.literal("signed-job"),
  ...subject,
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
});
const unsignedSchema = z.strictObject({ kind: z.literal("unsigned-job"), ...subject });

type JobRecord = z.infer<typeof recordSchema>;
type JobFields = Pick<JobRecord, "generation" | "expiresAt" | "released">;

export interface JobClaimOptions {
  /** `owner/name`. Items of any other repository are refused. */
  repository: string;
  installation: string;
  store: ClaimStore;
  now(): Date;
  /**
   * Without keys, claims are unsigned: anyone who can push to the repository could write one. A
   * Host with keys refuses an unsigned claim, and a Host without them refuses a signed one.
   */
  keys: ClaimKeys | null;
}

/** The first entry keeps a signature on a job from ever passing for one on an issue. */
function signingBytes(repository: string, job: string, record: JobRecord): Uint8Array {
  return Buffer.from(
    JSON.stringify([
      "vorteo/lock/job/v1",
      repository,
      job,
      record.installation,
      record.generation,
      record.nonce,
      record.expiresAt,
      record.released,
    ]),
  );
}

export function createJobClaims(options: JobClaimOptions): WorkClaims {
  const { installation, keys } = options;
  const repository = options.repository.toLowerCase();

  function jobOf(item: WorkItem): JobItem {
    if (item.kind !== "job" || !sameRepository(item.repository, repository))
      throw new Error("This claim store holds the jobs of one repository.");
    return item;
  }

  const format: ClaimFormat<JobRecord, JobFields> = {
    async decode(item, body) {
      const parsed = (keys ? signedSchema : unsignedSchema).parse(JSON.parse(body));
      const { record } = parsed;
      if (parsed.repository !== repository || parsed.job !== jobOf(item).name)
        throw new Error("The claim belongs to a different job or repository.");
      if (keys && parsed.kind === "signed-job") {
        const bytes = signingBytes(repository, parsed.job, record);
        if (!(await isSignedBy(keys, record.installation, bytes, parsed.signature)))
          throw new Error("The job claim's signature is invalid.");
      }
      return record;
    },
    async encode(item, fields): Promise<EncodedClaim<JobRecord>> {
      const job = jobOf(item).name;
      const record = recordSchema.parse({
        version: 1,
        installation,
        nonce: randomUUID(),
        ...fields,
      });
      const content = { repository, job, record };
      if (!keys) {
        const body = JSON.stringify(unsignedSchema.parse({ kind: "unsigned-job", ...content }));
        return { record, body, async assertCurrent() {} };
      }
      const bytes = signingBytes(repository, job, record);
      const signature = await signFor(keys, installation, bytes);
      if (!signature) throw new Error("This installation's signing key is not enrolled.");
      const body = JSON.stringify(
        signedSchema.parse({ kind: "signed-job", ...content, signature }),
      );
      return {
        record,
        body,
        async assertCurrent() {
          if (!(await isSignedBy(keys, installation, bytes, signature)))
            throw new Error("This installation's signing key is no longer enrolled.");
        },
      };
    },
  };
  const lock = createClaimLock({ installation, store: options.store, format, now: options.now });

  async function check(item: WorkItem, generation: string): Promise<HoldVerdict> {
    const held = await lock.own(item, generation);
    return held
      ? { kind: "held", expiresAtMs: held.claim.record.expiresAt * 1000 }
      : { kind: "lost" };
  }

  return {
    check,
    async take(item, generation) {
      const taken = await lock.take(
        item,
        await lock.observe(item),
        (expected) =>
          lock.write(item, expected, {
            generation,
            expiresAt: lock.nextExpiry(),
            released: false,
          }),
        generation,
      );
      if (taken.kind === "foreign")
        return { kind: "elsewhere", installation: taken.record?.installation ?? null };
      // Read it back, so a claim somebody replaced at once is not reported as taken.
      const held = await check(item, generation);
      if (held.kind === "lost") return { kind: "elsewhere", installation: null };
      return { kind: "taken", expiresAtMs: held.expiresAtMs, continueFrom: null };
    },
    async renew(item, generation) {
      const outcome = await lock.renew(
        item,
        (_own, expiresAt) => ({ generation, expiresAt, released: false }),
        generation,
      );
      if (outcome.kind !== "renewed") return { kind: "lost" };
      return { kind: "held", expiresAtMs: outcome.record.expiresAt * 1000 };
    },
    async release(item, generation) {
      // Every other outcome means this holding is over, which is all a release asks for.
      await lock.release(
        item,
        ({ claim }) => ({ generation, expiresAt: claim.record.expiresAt, released: true }),
        undefined,
        generation,
      );
    },
    async push(item, generation, { ref, expectedHead, head, sourceGitDirectory, authorize }) {
      const held = await lock.own(item, generation);
      if (!held) return "lost";
      const { expiresAt } = held.claim.record;
      const outcome = await lock.push(
        item,
        held,
        { generation, expiresAt, released: false },
        {
          ref,
          expectedHead,
          head,
          sourceGitDirectory,
          fastForwardOnly: true,
          authorize: async () => authorize?.(),
        },
      );
      if (outcome === "pushed") return "pushed";
      if ((await check(item, generation)).kind === "lost") return "lost";
      throw new Error("The branch moved before the push. The claim is still held.");
    },
  };
}
