import { describe, expect, it } from "vitest";
import { THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { startFromFolder } from "@/folders-view/dialogs/start-from-folder";
import {
  folderStartFolder,
  folderThreadOptions,
  planFolderStart,
  sheetPickedPlace,
} from "./folder-start";

const tree = {
  treeFolders: {
    house: { id: "house", name: "Oak St", parentId: null, createdAt: "" },
    kitchen: { id: "kitchen", name: "Oak St Kitchen", parentId: "house", createdAt: "" },
  },
  folderPlaces: { house: { serverId: "demo", path: "/redwood/oak" } },
  folderForward: { cabinets: "kitchen" },
  startingPlaces: {},
};

describe("folderStartFolder", () => {
  const ready = {
    structure: "folders" as const,
    folderId: "cabinets",
    tree,
    threadFoldersSupported: true,
  };

  it("is off while today's sidebar is drawn", () => {
    expect(folderStartFolder({ ...ready, structure: "today" })).toBeNull();
  });

  it("is off for a folder the tree does not hold", () => {
    expect(folderStartFolder({ ...ready, folderId: "garage" })).toBeNull();
  });

  it("is off when the sidebar's Host does not file threads", () => {
    expect(folderStartFolder({ ...ready, threadFoldersSupported: false })).toBeNull();
  });

  it("follows a removed folder's forward when every condition holds", () => {
    expect(folderStartFolder(ready)).toBe("kitchen");
  });
});

describe("planFolderStart", () => {
  const start = startFromFolder({
    folderId: "kitchen",
    serverId: "demo",
    picked: null,
    supported: true,
    tree,
    directoryAvailable: () => true,
  });
  const base = {
    start,
    launch: "chat" as const,
    createsWorktree: false,
    sheetDirectory: "/redwood",
    draftId: "draft-1",
  };
  const label = { [THREAD_FOLDER_ID_LABEL]: "kitchen" };

  it("creates a filed thread in the folder's place and reuses its live workspace", () => {
    expect(planFolderStart(base)).toEqual({
      route: "create-agent",
      cwd: "/redwood/oak",
      labels: label,
      reuseDirectoryRecord: true,
      idempotencyKey: "draft-1:thread",
      withPrompt: true,
    });
  });

  it("sends as before, unlabelled, outside folder mode", () => {
    expect(planFolderStart({ ...base, start: null })).toEqual({ route: "today" });
  });

  it("creates a worktree's workspace with the label on its thread when the daemon needs one", () => {
    expect(planFolderStart({ ...base, createsWorktree: true })).toEqual({
      route: "create-workspace",
      labels: label,
    });
  });

  it("creates a filed thread without a prompt for an empty send", () => {
    expect(planFolderStart({ ...base, launch: "empty" })).toMatchObject({
      route: "create-agent",
      withPrompt: false,
    });
  });

  it("launches a terminal as before", () => {
    expect(planFolderStart({ ...base, launch: "terminal" })).toEqual({ route: "today" });
  });

  it("files a thread sent into a related workspace", () => {
    expect(planFolderStart({ ...base, launch: "related" })).toEqual({
      route: "existing-workspace",
      labels: label,
    });
  });
});

describe("folderThreadOptions", () => {
  it("sends today's agent with the folder's directory, label and reuse choice", () => {
    const agent = {
      config: { provider: "codex" as const, cwd: "/redwood" },
      initialPrompt: "Measure the cabinets",
      clientMessageId: "draft-1:initial-message",
    };
    const options = folderThreadOptions(agent, {
      route: "create-agent",
      cwd: "/redwood/oak",
      labels: { [THREAD_FOLDER_ID_LABEL]: "kitchen" },
      reuseDirectoryRecord: true,
      idempotencyKey: "draft-1:thread",
      withPrompt: true,
    });
    expect(options).toEqual({
      config: { provider: "codex", cwd: "/redwood/oak" },
      initialPrompt: "Measure the cabinets",
      clientMessageId: "draft-1:initial-message",
      cwd: "/redwood/oak",
      labels: { [THREAD_FOLDER_ID_LABEL]: "kitchen" },
      reuseDirectoryRecord: true,
      idempotencyKey: "draft-1:thread",
    });
  });
});

describe("sheetPickedPlace", () => {
  it("drops a pick made on another daemon than the sheet now targets", () => {
    const pick = { pickedOn: "demo", selectedSourceDirectory: "/redwood/oak" };
    expect(sheetPickedPlace({ ...pick, serverId: "studio" })).toBeNull();
    expect(sheetPickedPlace({ ...pick, serverId: "demo" })).toEqual({
      serverId: "demo",
      path: "/redwood/oak",
    });
  });
});
