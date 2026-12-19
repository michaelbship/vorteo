// Load these together so the compiler can recognize compatibility effects by schema identity.
export * as messages from "../src/messages.js";
export { FileBeginMetadataSchema } from "../src/binary-frames/file-transfer.js";
export { TerminalReplayMetadataSchema } from "../src/binary-frames/terminal.js";
export { WSOutboundEnvelopeSchema } from "../src/validation/ws-outbound-envelope.js";
export { BrowserAutomationHostCapabilitySchema } from "../src/browser-automation/capabilities.js";
export {
  BROWSER_AUTOMATION_COMMAND_NAMES,
  BrowserAutomationWaitCommandSchema,
} from "../src/browser-automation/rpc-schemas.js";
export { PaseoServicePortAllocationSchema } from "../src/paseo-config-schema.js";
export { REVIEWED_CONFIGURATION_SETTING_NAMES } from "../src/coordinator-configuration-settings.js";
export { isHttpUrl, isValidServicePortRange } from "../src/validation/wire-checks.js";
