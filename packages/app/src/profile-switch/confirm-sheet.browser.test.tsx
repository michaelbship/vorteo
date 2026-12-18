import React, { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import {
  ProfileSwitchSheet,
  type ProfileSwitchCarry,
  type ProfileSwitchRequest,
} from "./confirm-sheet";

// The sheet's overlay layers belong to the shared component; this suite covers the
// switch states rendered inside it.
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    header,
    children,
    footer,
  }: {
    header: { title: string };
    children: React.ReactNode;
    footer: React.ReactNode;
  }) => (
    <div role="dialog" aria-label={header.title}>
      <h2>{header.title}</h2>
      {children}
      {footer}
    </div>
  ),
}));

// The test theme cannot colour the animated toggle; a checkbox stands in for what it reports.
vi.mock("@/components/ui/switch", async () => {
  const react = await import("react");
  function Switch({
    value,
    onValueChange,
    testID,
  }: {
    value: boolean;
    onValueChange?: (value: boolean) => void;
    testID?: string;
  }) {
    const change = react.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onValueChange?.(event.target.checked),
      [onValueChange],
    );
    return <input type="checkbox" checked={value} onChange={change} data-testid={testID} />;
  }
  return { Switch };
});

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  await page.viewport(1280, 800);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

interface Deferred {
  request: ProfileSwitchRequest;
  resolve: () => void;
  reject: (error: Error) => void;
}

/** Mirrors the picker: the sheet closes only after the daemon accepts the switch. */
function Harness({
  switches,
  onNewTask,
  busy,
  carries = "record",
  fullerRecord = true,
  historyQuestion,
}: {
  switches: Deferred[];
  onNewTask: () => void;
  busy: boolean;
  carries?: ProfileSwitchCarry;
  fullerRecord?: boolean;
  historyQuestion?: { asks: boolean; startsOn: boolean };
}) {
  const [open, setOpen] = useState(true);
  const close = useCallback(() => setOpen(false), []);
  const switchThread = useCallback(
    (request: ProfileSwitchRequest) =>
      new Promise<void>((resolve, reject) => {
        switches.push({ request, resolve, reject });
      }).then(close),
    [close, switches],
  );
  if (!open) return <span>Sheet closed</span>;
  return (
    <ProfileSwitchSheet
      profileName="Codex 2"
      busy={busy}
      afterTurnId={busy ? "current-turn" : undefined}
      carries={carries}
      fullerRecord={fullerRecord}
      historyQuestion={historyQuestion}
      onSwitch={switchThread}
      onNewTask={onNewTask}
      onClose={close}
    />
  );
}

function mount(
  switches: Deferred[],
  onNewTask = vi.fn(),
  busy = false,
  historyQuestion?: { asks: boolean; startsOn: boolean },
) {
  act(() =>
    root.render(
      <Harness
        switches={switches}
        onNewTask={onNewTask}
        busy={busy}
        historyQuestion={historyQuestion}
      />,
    ),
  );
  return onNewTask;
}

const switchButton = () => page.getByTestId("profile-switch-confirm");

test("shows progress while switching and closes when the daemon accepts", async () => {
  const switches: Deferred[] = [];
  mount(switches);
  await expect.element(page.getByText("Switch to Codex 2", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Switch in this thread", { exact: true })).toBeVisible();
  await expect.element(page.getByTestId("profile-switch-busy")).not.toBeInTheDocument();
  await switchButton().click();
  await expect.element(page.getByText("Switching...", { exact: true })).toBeVisible();
  await expect.element(page.getByTestId("profile-switch-new-task")).toBeDisabled();
  expect(switches).toHaveLength(1);
  expect(switches[0].request.stopTurn).toBe(false);
  // Not asked, so no answer goes with the switch.
  expect(switches[0].request.historyLookups).toBeUndefined();
  await act(async () => switches[0].resolve());
  await expect.element(page.getByText("Sheet closed", { exact: true })).toBeVisible();
});

// The owner's answer to whether the new session may look up earlier tool results: on by default,
// off once the owner declined on an earlier switch, and whatever the owner set it to.
test.each([
  { startsOn: true, flip: false, sent: true },
  { startsOn: true, flip: true, sent: false },
  { startsOn: false, flip: false, sent: false },
  { startsOn: false, flip: true, sent: true },
])("sends the owner's history lookup answer: starts $startsOn, flipped $flip", async (row) => {
  const switches: Deferred[] = [];
  mount(switches, vi.fn(), false, { asks: true, startsOn: row.startsOn });
  if (row.flip) await page.getByTestId("profile-switch-history-lookups").click();
  await switchButton().click();
  expect(switches[0].request.historyLookups).toBe(row.sent);
  await act(async () => switches[0].resolve());
});

test("schedules a switch against the current turn without stopping it", async () => {
  const switches: Deferred[] = [];
  mount(switches, vi.fn(), true);
  await page.getByTestId("profile-switch-after-turn").click();
  expect(switches[0].request).toMatchObject({ stopTurn: false, afterTurnId: "current-turn" });
  await act(async () => switches[0].resolve());
});

test("offers to stop a running turn and reports each stage", async () => {
  const switches: Deferred[] = [];
  mount(switches, vi.fn(), true);
  await expect.element(page.getByTestId("profile-switch-busy")).toBeVisible();
  await expect.element(page.getByText("Stop turn and switch", { exact: true })).toBeVisible();
  await switchButton().click();
  await expect.element(page.getByText("Stopping turn...", { exact: true })).toBeVisible();
  expect(switches[0].request.stopTurn).toBe(true);
  await act(async () => switches[0].request.onStage("switching"));
  await expect.element(page.getByText("Switching...", { exact: true })).toBeVisible();
  await act(async () => switches[0].resolve());
  await expect.element(page.getByText("Sheet closed", { exact: true })).toBeVisible();
});

test("keeps the daemon's refusal visible and lets the user retry", async () => {
  const switches: Deferred[] = [];
  mount(switches);
  await switchButton().click();
  await act(async () => switches[0].reject(new Error("Stop the running turn before switching.")));
  await expect
    .element(page.getByText("Stop the running turn before switching.", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Switch in this thread", { exact: true })).toBeVisible();
  await switchButton().click();
  expect(switches).toHaveLength(2);
  await act(async () => switches[1].resolve());
  await expect.element(page.getByText("Sheet closed", { exact: true })).toBeVisible();
});

// The body lists only what is true of the move in hand: a move that may keep the whole session
// lists it, conditionally when the outcome is unknown, with what changes if it cannot move; a new
// session lists what stays behind and the sensitive-text warning; and summary and tool activity
// appear only where the host records them.
test.each([
  { carries: "session" as const, fullerRecord: true },
  { carries: "record" as const, fullerRecord: true },
  { carries: "record" as const, fullerRecord: false },
  { carries: "unknown" as const, fullerRecord: true },
])(
  "lists what applies to a move that carries the $carries, fuller record $fullerRecord",
  async ({ carries, fullerRecord }) => {
    const record = carries === "record";
    const present = (testID: string, expected: boolean) =>
      expected
        ? expect.element(page.getByTestId(testID)).toBeVisible()
        : expect.element(page.getByTestId(testID)).not.toBeInTheDocument();
    act(() =>
      root.render(
        <Harness
          switches={[]}
          onNewTask={vi.fn()}
          busy={false}
          carries={carries}
          fullerRecord={fullerRecord}
        />,
      ),
    );
    await present("profile-switch-goes", true);
    await present("profile-switch-goes-session", carries === "session");
    await present("profile-switch-goes-unknown", carries === "unknown");
    await present("profile-switch-fallback-stays", !record);
    await present("profile-switch-goes-record", record);
    await present("profile-switch-goes-tool-activity", record && fullerRecord);
    await present("profile-switch-stays", record);
    await present("profile-switch-sensitive", record);
  },
);

test("offers the successor flow instead", async () => {
  const onNewTask = mount([]);
  await page.getByTestId("profile-switch-new-task").click();
  expect(onNewTask).toHaveBeenCalledTimes(1);
});
