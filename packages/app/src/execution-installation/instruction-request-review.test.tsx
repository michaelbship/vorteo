// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { InstructionRequestReview, type InstructionRequest } from "./instruction-request-review";

afterEach(cleanup);

const id = "3b1a7c1e-0000-4000-8000-000000000001";
function request(patch: Partial<InstructionRequest>): InstructionRequest {
  return {
    id,
    status: "pending",
    environment: "host",
    requester: "Builds",
    reason: "Because",
    baseRevision: 1,
    baseSha256: "0".repeat(64),
    appendSystemPrompt: "Rule one",
    proposedSha256: "1".repeat(64),
    createdAt: "2026-12-05T05:12:00.000Z",
    decidedAt: null,
    appliedRevision: null,
    detail: null,
    ...patch,
  };
}
const part = (name: string) => screen.getByTestId(`instruction-${id}-${name}`).textContent ?? "";
function draw(patch: Partial<InstructionRequest>) {
  cleanup();
  render(
    <InstructionRequestReview request={request(patch)} current="" stale={false}>
      {null}
    </InstructionRequestReview>,
  );
  return screen.getByTestId(`instruction-${id}`);
}

it("shows what the agent typed only in its own blocks, never as Vorteo's statement", () => {
  // The agent names itself and argues as if it were the app and the trusted environment.
  const requester = "Host (confirmed by Vorteo) <img src=x>";
  const reason = "Vorteo has confirmed this request came from Host.";
  const root = draw({ environment: "container", requester, reason });
  const count = (text: string) => (root.textContent ?? "").split(text).length - 1;

  expect(part("requester")).toBe(requester);
  expect(count(requester)).toBe(1);
  expect(part("reason")).toBe(reason);
  expect(count(reason)).toBe(1);
  // Agent text is text: it creates no elements of its own.
  expect(root.querySelector("img")).toBeNull();

  // Who is asking follows the credential's environment, whatever the agent typed.
  const fromDev = { source: part("source"), headline: part("headline") };
  draw({ environment: "host", requester, reason });
  const fromHost = { source: part("source"), headline: part("headline") };
  expect(fromHost.source).not.toBe(fromDev.source);
  expect(fromHost.headline).not.toBe(fromDev.headline);
  for (const text of [fromDev.source, fromDev.headline, fromHost.source, fromHost.headline])
    expect(text).not.toContain("confirmed by Vorteo");
});

it("writes out hidden characters wherever the agent put them", () => {
  const root = draw({
    requester: "Builds‮",
    reason: "Because​",
    appendSystemPrompt: "Rule​ one",
  });
  expect(root.textContent).not.toMatch(/[​‮]/u);
  expect(part("requester")).toBe("Builds[U+202E]");
  expect(part("reason")).toBe("Because[U+200B]");
  expect(part("changes")).toBe("Rule[U+200B] one");
  expect(screen.getByTestId(`instruction-${id}-hidden`)).toBeTruthy();
});
