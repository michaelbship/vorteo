import { questionsForAgent } from "./model.js";
import { z } from "zod";
import { QuestionMutationSchema } from "@getpaseo/protocol/agent-questions";
import type { AgentManager } from "../agent-manager.js";
import {
  PaseoToolInputError,
  type PaseoToolDefinition,
  type PaseoToolResult,
} from "../tools/types.js";

const ReadQuestionsSchema = z.object({}).strict();
const UpdateQuestionsSchema = z.object({ mutation: QuestionMutationSchema }).strict();

// Flat MCP input schema without discriminated unions so providers such as Antigravity
// (Gemini function declarations) register the tool with typed parameters instead of dropping
// nested oneOf schemas. The handler still validates every call with UpdateQuestionsSchema.
const QuestionMediaToolSchema = z.object({
  id: z.string().optional().describe("Frozen media ID for updates."),
  path: z.string().optional().describe("Absolute path on the question's host."),
  caption: z.string().optional(),
});

const QuestionOptionToolSchema = z.object({
  id: z.string().describe("ID returned in the answer."),
  label: z.string(),
  description: z.string().optional(),
  media: z
    .array(QuestionMediaToolSchema)
    .optional()
    .describe("Images, audio or video for this option."),
  needsNote: z.boolean().optional().describe("Require a note for this choice."),
});

const QUESTION_INPUT_VARIANT_KEYS: Record<string, readonly string[]> = {
  text: ["kind", "multiline"],
  confirm: ["kind", "yesLabel", "noLabel", "allowOther"],
  choice: ["kind", "options", "allowOther"],
  multi: ["kind", "options", "min", "max", "allowOther"],
};

function stripIrrelevantQuestionInputFields(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const allowedKeys =
    typeof record.kind === "string" && Object.hasOwn(QUESTION_INPUT_VARIANT_KEYS, record.kind)
      ? QUESTION_INPUT_VARIANT_KEYS[record.kind]
      : undefined;
  if (!allowedKeys) return value;
  const filtered: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    if (Object.hasOwn(record, key)) filtered[key] = record[key];
  }
  return filtered;
}

const QuestionInputToolSchema = z.preprocess(
  stripIrrelevantQuestionInputFields,
  z.object({
    kind: z.enum(["text", "confirm", "choice", "multi"]),
    multiline: z.boolean().optional().describe("Text: taller field."),
    yesLabel: z.string().optional().describe("Confirm: defaults to Yes."),
    noLabel: z.string().optional().describe("Confirm: defaults to No."),
    options: z.array(QuestionOptionToolSchema).optional().describe("Choice: 2-6. Multi: 2-12."),
    min: z.number().int().min(0).max(12).optional().describe("Multi only."),
    max: z.number().int().min(1).max(12).optional().describe("Multi only."),
    allowOther: z
      .boolean()
      .optional()
      .describe("Offer a free-text Other answer. Defaults to true."),
  }),
);

const QuestionMutationToolSchema = z
  .object({
    operation: z.enum(["ask", "update", "withdraw"]),
    id: z.string().describe("Fresh UUID for ask. Existing UUID otherwise."),
    question: z.string().optional().describe("Required for ask. One short line."),
    why: z
      .string()
      .optional()
      .describe("Required for ask. Why the owner needs to decide, in Markdown."),
    recommendedDefault: z.string().optional().describe("Required for ask. Recommended answer."),
    blocks: z.array(z.string()).optional().describe("Checklist task IDs waiting for the answer."),
    defaultAppliesAfter: z
      .string()
      .nullable()
      .optional()
      .describe("ISO UTC at least 15m ahead. Null clears on update."),
    input: QuestionInputToolSchema.optional().describe("Defaults to free text."),
    recommendedOptionIds: z
      .array(z.string())
      .optional()
      .describe("Required for confirm, choice and multi."),
  })
  .strict();

const UpdateQuestionsToolSchema = z.object({ mutation: QuestionMutationToolSchema }).strict();

function result(value: unknown): PaseoToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

export function createQuestionTools(
  manager: Pick<AgentManager, "readQuestions" | "mutateQuestions">,
  callerAgentId?: string,
): PaseoToolDefinition[] {
  return [
    {
      name: "get_questions",
      title: "Read your thread's open questions",
      description: "Read this thread's questions, statuses and delivered answers in ask order.",
      inputSchema: ReadQuestionsSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) {
          throw new Error("An agent-scoped caller identity is required");
        }
        ReadQuestionsSchema.parse(input);
        return result({ questions: questionsForAgent(await manager.readQuestions(callerAgentId)) });
      },
    },
    {
      name: "update_questions",
      title: "Ask or revise a question for the owner",
      description:
        "Use for every question, including non-blocking questions, from the owning thread (never proxy a child's question). Ask with fresh UUID, question, Markdown why, and recommendedDefault. Update or withdraw by ID.",
      inputSchema: UpdateQuestionsToolSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) {
          throw new Error("An agent-scoped caller identity is required");
        }
        const parsed = UpdateQuestionsSchema.safeParse(input);
        if (!parsed.success) {
          throw new PaseoToolInputError(parsed.error.message, parsed.error.issues);
        }
        return result({
          questions: questionsForAgent(
            await manager.mutateQuestions(callerAgentId, parsed.data.mutation),
          ),
        });
      },
    },
  ];
}
