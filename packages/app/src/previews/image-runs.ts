import type { PreviewVersion } from "@getpaseo/protocol/previews";
import type { StreamItem } from "@/types/stream";
import { publishedArtifactOfToolCall } from "./model";

interface Row {
  item: StreamItem;
}

/** Group the visible rows, not the publication timestamps. A missing version,
 * another turn or an intervening tool/message always starts a fresh gallery. */
export function imageRuns(
  history: readonly Row[],
  live: readonly Row[],
  versions: readonly PreviewVersion[],
) {
  const images = new Map(
    versions.filter((v) => v.kind === "image" && v.hasThumbnail).map((v) => [v.id, v]),
  );
  const runs = new Map<string, PreviewVersion[] | null>();
  if (images.size === 0) return runs;
  let run: PreviewVersion[] | undefined;
  let turn: string | undefined;
  const positions = new Map<string, number>();
  for (const rows of [history, live]) {
    for (const { item } of rows) {
      const id = item.kind === "tool_call" && publishedArtifactOfToolCall(item);
      const version = id && images.get(id);
      if (!version || item.kind !== "tool_call") {
        run = undefined;
        continue;
      }
      if (!run || turn !== item.turnId || run[0]?.workspaceId !== version.workspaceId) {
        turn = item.turnId;
        run = [];
        positions.clear();
        runs.set(item.id, run);
      } else {
        runs.set(item.id, null);
      }
      const position = positions.get(version.lineage);
      if (position === undefined) {
        positions.set(version.lineage, run.length);
        run.push(version);
      } else if (run[position].number < version.number) {
        run[position] = version;
      }
    }
  }
  return runs;
}
