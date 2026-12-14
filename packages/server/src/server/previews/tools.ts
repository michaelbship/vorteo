import {
  ClearArtifactsSchema,
  GetPreviewFeedbackSchema,
  PublishPreviewSchema,
  RemoveArtifactSchema,
} from "@getpaseo/protocol/previews";
import { artifactMarkdownLink, buildArtifactLink } from "@getpaseo/protocol/artifact-link";
import type { PaseoToolDefinition, PaseoToolResult } from "../agent/tools/types.js";
import type { PreviewsService } from "./service.js";

function result(value: unknown): PaseoToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

export function createPreviewTools(
  previews: Pick<PreviewsService, "publish" | "feedback" | "removeArtifact" | "clearArtifacts">,
  callerAgentId?: string,
): PaseoToolDefinition[] {
  const publishHandler = async (input: unknown) => {
    if (!callerAgentId?.trim()) throw new Error("An agent-scoped caller identity is required");
    const version = await previews.publish(PublishPreviewSchema.parse(input), callerAgentId);
    const markdown = artifactMarkdownLink(version.title, version.id);
    return result({
      versionId: version.id,
      lineage: version.lineage,
      number: version.number,
      frozen: !version.liveUrl,
      link: buildArtifactLink(version.id),
      markdown,
      next: version.liveUrl
        ? `Shown in the Live Previews section at the top of the Artifacts card and in the global Live Previews sidebar. To point the owner at it, write ${markdown} in your reply; Vorteo opens it in one click. Call remove_artifact if you intentionally destroy this preview.`
        : `The conversation shows it as a tile the owner can open in one click. When your reply refers to it, write ${markdown} so the owner can open it from there too; never give a file path instead. Read the owner's ratings and comments with get_artifact_feedback.`,
    });
  };
  const feedbackHandler = async (input: unknown) => {
    if (!callerAgentId?.trim()) throw new Error("An agent-scoped caller identity is required");
    return result(await previews.feedback(GetPreviewFeedbackSchema.parse(input), callerAgentId));
  };
  return [
    {
      name: "publish_artifact",
      title: "Publish an artifact or live preview for the owner",
      description:
        "Publish anything made for the owner to look at (web page, report, mock, slide deck, image, PDF) so it appears as a tile in the conversation and in the Artifacts card, or register an active Tailscale live preview URL (kind: url with a vivid, memorable Title Case title—never a raw lowercase slug—plus description and optional thumbnailPath image). Do NOT use Artifacts for visual A/B decisions — attach preview images directly to update_questions choices instead. Reuse lineage for new versions of the same artifact. The result includes a markdown link; write it in your reply when you refer to the artifact. Publishing grants no ship, deploy, or send authority.",
      inputSchema: PublishPreviewSchema,
      handler: publishHandler,
    },
    {
      name: "remove_artifact",
      title: "Remove an artifact or destroyed live preview",
      description:
        "Remove an outdated artifact (by versionId or lineage) or remove a live preview row (by url or lineage) when you intentionally tear down a Tailscale preview that is no longer needed.",
      inputSchema: RemoveArtifactSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) throw new Error("An agent-scoped caller identity is required");
        return result(
          await previews.removeArtifact(RemoveArtifactSchema.parse(input), callerAgentId),
        );
      },
    },
    {
      name: "clear_artifacts",
      title: "Clear outdated artifacts",
      description:
        "Remove stale or no-longer-relevant artifacts from this thread (or workspace). Live preview URL entries are preserved unless includeLiveUrls is true.",
      inputSchema: ClearArtifactsSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) throw new Error("An agent-scoped caller identity is required");
        return result(
          await previews.clearArtifacts(ClearArtifactsSchema.parse(input), callerAgentId),
        );
      },
    },
    {
      name: "get_artifact_feedback",
      title: "Read the owner's artifact ratings and comments",
      description:
        "Read owner 5-star ratings and comments on this workspace's artifacts (filter by lineage or versionId, or omit for all).",
      inputSchema: GetPreviewFeedbackSchema,
      handler: feedbackHandler,
    },
    // Backwards-compatible aliases for in-flight threads and existing skills.
    {
      name: "publish_preview",
      title: "Publish an artifact or live preview (alias of publish_artifact)",
      description:
        "Alias of publish_artifact. Publish standalone work (web, deck, image, pdf) or an active Tailscale live preview URL (kind: url with title and description) to the Artifacts card. Attach decision comparison images to update_questions options instead.",
      inputSchema: PublishPreviewSchema,
      handler: publishHandler,
    },
    {
      name: "get_preview_feedback",
      title: "Read artifact ratings and comments (alias of get_artifact_feedback)",
      description:
        "Alias of get_artifact_feedback. Read owner 5-star ratings and comments on this workspace's artifacts.",
      inputSchema: GetPreviewFeedbackSchema,
      handler: feedbackHandler,
    },
  ];
}
