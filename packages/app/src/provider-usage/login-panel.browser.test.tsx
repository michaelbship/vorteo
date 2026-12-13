import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  ProviderAccountMetadata,
  ProviderLoginState,
} from "@getpaseo/protocol/provider-login";
import { ProviderLoginPanel } from "./login-panel";
import {
  useClaudeSignInUpgradeAvailable,
  useProviderLogin,
  useSharedInstallationSignIn,
} from "./use-provider-login";

const sessionState = vi.hoisted(() => ({
  genericAccountCreation: true,
}));

vi.mock("@/execution-installation/panel", () => ({
  PasswordFileHint: () => null,
  useInstallationOwnerAccess: () => ({
    status: "none",
    busy: false,
    error: null,
    unlock: vi.fn(),
    lock: vi.fn(),
  }),
}));
vi.mock("@/utils/copy-to-clipboard", () => ({ copyToClipboard: vi.fn() }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("./refresh-after-sign-in", () => ({ useRefreshAfterSignIn: () => undefined }));
vi.mock("./codex-adoption", () => ({
  CodexAdoptionSection: () => null,
  useCodexAdoptionOffered: () => false,
  useCodexSwitchOffered: () => false,
}));
vi.mock("./use-provider-login", () => ({
  useProviderLogin: vi.fn(),
  useSharedInstallationSignIn: vi.fn(),
  useClaudeSignInUpgradeAvailable: vi.fn(),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({
      sessions: {
        host: {
          serverInfo: {
            features: {
              providerAccountLogin: true,
              claudeAccountCreation: true,
              genericAccountCreation: sessionState.genericAccountCreation,
            },
            permissions: ["daemon.manage"],
          },
        },
      },
    }),
}));

type Login = ReturnType<typeof useProviderLogin>;

const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const ANTIGRAVITY_ACCOUNTS: ProviderAccountMetadata = {
  loginMode: "oauth-code",
  perEnvironmentSignIn: true,
  signInButtonLabel: "Open Antigravity sign-in",
  codeInputPrompt: "Paste the authorization code or callback URL from Google",
  startFailureMessage: "Could not start Antigravity sign-in.",
};

function makeLogin(state: Login["state"], overrides: Partial<Login> = {}): Login {
  return {
    state,
    shared: false,
    sharedClaude: false,
    synchronization: undefined,
    connected: true,
    busy: false,
    actionPending: false,
    readFailed: false,
    actionFailed: false,
    refreshing: false,
    start: vi.fn(),
    signOut: vi.fn(),
    cancel: vi.fn(),
    submitCode: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  };
}

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  sessionState.genericAccountCreation = true;
  vi.mocked(useSharedInstallationSignIn).mockReturnValue(false);
  vi.mocked(useClaudeSignInUpgradeAvailable).mockReturnValue(false);
  await page.viewport(1280, 800);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.resetAllMocks();
});

function renderPanel(props: Parameters<typeof ProviderLoginPanel>[0]) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<ProviderLoginPanel {...props} />));
}

test("renders custom sign-in button and BrowserCodeChallenge with Antigravity copy", async () => {
  const start = vi.fn();
  vi.mocked(useProviderLogin).mockReturnValue(makeLogin({ status: "idle" }, { start }));

  renderPanel({
    serverId: "host",
    providerId: "antigravity-account-1",
    name: "Antigravity 1",
    provider: "antigravity",
    providerLabel: "Antigravity",
    accounts: ANTIGRAVITY_ACCOUNTS,
  });

  await page.getByRole("button", { name: "Open Antigravity sign-in" }).click();
  expect(start).toHaveBeenCalledOnce();

  const submitCode = vi.fn(
    async (): Promise<ProviderLoginState> => ({ status: "verifying", attemptId: ATTEMPT }),
  );
  vi.mocked(useProviderLogin).mockReturnValue(
    makeLogin(
      {
        status: "waiting",
        attemptId: ATTEMPT,
        verificationUrl: "https://accounts.google.com/o/oauth2/auth",
        userCode: "",
        inputRequired: true,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
      { submitCode },
    ),
  );

  act(() =>
    root.render(
      <ProviderLoginPanel
        serverId="host"
        providerId="antigravity-account-1"
        name="Antigravity 1"
        provider="antigravity"
        providerLabel="Antigravity"
        accounts={ANTIGRAVITY_ACCOUNTS}
      />,
    ),
  );

  await expect.element(page.getByTestId("antigravity-browser-login")).toBeInTheDocument();
  const codeInput = page.getByTestId("antigravity-login-code");
  await expect
    .element(codeInput)
    .toHaveAttribute("placeholder", "Paste the authorization code or callback URL from Google");
  await codeInput.fill("https://antigravity.google/oauth-callback?code=abc");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => submitCode.mock.calls.length).toBe(1);
  expect(submitCode).toHaveBeenCalledWith("https://antigravity.google/oauth-callback?code=abc");
});

test("renders device-code UI when generic provider declares loginMode device-code", async () => {
  vi.mocked(useProviderLogin).mockReturnValue(
    makeLogin({
      status: "waiting",
      attemptId: ATTEMPT,
      verificationUrl: "https://example.invalid/device",
      userCode: "ABCD-1234",
      inputRequired: false,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }),
  );

  renderPanel({
    serverId: "host",
    providerId: "custom-account-1",
    name: "Custom 1",
    provider: "custom",
    providerLabel: "Custom",
    accounts: { loginMode: "device-code" },
  });

  await expect.element(page.getByTestId("provider-device-login")).toBeInTheDocument();
  await expect.element(page.getByTestId("provider-login-code")).toBeInTheDocument();
});

test("renders no interactive sign-in card when loginMode is none", () => {
  vi.mocked(useProviderLogin).mockReturnValue(makeLogin({ status: "idle" }));

  renderPanel({
    serverId: "host",
    providerId: "custom-account-1",
    name: "Custom 1",
    provider: "custom",
    providerLabel: "Custom",
    accounts: { loginMode: "none" },
  });

  expect(container.querySelector('[data-testid="provider-login-panel"]')).toBeNull();
});

test("gates generic providers on genericAccountCreation capability", () => {
  sessionState.genericAccountCreation = false;
  vi.mocked(useProviderLogin).mockReturnValue(makeLogin({ status: "idle" }));

  renderPanel({
    serverId: "host",
    providerId: "antigravity-account-1",
    name: "Antigravity 1",
    provider: "antigravity",
    providerLabel: "Antigravity",
    accounts: ANTIGRAVITY_ACCOUNTS,
  });

  expect(container.textContent).toContain("Update this host to connect accounts here.");
});

test("preserves claude-browser-login and claude-login-code test IDs", async () => {
  vi.mocked(useProviderLogin).mockReturnValue(
    makeLogin({
      status: "waiting",
      attemptId: ATTEMPT,
      verificationUrl: "https://claude.ai/oauth",
      userCode: "",
      inputRequired: true,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }),
  );

  renderPanel({
    serverId: "host",
    providerId: "claude-one",
    name: "Claude 1",
    provider: "claude",
  });

  await expect.element(page.getByTestId("claude-browser-login")).toBeInTheDocument();
  await expect.element(page.getByTestId("claude-login-code")).toBeInTheDocument();
  await expect
    .element(page.getByTestId("claude-login-code"))
    .toHaveAttribute("placeholder", "Paste the code");
});
