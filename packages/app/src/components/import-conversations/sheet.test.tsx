/**
 * @vitest-environment jsdom
 */
// Scenarios from the review of the Bring in conversations sheet: the import runs the plan the
// Check step showed, the Done step names why a conversation stayed out, and a retry or a lost
// connection never makes results look better or worse than the Host reported.
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  ImportConversationEntry,
  ImportConversationResultItem,
  ImportConversationsFound,
  ImportConversationsInput,
  ImportConversationsOptions,
  ImportConversationsResult,
} from "@getpaseo/client/internal/daemon-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImportConversationsSheet } from "./sheet";

vi.hoisted(() => {
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
});

// Styles play no part in these scenarios: every theme value is an empty object or zero.
const { deepTheme } = vi.hoisted(() => {
  const handler: ProxyHandler<object> = {
    get: (_target, key) => (key === Symbol.toPrimitive ? () => 0 : new Proxy({}, handler)),
  };
  return { deepTheme: new Proxy({}, handler) };
});

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
  useUnistyles: () => ({ theme: deepTheme }),
  withUnistyles:
    (Component: React.ComponentType<Record<string, unknown>>) =>
    ({ uniProps: _uniProps, ...rest }: { uniProps?: unknown } & Record<string, unknown>) =>
      React.createElement(Component, rest),
}));

vi.mock("lucide-react-native", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Icon = () => null;
  return Object.fromEntries(Object.keys(actual).map((name) => [name, Icon]));
});

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/components/provider-icons", () => ({
  useProviderIcon: () => () => null,
  useProviderIcons: () => () => () => null,
}));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => null }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [], supportsSnapshot: true }),
}));

const connection = vi.hoisted(() => ({ connected: true }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "server-1", label: "workbench" }],
  useHostRuntimeIsConnected: () => connection.connected,
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    header,
    children,
    footer,
    testID,
  }: {
    visible: boolean;
    header?: { title: string; back?: { onPress: () => void } };
    children: ReactNode;
    footer?: ReactNode;
    testID?: string;
  }) =>
    visible ? (
      <section data-testid={testID}>
        {header?.back ? (
          <button type="button" data-testid={`${testID}-back`} onClick={header.back.onPress}>
            back
          </button>
        ) : null}
        {children}
        {footer}
      </section>
    ) : null,
}));

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

function conversation(
  id: string,
  ageDays: number,
  project: { id: string | null; name: string },
): ImportConversationEntry {
  return {
    providerId: "claude",
    providerLabel: "Claude",
    programId: "claude",
    programLabel: "Claude",
    providerHandleId: id,
    cwd: `/work/${project.name}`,
    title: `Conversation ${id}`,
    lastActivityAt: new Date(NOW - ageDays * DAY).toISOString(),
    status: "available",
    placement: {
      projectId: project.id,
      projectName: project.name,
      placement: project.id ? "existing_workspace" : "new_project",
    },
  };
}

const billing = { id: "prj_billing", name: "billing-service" };
const docs = { id: "prj_docs", name: "docs-site" };
const cli = { id: null, name: "cli-prototype" };

function result(
  entry: ImportConversationEntry,
  outcome: string,
  extra: Partial<ImportConversationResultItem> = {},
): ImportConversationResultItem {
  return {
    providerId: entry.providerId,
    providerHandleId: entry.providerHandleId,
    programId: entry.programId,
    title: entry.title,
    outcome,
    placement: entry.placement,
    ...extra,
  };
}

function change(name: string, isNew: boolean, now: number, added: number) {
  return {
    projectId: isNew ? null : `prj_${name}`,
    projectName: name,
    isNew,
    threadsNow: now,
    threadsAdded: added,
  };
}

function answer(
  items: ImportConversationResultItem[],
  projects: ImportConversationsResult["projects"],
  dryRun: boolean,
): ImportConversationsResult {
  return {
    requestId: "r",
    dryRun,
    items,
    projects,
    otherProjectCount: 0,
    sources: [{ programId: "claude", programLabel: "Claude", count: items.length }],
    error: null,
  };
}

interface Pending {
  input: ImportConversationsInput;
  options?: ImportConversationsOptions;
  resolve: (value: ImportConversationsResult) => void;
  reject: (error: Error) => void;
}

function fakeHost(conversations: ImportConversationEntry[]) {
  const checks: Pending[] = [];
  const runs: Pending[] = [];
  const found: ImportConversationsFound = {
    requestId: "f",
    conversations,
    limitedProviders: [],
    providerErrors: [],
    error: null,
  };
  const client = {
    findImportConversations: vi.fn(async () => found),
    importConversations: vi.fn(
      (input: ImportConversationsInput, options?: ImportConversationsOptions) =>
        new Promise<ImportConversationsResult>((resolve, reject) => {
          (input.dryRun ? checks : runs).push({ input, options, resolve, reject });
        }),
    ),
  };
  return { client, checks, runs };
}

const closeSheet = () => undefined;
const openThread = async () => true;

function renderSheet(client: ReturnType<typeof fakeHost>["client"]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ImportConversationsSheet
        visible
        client={client as never}
        serverId="server-1"
        onClose={closeSheet}
        onOpenThread={openThread}
      />
    </QueryClientProvider>,
  );
}

const planAll = (entries: ImportConversationEntry[]) =>
  entries.map((entry) => result(entry, "will_import"));

const press = (testId: string) => fireEvent.click(screen.getAllByTestId(testId).at(-1)!);
const sentHandles = (pending: Pending) =>
  pending.input.conversations.map((selection) => selection.providerHandleId).sort();

afterEach(() => {
  cleanup();
  connection.connected = true;
});

describe("Bring in conversations sheet", () => {
  it("shows the plan for the current choice, not a late answer for an earlier one", async () => {
    const a = conversation("a", 2, billing);
    const old = conversation("old", 40, docs);
    const c = conversation("c", 3, cli);
    const live = conversation("live", 1, billing);
    const host = fakeHost([a, old, c, live]);
    renderSheet(host.client);
    await waitFor(() =>
      expect(
        screen.getAllByTestId("import-conversations-program-count-claude").length,
      ).toBeGreaterThan(0),
    );
    await act(async () => press("import-conversations-continue"));

    // Everything, then back to choose Recent: the first check is still on its way.
    await act(async () => press("import-conversations-mode-all"));
    await act(async () => press("import-conversations-continue"));
    await waitFor(() => expect(host.checks).toHaveLength(1));
    await act(async () => press("import-conversations-sheet-back"));
    await act(async () => press("import-conversations-mode-recent"));
    await act(async () => press("import-conversations-continue"));
    await waitFor(() => expect(host.checks).toHaveLength(2));

    // The Host now sees "live" open elsewhere; the later check answers first.
    await act(async () =>
      host.checks[1]!.resolve(
        answer(
          [
            result(a, "will_import"),
            result(c, "will_import"),
            result(live, "skipped", { reason: "in_use" }),
          ],
          [change("billing-service", false, 1, 1), change("cli-prototype", true, 0, 1)],
          true,
        ),
      ),
    );
    await act(async () =>
      host.checks[0]!.resolve(
        answer(
          [
            result(a, "will_import"),
            result(old, "will_import"),
            result(c, "will_import"),
            result(live, "will_import"),
          ],
          [
            change("billing-service", false, 1, 2),
            change("docs-site", false, 0, 1),
            change("cli-prototype", true, 0, 1),
          ],
          true,
        ),
      ),
    );
    // The stale answer never shows: docs-site was only in the first plan.
    await waitFor(() =>
      expect(
        screen.getAllByTestId("import-conversations-change-billing-service").length,
      ).toBeGreaterThan(0),
    );
    expect(screen.queryAllByTestId("import-conversations-change-docs-site")).toHaveLength(0);
  });

  it("brings in only what the check listed, and keeps left-out projects out of the run", async () => {
    const a = conversation("a", 2, billing);
    const c = conversation("c", 3, cli);
    const live = conversation("live", 1, billing);
    const host = fakeHost([a, c, live]);
    renderSheet(host.client);
    await waitFor(() =>
      expect(
        screen.getAllByTestId("import-conversations-program-count-claude").length,
      ).toBeGreaterThan(0),
    );
    await act(async () => press("import-conversations-continue"));
    await act(async () => press("import-conversations-mode-all"));
    await act(async () => press("import-conversations-continue"));
    await waitFor(() => expect(host.checks).toHaveLength(1));
    // Since the list was read, "live" was written to; the Host's check leaves it out.
    await act(async () =>
      host.checks[0]!.resolve(
        answer(
          [
            result(a, "will_import"),
            result(c, "will_import"),
            result(live, "skipped", { reason: "in_use" }),
          ],
          [change("billing-service", false, 1, 1), change("cli-prototype", true, 0, 1)],
          true,
        ),
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("import-conversations-leave-out").length).toBeGreaterThan(0),
    );
    await act(async () => press("import-conversations-leave-out"));
    await act(async () => press("import-conversations-start"));
    await waitFor(() => expect(host.runs).toHaveLength(1));
    expect(sentHandles(host.runs[0]!)).toEqual(["a"]);
    expect(host.runs[0]!.input.newProjects).toBe("skip");
  });

  it("does not report conversations the owner left out as changed after the check", async () => {
    const a = conversation("a", 2, billing);
    const a2 = conversation("a2", 2, billing);
    const c = conversation("c", 3, cli);
    const host = fakeHost([a, a2, c]);
    renderSheet(host.client);
    await waitFor(() =>
      expect(
        screen.getAllByTestId("import-conversations-program-count-claude").length,
      ).toBeGreaterThan(0),
    );
    await act(async () => press("import-conversations-continue"));
    await act(async () => press("import-conversations-mode-all"));
    await act(async () => press("import-conversations-continue"));
    await waitFor(() => expect(host.checks).toHaveLength(1));
    await act(async () =>
      host.checks[0]!.resolve(
        answer(
          [result(a, "will_import"), result(a2, "will_import"), result(c, "will_import")],
          [change("billing-service", false, 1, 2), change("cli-prototype", true, 0, 1)],
          true,
        ),
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("import-conversations-leave-out").length).toBeGreaterThan(0),
    );
    await act(async () => press("import-conversations-leave-out"));
    await act(async () => press("import-conversations-start"));
    await waitFor(() => expect(host.runs).toHaveLength(1));
    // The Host answers for whatever it was sent; a left-out conversation comes back as skipped.
    const sent = new Set(sentHandles(host.runs[0]!));
    await act(async () =>
      host.runs[0]!.resolve(
        answer(
          [
            result(a, "imported", { verified: true, agentId: "agent-a" }),
            result(a2, "imported", { verified: true, agentId: "agent-a2" }),
            ...(sent.has("c") ? [result(c, "skipped", { reason: "new_project_skipped" })] : []),
          ],
          [change("billing-service", false, 1, 2)],
          false,
        ),
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("import-conversations-done-title").length).toBeGreaterThan(0),
    );
    expect(screen.queryAllByTestId("import-conversations-skipped")).toHaveLength(0);
  });

  it("retries only conversations without a thread, keeps the Host's reasons after a lost connection, and waits for a connection", async () => {
    const a = conversation("a", 2, billing);
    const b = conversation("b", 2, billing);
    const c = conversation("c", 2, billing);
    const e = conversation("e", 2, billing);
    const host = fakeHost([a, b, c, e]);
    renderSheet(host.client);
    await waitFor(() =>
      expect(
        screen.getAllByTestId("import-conversations-program-count-claude").length,
      ).toBeGreaterThan(0),
    );
    await act(async () => press("import-conversations-continue"));
    await act(async () => press("import-conversations-mode-all"));
    await act(async () => press("import-conversations-continue"));
    await waitFor(() => expect(host.checks).toHaveLength(1));
    await act(async () =>
      host.checks[0]!.resolve(
        answer(planAll([a, b, c, e]), [change("billing-service", false, 0, 4)], true),
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("import-conversations-start").length).toBeGreaterThan(0),
    );
    await act(async () => press("import-conversations-start"));
    await waitFor(() => expect(host.runs).toHaveLength(1));

    // The Host reports three conversations, then the connection drops before the fourth.
    const run = host.runs[0]!;
    await act(async () => {
      run.options?.onItem?.(result(a, "imported", { verified: true, agentId: "agent-a" }), 1, 4);
      run.options?.onItem?.(
        result(b, "failed", {
          reason: "not_verified",
          verified: false,
          agentId: "agent-b",
          failedChecks: ["history_loaded"],
        }),
        2,
        4,
      );
      run.options?.onItem?.(
        result(c, "failed", { reason: "import_failed", message: "Provider refused" }),
        3,
        4,
      );
      run.reject(new Error("Connection lost"));
    });
    await waitFor(() =>
      expect(screen.getAllByTestId("import-conversations-retry-failed").length).toBeGreaterThan(0),
    );

    // The retry sends only conversations with no thread: c failed on the Host, e was never reported.
    await act(async () => press("import-conversations-retry-failed"));
    await waitFor(() => expect(host.runs).toHaveLength(2));
    expect(sentHandles(host.runs[1]!)).toEqual(["c", "e"]);
  });

  it("does not offer Try again while the Host is unreachable", async () => {
    const a = conversation("a", 2, billing);
    const c = conversation("c", 2, billing);
    const host = fakeHost([a, c]);
    renderSheet(host.client);
    await waitFor(() =>
      expect(
        screen.getAllByTestId("import-conversations-program-count-claude").length,
      ).toBeGreaterThan(0),
    );
    await act(async () => press("import-conversations-continue"));
    await act(async () => press("import-conversations-mode-all"));
    await act(async () => press("import-conversations-continue"));
    await waitFor(() => expect(host.checks).toHaveLength(1));
    await act(async () =>
      host.checks[0]!.resolve(
        answer(planAll([a, c]), [change("billing-service", false, 0, 2)], true),
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("import-conversations-start").length).toBeGreaterThan(0),
    );
    await act(async () => press("import-conversations-start"));
    await waitFor(() => expect(host.runs).toHaveLength(1));
    // The connection drops part way through the run.
    connection.connected = false;
    await act(async () => {
      host.runs[0]!.options?.onItem?.(
        result(a, "imported", { verified: true, agentId: "agent-a" }),
        1,
        2,
      );
      host.runs[0]!.reject(new Error("Connection lost"));
    });
    await waitFor(() =>
      expect(screen.getAllByTestId("import-conversations-retry-failed").length).toBeGreaterThan(0),
    );
    press("import-conversations-retry-failed");
    expect(host.runs).toHaveLength(1);
  });
});
