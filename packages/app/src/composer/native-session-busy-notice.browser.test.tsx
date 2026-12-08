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

function render(props: { refusal: typeof refusal; onSend: () => void }) {
  act(() =>
    root.render(
      <NativeSessionBusyNotice serverId="server-1" agentId="agent-1" sending={false} {...props} />,
    ),
  );
}

test("continuing in a copy moves the thread to a copy, then sends the draft", async () => {
  const sent: string[] = [];
  continueAgentInNativeCopy.mockImplementationOnce(async () => {
    sent.push("copied");
  });
  render({ refusal, onSend: () => sent.push("sent") });

  await page.getByTestId("composer-native-session-busy-copy").click();

  await expect.poll(() => sent).toEqual(["copied", "sent"]);
  expect(continueAgentInNativeCopy).toHaveBeenCalledWith("agent-1", "native-1");
});

test("try again sends the draft, and a refusal that allows no copy offers none", async () => {
  const onSend = vi.fn();
  render({ refusal: { ...refusal, canContinueInCopy: false }, onSend });

  expect(container.querySelector('[data-testid="composer-native-session-busy-copy"]')).toBeNull();
  await page.getByTestId("composer-native-session-busy-retry").click();

  expect(onSend).toHaveBeenCalledTimes(1);
  expect(continueAgentInNativeCopy).not.toHaveBeenCalled();
});
