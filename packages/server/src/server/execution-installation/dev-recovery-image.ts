import type { DevDockerCommand } from "./dev-environment-docker.js";
import { DevEnvironmentConflict, type DevContainerTarget } from "./dev-environment-state.js";

const digest = /^sha256:[0-9a-f]{64}$/;
function requireProof(ok: unknown): asserts ok {
  if (!ok)
    throw new DevEnvironmentConflict(
      "Docker has a recovery image but cannot confirm it belongs to this stopped Dev container. The image and container were kept.",
    );
}

/** A timed out CLI can leave Docker finishing the original commit. Never take a
 * mutable name as proof. Require the engine's tag and container commit events
 * together, the original stop and base layers, and the same immutable image. */
export async function recoverCompletedImage(
  target: DevContainerTarget,
  run: DevDockerCommand,
  migratedAt: string,
): Promise<string | undefined> {
  const id = target.containerId;
  const tag = "vorteo-dev-recovery:" + id;
  const image = await run(target, [
    "image",
    "ls",
    "--quiet",
    "--no-trunc",
    "--filter",
    "reference=" + tag,
  ]);
  if (!image) return undefined;
  requireProof(digest.test(image));
  const inspect = async () =>
    run(target, [
      "container",
      "inspect",
      "--format",
      "{{.Id}} {{.Image}} {{.State.Status}} {{.State.FinishedAt}}",
      id,
    ]);
  const before = await inspect();
  const [container, base, status, finished] = before.split(" ");
  const since = Date.parse(migratedAt);
  requireProof(
    container === id && digest.test(base) && status === "exited" && Date.parse(finished) <= since,
  );
  const layers = async (ref: string) =>
    (
      await run(target, [
        "image",
        "inspect",
        "--format",
        '{{.Id}} {{.Created}} {{join .RootFS.Layers " "}}',
        ref,
      ])
    ).split(" ");
  const [baseId, , ...parent] = await layers(base);
  const [saved, created, ...child] = await layers(tag);
  requireProof(
    saved === image &&
      baseId === base &&
      Date.parse(created) >= since &&
      child.length === parent.length + 1 &&
      child.every((layer) => digest.test(layer)) &&
      parent.every((layer, i) => child[i] === layer),
  );
  const events = await run(target, [
    "events",
    "--since",
    String(Math.floor(since / 1000)),
    "--until",
    String(Math.floor(Date.now() / 1000)),
    "--filter",
    "type=image",
    "--filter",
    "type=container",
    "--format",
    "{{.TimeNano}}\t{{.Type}}\t{{json .Action}}\t{{.Actor.ID}}\t{{json .Actor.Attributes.name}}",
  ]);
  verifyCommitEvents(events, id, image, tag, created);
  requireProof((await inspect()) === before && (await layers(tag))[0] === image);
  return image;
}

function verifyCommitEvents(
  events: string,
  id: string,
  image: string,
  tag: string,
  created: string,
) {
  // Docker emits create, tag and then commit. Require a single uninterrupted
  // sequence. A shared base, a name, or even a commit without its image is
  // insufficient. Truncated event history and later container writes fail closed.
  const rows = events.split("\n").map((row) => row.split("\t"));
  const label = JSON.stringify(tag);
  const qualified = JSON.stringify("docker.io/library/" + tag);
  const relevant = rows.filter(
    ([, kind, action, actor, name]) =>
      (kind === "container" && (action === '"commit"' || actor === id)) ||
      (kind === "image" && (actor === image || name === label || name === qualified)),
  );
  requireProof(relevant.length === 3);
  const [made, tagged, committed] = relevant;
  const start = rows.indexOf(made);
  requireProof(rows[start + 1] === tagged && rows[start + 2] === committed);
  requireProof(
    made[1] === "image" &&
      made[2] === '"create"' &&
      made[3] === image &&
      tagged[1] === "image" &&
      tagged[2] === '"tag"' &&
      tagged[3] === image &&
      (tagged[4] === label || tagged[4] === qualified) &&
      committed[1] === "container" &&
      committed[2] === '"commit"' &&
      committed[3] === id,
  );
  const [createdMs, taggedMs, committedMs] = relevant.map(([ns]) => Number(ns) / 1e6);
  requireProof(
    createdMs >= Date.parse(created) &&
      taggedMs >= createdMs &&
      committedMs >= taggedMs &&
      committedMs - taggedMs <= 5000,
  );
}
