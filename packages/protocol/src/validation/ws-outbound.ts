import { ValidationError } from "./compiled.js";
import type { z } from "zod";
import {
  SessionOutboundMessageValidators,
  WSOutboundEnvelope,
} from "../generated/validation/ws-outbound.aot.js";
import type { WSOutboundMessage } from "../messages.js";

type ValidationResult<T> = { success: true; data: T } | { success: false; error: z.ZodError };

// The message validator reports paths relative to the message, nested issues included.
function underMessage(issue: z.core.$ZodIssue): z.core.$ZodIssue {
  const path = ["message", ...issue.path];
  switch (issue.code) {
    case "invalid_union":
      return issue.inclusive === false
        ? { ...issue, path }
        : { ...issue, path, errors: issue.errors.map((branch) => branch.map(underMessage)) };
    case "invalid_key":
    case "invalid_element":
      return { ...issue, path, issues: issue.issues.map(underMessage) };
    default:
      return { ...issue, path };
  }
}

export function validateWSOutboundMessage(input: unknown): ValidationResult<WSOutboundMessage> {
  const envelope = WSOutboundEnvelope.safeParse(input);
  if (!envelope.success || envelope.data.type !== "session") {
    return envelope;
  }
  const message = envelope.data.message;
  const result = SessionOutboundMessageValidators[message.type].safeParse(message);
  if (!result.success) {
    return { success: false, error: new ValidationError(result.error.issues.map(underMessage)) };
  }
  // Message validators return a new object when they apply defaults.
  if (result.data === message) {
    return envelope;
  }
  return { success: true, data: { ...envelope.data, message: result.data } };
}
