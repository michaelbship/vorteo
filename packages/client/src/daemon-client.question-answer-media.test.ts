import { describe, expect, it } from "vitest";
import { DaemonClient } from "./daemon-client.js";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";

function createTestClient(features: Record<string, boolean>) {
  const sent: unknown[] = [];
  const client = new DaemonClient({
    url: "ws://localhost:6767/ws",
    clientId: "test-client",
    clientType: "browser",
  });
  const internal = client as unknown as {
    lastServerInfoMessage: { features: Record<string, boolean> };
    sendNamespacedCorrelatedSessionRequest: (args: {
      message: Record<string, unknown>;
    }) => Promise<
      Extract<SessionOutboundMessage, { type: "agent.questions.answer.response" }>["payload"]
    >;
  };
  internal.lastServerInfoMessage = { features };
  internal.sendNamespacedCorrelatedSessionRequest = async ({ message }) => {
    sent.push(message);
    return {
      agentId: String(message.agentId),
      requestId: "req-1",
      questions: [],
      error: null,
    };
  };
  return { client, sent };
}

describe("DaemonClient.answerAgentQuestion media capability gating", () => {
  const qId = "e8a4c219-6f3b-4d8e-9a51-3b7d90c4e2f6";
  const upload = {
    id: "upload_abc123",
    fileName: "screenshot.png",
    mimeType: "image/png",
    size: 1024,
  };

  it("refuses sending attachments when daemon lacks agentQuestionAnswerMedia", async () => {
    const { client, sent } = createTestClient({
      agentQuestions: true,
      agentQuestionInputs: true,
    });
    await expect(
      client.answerAgentQuestion("agent-1", qId, "[1 image attached]", {
        source: "edited",
        attachments: [upload],
      }),
    ).rejects.toThrow(/Update the daemon before attaching images/);
    expect(sent).toHaveLength(0);
  });

  it("still sends ordinary answers without attachments to older daemons", async () => {
    const { client, sent } = createTestClient({
      agentQuestions: true,
      agentQuestionInputs: true,
    });
    await client.answerAgentQuestion("agent-1", qId, "Ship it", {
      optionIds: ["yes"],
      source: "recommended",
    });
    expect(sent).toEqual([
      {
        type: "agent.questions.answer.request",
        agentId: "agent-1",
        questionId: qId,
        answer: "Ship it",
        optionIds: ["yes"],
        source: "recommended",
      },
    ]);
  });

  it("sends attachments when daemon advertises agentQuestionAnswerMedia", async () => {
    const { client, sent } = createTestClient({
      agentQuestions: true,
      agentQuestionInputs: true,
      agentQuestionAnswerMedia: true,
    });
    await client.answerAgentQuestion("agent-1", qId, "[1 image attached]", {
      source: "other",
      attachments: [upload],
    });
    expect(sent).toEqual([
      {
        type: "agent.questions.answer.request",
        agentId: "agent-1",
        questionId: qId,
        answer: "[1 image attached]",
        source: "other",
        attachments: [upload],
      },
    ]);
  });
});
