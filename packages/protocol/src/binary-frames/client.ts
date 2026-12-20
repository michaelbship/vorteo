import { FileBeginMetadataSchema } from "../generated/validation/ws-outbound.aot.js";
import { decodeFileTransfer, type FileTransferFrame } from "./file-wire.js";
export { TerminalReplayMetadataSchema } from "../generated/validation/ws-outbound.aot.js";
export {
  FileTransferOpcode,
  encodeFileTransferFrame,
  type FileTransferFrame,
} from "./file-wire.js";
export * from "./terminal-wire.js";
export * from "./host-route.js";
export * from "./plugin.js";

export function decodeFileTransferFrame(bytes: Uint8Array): FileTransferFrame | null {
  return decodeFileTransfer(bytes, FileBeginMetadataSchema);
}
