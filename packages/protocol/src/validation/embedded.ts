import { z } from "zod";
import * as compiled from "../generated/validation/ws-outbound.aot.js";
import type { Validator } from "./compiled.js";

// Consumers composing local Zod schemas can embed a compiled field without importing
// the authoring graph. Keep this adapter separate from the WebSocket entry points.
function embedded<T>(validator: Validator<T>) {
  return z.unknown().transform((input, context) => {
    const result = validator.safeParse(input);
    if (result.success) return result.data;
    for (const issue of result.error.issues) context.addIssue({ ...issue });
    return z.NEVER;
  });
}

export const CompactProviderSnapshotSchema = embedded(compiled.CompactProviderSnapshotSchema);
export const AgentStatusSchema = embedded(compiled.AgentStatusSchema);
export const CompactionInspectionSchema = embedded(compiled.CompactionInspectionSchema);
export const AgentTimelineItemPayloadSchema = embedded(compiled.AgentTimelineItemPayloadSchema);
export const WorkspaceGitHubRuntimePayloadSchema = embedded(
  compiled.WorkspaceGitHubRuntimePayloadSchema,
).optional();
export const WorkspaceProjectMembershipSchema = embedded(compiled.WorkspaceProjectMembershipSchema);
export const WorkspaceFactoryMembershipSchema = embedded(compiled.WorkspaceFactoryMembershipSchema);
export const ProjectSystemMarkerSchema = embedded(compiled.ProjectSystemMarkerSchema);
export const WorkspaceSystemMembershipSchema = embedded(compiled.WorkspaceSystemMembershipSchema);
export const AgentSkillsSaveResultSchema = embedded(compiled.AgentSkillsSaveResultSchema);
