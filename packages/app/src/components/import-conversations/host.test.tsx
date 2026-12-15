// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecutionInstallation } from "@getpaseo/protocol/execution-installation";

const state = vi.hoisted(() => ({
  installation: null as ExecutionInstallation | null,
  opened: [] as Array<{ serverId: string; batch: boolean }>,
  chooseHost: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/components/import-conversations/sheet", () => ({
  ImportConversationsSheet: () => null,
}));
vi.mock("@/components/import-session-sheet", () => ({
  ImportSessionSheet: () => null,
}));
vi.mock("@/hooks/use-open-project", () => ({
  useOpenProject: () => vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
}));
vi.mock("@/utils/navigate-to-agent", () => ({
  navigateToAgent: vi.fn(),
}));
vi.mock("@/execution-installation/policy", () => ({
  findInstallationEnvironment: (installation: ExecutionInstallation | null, serverId: string) =>
    installation?.environments.find((environment) => environment.serverId === serverId) ?? null,
  readExecutionInstallation: () => state.installation,
}));
vi.mock("@/hosts/host-chooser", () => ({
  useHostChooser: () => state.chooseHost,
}));
vi.mock("@/runtime/host-features", () => ({
  selectHostFeature: () => true,
}));
vi.mock("@/stores/import-conversations-store", () => ({
  useImportConversationsStore: (
    selector: (s: { open: (req: { serverId: string; batch: boolean }) => void }) => unknown,
  ) => selector({ open: (req) => state.opened.push(req) }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => ({ sessions: {} }) },
}));

import { buildAddProjectMethods } from "@/add-project-flow/options";
import { useOpenImportConversations } from "./host";

const HOST_AND_DEV: ExecutionInstallation = {
  version: 1,
  installationId: "inst-1",
  origin: "https://vorteo.example.test",
  environments: [
    { kind: "host", serverId: "srv-host", endpoint: "vorteo.example.test/host", useTls: true },
    { kind: "container", serverId: "srv-dev", endpoint: "vorteo.example.test/dev", useTls: true },
  ],
};

describe("useOpenImportConversations and Add Project Dev container guard", () => {
  beforeEach(() => {
    state.installation = HOST_AND_DEV;
    state.opened.length = 0;
    state.chooseHost.mockReset();
  });

  it("refuses to open conversation import for a legacy Dev container inside openForHost", () => {
    const { result } = renderHook(() => useOpenImportConversations());

    act(() => {
      result.current.openForHost("srv-dev");
    });
    expect(state.opened).toEqual([]);

    act(() => {
      result.current.openForHost("srv-host");
    });
    expect(state.opened).toEqual([{ serverId: "srv-host", batch: true }]);
  });

  it("omits Bring in conversations from Add Project methods for a legacy Dev container", () => {
    const base = {
      label: "Dev",
      projectsRoot: null,
      canAddProject: true,
      canBrowseFolders: true,
      canBrowse: false,
      canCreateDirectory: true,
      canCloneGithubRepositories: true,
      canSearchGithubRepositories: true,
    };
    const devMethods = buildAddProjectMethods({ ...base, serverId: "srv-dev" }).map((m) => m.id);
    const hostMethods = buildAddProjectMethods({ ...base, serverId: "srv-host" }).map((m) => m.id);

    expect(devMethods).not.toContain("import-conversations");
    expect(hostMethods).toContain("import-conversations");
  });
});
