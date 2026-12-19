import { ServerInfoStatusPayloadSchema } from "../generated/validation/ws-outbound.aot.js";
import type { ServerInfoStatusPayload } from "../messages.js";

export {
  SessionInboundMessageSchema,
  AgentSnapshotPayloadSchema,
  AgentCreateFailedStatusPayloadSchema,
  AgentCreatedStatusPayloadSchema,
  AgentRefreshedStatusPayloadSchema,
  AgentResumedStatusPayloadSchema,
  RestartRequestedStatusPayloadSchema,
  ShutdownRequestedStatusPayloadSchema,
  DaemonUpdateResponseSchema,
  DaemonOriginAdmissionRequestSchema,
  DaemonOriginAdmissionInspectRequestSchema,
  BrowserAutomationHostCapabilitySchema,
  NativeSessionRefusalSchema,
  MutableDaemonConfigSchema,
  ProjectPlacementPayloadSchema,
  WorkspaceDescriptorPayloadSchema,
  WorkspaceProjectDescriptorPayloadSchema,
  SessionOutboundMessageSchema,
  WSInboundMessageSchema,
  ForgeSearchItemSchema,
  GitHubSearchItemSchema,
  AgentTimelineEntryPayloadSchema,
} from "../generated/validation/ws-outbound.aot.js";
export {
  REVIEWED_CONFIGURATION_SETTING_NAMES,
  WORKSPACE_MATCH_DRAFT_MAX_LENGTH,
  DASHBOARD_SCOPE_MAX_HOURS,
} from "../generated/validation/ws-outbound-schema-metadata.js";

export function parseServerInfoStatusPayload(payload: unknown): ServerInfoStatusPayload | null {
  const result = ServerInfoStatusPayloadSchema.safeParse(payload);
  return result.success ? result.data : null;
}
