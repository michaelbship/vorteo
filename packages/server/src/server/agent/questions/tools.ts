import { questionsForAgent } from "./model.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { QuestionMutationSchema } from "@getpaseo/protocol/agent-questions";
import { PublishPreviewSchema } from "@getpaseo/protocol/previews";
import type { AgentManager } from "../agent-manager.js";
import {
  PaseoToolInputError,
  type PaseoToolDefinition,
  type PaseoToolResult,
} from "../tools/types.js";

const ReadQuestionsSchema = z
  .object({
    scope: z.enum(["thread", "children"]).optional().describe("thread or children."),
  })
  .strict();
const UpdateQuestionsSchema = z.object({ mutation: QuestionMutationSchema }).strict();

const EscalateArtifactToolSchema = z.object({
  title: z.string(),
  kind: z.enum(["web", "deck", "image", "pdf", "url"]),
  lineage: z.string(),
  path: z.string().optional(),
  url: z.string().optional(),
  entry: z.string().optional(),
  description: z.string().optional(),
});

// Flat MCP input schema without discriminated unions so providers such as Antigravity
// (Gemini function declarations) register the tool with typed parameters instead of dropping
// nested oneOf schemas. The handler still validates every call with UpdateQuestionsSchema.
const QuestionMediaToolSchema = z.object({
  id: z.string().optional().describe("Media ID."),
  path: z.string().optional().describe("Host path."),
  caption: z.string().optional(),
});

const QuestionOptionToolSchema = z.object({
  id: z.string().describe("Option ID."),
  label: z.string(),
  description: z.string().optional(),
  media: z.array(QuestionMediaToolSchema).optional().describe("Option media."),
  needsNote: z.boolean().optional().describe("Require note."),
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
    multiline: z.boolean().optional().describe("Text multiline."),
    yesLabel: z.string().optional(),
    noLabel: z.string().optional(),
    options: z.array(QuestionOptionToolSchema).optional().describe("Choice 2-6; multi 2-12."),
    min: z.number().int().min(0).max(12).optional().describe("Multi min."),
    max: z.number().int().min(1).max(12).optional().describe("Multi max."),
    allowOther: z.boolean().optional(),
  }),
);

const QuestionMutationToolSchema = z
  .object({
    operation: z.enum(["ask", "update", "withdraw", "resolve", "escalate"]),
    id: z.string().optional().describe("Optional UUID for ask; required otherwise."),
    agentId: z.string().optional().describe("Child ID (resolve/escalate)."),
    question: z.string().optional(),
    why: z.string().optional().describe("Markdown why."),
    recommendedDefault: z.string().optional(),
    blocks: z.array(z.string()).optional().describe("Task IDs."),
    defaultAppliesAfter: z.string().nullable().optional().describe("ISO UTC >=15m."),
    input: QuestionInputToolSchema.optional().describe("Default: text."),
    recommendedOptionIds: z.array(z.string()).optional().describe("Default option IDs."),
    audience: z.enum(["auto", "owner"]).optional(),
    answer: z.string().optional().describe("Resolve answer."),
    optionIds: z.array(z.string()).optional().describe("Resolve options."),
    note: z.string().optional().describe("Triage note."),
    artifact: EscalateArtifactToolSchema.optional().describe("New visual (escalate)."),
  })
  .strict();

const UpdateQuestionsToolSchema = z.object({ mutation: QuestionMutationToolSchema }).strict();

const ChildQuestionMutationSchema = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("resolve"),
      agentId: z.string().trim().min(1),
      id: z.string().uuid(),
      answer: z.string().trim().min(1).max(4000),
      optionIds: z.array(z.string().min(1)).max(12).optional(),
      note: z.string().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("escalate"),
      agentId: z.string().trim().min(1),
      id: z.string().uuid(),
      question: z.string().trim().min(1).max(500).optional(),
      why: z.string().trim().min(1).max(2000).optional(),
      recommendedDefault: z.string().trim().min(1).max(2000).optional(),
      note: z.string().trim().max(500).optional(),
      artifact: PublishPreviewSchema.optional(),
    })
    .strict(),
]);

type QuestionToolsManager = Pick<AgentManager, "readQuestions" | "mutateQuestions"> &
  Partial<
    Pick<
      AgentManager,
      | "listChildQuestions"
      | "resolveChildQuestion"
      | "escalateChildQuestion"
      | "resolveQuestionMediaPath"
    >
  >;

function result(value: unknown): PaseoToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

const ChildQuestionOperationProbeSchema = z.object({
  mutation: z.object({
    operation: z.enum(["resolve", "escalate"]),
  }),
});

function isChildQuestionOperation(input: unknown): boolean {
  return ChildQuestionOperationProbeSchema.safeParse(input).success;
}

async function handleChildQuestionMutation(
  manager: QuestionToolsManager,
  callerAgentId: string,
  input: unknown,
): Promise<PaseoToolResult> {
  const parsed = z.object({ mutation: ChildQuestionMutationSchema }).strict().safeParse(input);
  if (!parsed.success) {
    throw new PaseoToolInputError(parsed.error.message, parsed.error.issues);
  }
  const req = parsed.data.mutation;
  if (req.operation === "resolve") {
    if (!manager.resolveChildQuestion) {
      throw new Error("Child question resolution is not available on this daemon");
    }
    return result(
      await manager.resolveChildQuestion(callerAgentId, {
        agentId: req.agentId,
        questionId: req.id,
        answer: req.answer,
        optionIds: req.optionIds,
        note: req.note,
      }),
    );
  }
  if (!manager.escalateChildQuestion) {
    throw new Error("Child question escalation is not available on this daemon");
  }
  return result(
    await manager.escalateChildQuestion(callerAgentId, {
      agentId: req.agentId,
      questionId: req.id,
      question: req.question,
      why: req.why,
      recommendedDefault: req.recommendedDefault,
      note: req.note,
      artifact: req.artifact,
    }),
  );
}

export function createQuestionTools(
  manager: QuestionToolsManager,
  callerAgentId?: string,
): PaseoToolDefinition[] {
  return [
    {
      name: "get_questions",
      title: "Read open questions",
      description: 'Read thread questions, or scope "children" for routed child questions.',
      inputSchema: ReadQuestionsSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) {
          throw new Error("An agent-scoped caller identity is required");
        }
        const parsed = ReadQuestionsSchema.parse(input);
        if (parsed.scope === "children") {
          if (!manager.listChildQuestions) {
            throw new Error("Child question review is not available on this daemon");
          }
          return result({ questions: await manager.listChildQuestions(callerAgentId) });
        }
        const visible = questionsForAgent(await manager.readQuestions(callerAgentId));
        const resolvePath = manager.resolveQuestionMediaPath?.bind(manager);
        // Delivered answer photos carry a path on this host so the agent can open them again.
        const questions = resolvePath
          ? await Promise.all(
              visible.map(async (question) => {
                if (!question.answerMedia?.length) return question;
                const answerMedia = await Promise.all(
                  question.answerMedia.map(async (item) => {
                    const localPath = await resolvePath(item.id).catch(() => null);
                    return localPath ? { ...item, path: localPath } : item;
                  }),
                );
                return { ...question, answerMedia };
              }),
            )
          : visible;
        return result({ questions });
      },
    },
    {
      name: "update_questions",
      title: "Ask, revise, or triage questions",
      description:
        "Use for every question, including non-blocking questions, from the owning thread (never proxy). Ask accepts optional UUID; ops: ask/update/withdraw, resolve/escalate child.",
      inputSchema: UpdateQuestionsToolSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) {
          throw new Error("An agent-scoped caller identity is required");
        }
        if (isChildQuestionOperation(input)) {
          return handleChildQuestionMutation(manager, callerAgentId, input);
        }
        const parsed = UpdateQuestionsSchema.safeParse(input);
        if (!parsed.success) {
          throw new PaseoToolInputError(parsed.error.message, parsed.error.issues);
        }
        const mutation =
          parsed.data.mutation.operation === "ask" && !parsed.data.mutation.id
            ? { ...parsed.data.mutation, id: randomUUID() }
            : parsed.data.mutation;
        return result({
          questions: questionsForAgent(await manager.mutateQuestions(callerAgentId, mutation)),
        });
      },
    },
  ];
}
