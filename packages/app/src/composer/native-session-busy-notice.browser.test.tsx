import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { NativeSessionBusyNotice } from "./native-session-busy-notice";

const continueAgentInNativeCopy = vi.fn(async (_agentId: string, _sessionId: string) => {});
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({ sessions: { "server-1": { client: { continueAgentInNativeCopy } } } }),
  },
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));

let root: Root;
let container: HTMLDivElement;
const refusal = {
  kind: "native_session_busy",
  sessionId: "native-1",
  holder: { kind: "chatgpt_desktop" },
  canContinueInCopy: true,
};

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  continueAgentInNativeCopy.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(props: {
  refusal: typeof refusal;
  onSend: () => void;
  onCopied?: () => void;
  retryDisabled?: boolean;
}) {
  const fixtureProps = { onCopied: () => {}, retryDisabled: false, ...props };
  act(() =>
    root.render(
      <NativeSessionBusyNotice
        serverId="server-1"
        agentId="agent-1"
        sending={false}
        {...fixtureProps}
      />,
    ),
  );
}

test("continuing in a copy confirms recovery and leaves the draft unsent", async () => {
  const onSend = vi.fn();
  const events: string[] = [];
  continueAgentInNativeCopy.mockImplementationOnce(async () => {
    events.push("copied");
  });
  render({ refusal, onSend, onCopied: () => events.push("confirmed") });

  await page.getByTestId("composer-native-session-busy-copy").click();

  await expect.poll(() => events).toEqual(["copied", "confirmed"]);
  expect(onSend).not.toHaveBeenCalled();
  expect(continueAgentInNativeCopy).toHaveBeenCalledWith("agent-1", "native-1");
});

test("try again sends the draft, and a refusal that allows no copy offers none", async () => {
  const onSend = vi.fn();
  const retryOnly = { ...refusal, canContinueInCopy: false };
  render({ refusal: retryOnly, onSend, retryDisabled: true });

  expect(container.querySelector('[data-testid="composer-native-session-busy-copy"]')).toBeNull();
  const retry = page.getByTestId("composer-native-session-busy-retry");
  await expect.element(retry, { timeout: 1000 }).toBeDisabled();
  expect(onSend).not.toHaveBeenCalled();

  render({ refusal: retryOnly, onSend });
  await retry.click();

  expect(onSend).toHaveBeenCalledTimes(1);
  expect(continueAgentInNativeCopy).not.toHaveBeenCalled();
});
