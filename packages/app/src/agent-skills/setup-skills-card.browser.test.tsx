import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import { SetupSkillsCard } from "./setup-skills-card";

const mocks = vi.hoisted(() => ({
  readSkillLibrary: vi.fn(),
  routerPush: vi.fn(),
}));

vi.mock("expo-router", () => ({
  router: { push: mocks.routerPush },
}));
vi.mock("@/execution-installation/profile-library", () => ({
  useProfileLibrary: () => ({
    library: {
      version: 2,
      revision: 1,
      defaultProfileId: "shared-profile/claude/site-planner",
      aliases: {},
      profiles: [
        {
          id: "shared-profile/claude/site-planner",
          name: "Site Planner",
          provider: "claude",
          instructions: "Double-check framing specs.",
          skillPolicy: { mode: "inherit", include: [], exclude: ["drywall-calc"] },
        },
      ],
    },
  }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: {
      providers: {
        "claude-work": { extends: "claude", label: "Work" },
      },
    },
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    readSkillLibrary: mocks.readSkillLibrary,
  }),
}));

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let mountCounter = 0;

function seedAgentSession() {
  usePanelStore.setState({ supportingCardExpanded: {}, inlineCardExpanded: {} });
  useSessionStore.setState({
    sessions: {
      "srv-host": {
        agents: new Map([
          [
            "agent-1",
            {
              serverId: "srv-host",
              id: "agent-1",
              provider: "claude-work",
              status: "idle",
              turn: "idle",
              createdAt: new Date(),
              updatedAt: new Date(),
              lastUserMessageAt: null,
              lastActivityAt: new Date(),
              capabilities: {},
              currentModeId: "default",
              availableModes: [{ id: "default", label: "Ask" }],
              pendingPermissions: [],
              persistence: null,
              title: "Cabinet measurements",
              cwd: "/projects/oak-st",
              model: "claude-opus-4-6",
              thinkingOptionId: "high",
              parentAgentId: null,
              labels: {},
              profile: { id: "shared-profile/claude/site-planner", name: "Site Planner" },
            } as never,
          ],
        ]),
        agentDetails: new Map(),
        serverInfo: { features: { skillLibrary: true } },
      } as never,
    },
  });
}

function seedInventory() {
  mocks.readSkillLibrary.mockResolvedValue({
    kind: "inventory",
    inventory: {
      observedAt: "2026-12-16T00:00:00.000Z",
      roots: [],
      limitations: [],
      skills: [
        {
          id: "s1",
          identity: "cabinet-specs",
          name: "cabinet-specs",
          description: "Standard cabinet dimensions and clearances.",
          path: "/projects/oak-st/.claude/skills/cabinet-specs",
          resolvedPath: null,
          owner: "project",
          providers: ["claude", "codex"],
          sha256: null,
          files: [],
          issues: [],
          source: null,
          managed: false,
          discovery: "filesystem",
        },
        {
          id: "s2",
          identity: "paseo",
          name: "paseo",
          description: "Work with threads and workspaces.",
          path: "/example/.agents/skills/paseo",
          resolvedPath: null,
          owner: "vorteo",
          providers: ["claude", "codex"],
          sha256: null,
          files: [],
          issues: [],
          source: null,
          managed: true,
          discovery: "filesystem",
        },
        {
          id: "s3",
          identity: "drywall-calc",
          name: "drywall-calc",
          description: "Sheet count estimates.",
          path: "/example/.agents/skills/drywall-calc",
          resolvedPath: null,
          owner: "personal",
          providers: ["claude"],
          sha256: null,
          files: [],
          issues: [],
          source: null,
          managed: false,
          discovery: "filesystem",
        },
      ],
    },
  });
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
  }
  root = null;
  container?.remove();
  container = null;
  document.body.replaceChildren();
  mocks.readSkillLibrary.mockReset();
  mocks.routerPush.mockReset();
});

async function mountCard(width = 1280) {
  await page.viewport(width, 800);
  seedAgentSession();
  seedInventory();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const harnessId = `setup-card-harness-${++mountCounter}`;
  container = document.createElement("div");
  container.setAttribute("data-testid", harnessId);
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <SetupSkillsCard serverId="srv-host" agentId="agent-1" />
      </QueryClientProvider>,
    );
  });
  return page.getByTestId(harnessId);
}

test("SetupSkillsCard mounts permanently, lazy-loads on expand, groups skills by source, and folds skipped skills", async () => {
  const scope = await mountCard(1280);
  await expect.element(scope.getByTestId("agent-setup-skills-card")).toBeVisible();
  expect(mocks.readSkillLibrary).not.toHaveBeenCalled();

  await scope.getByTestId("agent-setup-skills-toggle").click();
  await expect.element(scope.getByTestId("agent-setup-skills-body")).toBeVisible();
  await expect.element(scope.getByTestId("setup-skill-group:project")).toBeVisible();
  await expect.element(scope.getByTestId("setup-skill-group:vorteo")).toBeVisible();
  await expect.element(scope.getByTestId("setup-skill:cabinet-specs")).toBeVisible();
  await expect.element(scope.getByTestId("setup-skill:paseo")).toBeVisible();

  await scope.getByTestId("setup-skills-refresh").click();
  await expect.poll(() => mocks.readSkillLibrary.mock.calls.length).toBe(2);
});

test("SetupSkillsCard exposes skipped skills on a compact viewport", async () => {
  const scope = await mountCard(390);
  await scope.getByTestId("agent-setup-skills-toggle").click();
  await scope.getByTestId("setup-skills-skipped-toggle").click();
  await expect.element(scope.getByTestId("setup-skipped-skill:drywall-calc")).toBeVisible();
});
