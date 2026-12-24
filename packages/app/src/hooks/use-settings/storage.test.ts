import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  APP_SETTINGS_KEY,
  APP_SETTINGS_QUERY_KEY,
  DEFAULT_APP_SETTINGS,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_CONTENT_FONT_SIZE,
  DEFAULT_UI_BASE_FONT_SIZE,
  defaultUiBaseFontSize,
  defaultContentFontSize,
  loadAppSettingsFromStorage,
  loadSettingsFromStorage,
  parseClampedFontSize,
  parseTerminalScrollbackLines,
  resolveContentMaxWidth,
  sanitizeFontFamily,
  saveAppSettings,
  savePluginThemeSnapshot,
  type AppSettings,
  type SettingsDeps,
} from "./storage";
import { createFakeDesktopBridge, createInMemoryKeyValueStorage } from "./fakes";
import {
  DEFAULT_SIDEBAR_ROW_ITEMS,
  SIDEBAR_ROW_ITEMS,
} from "@/components/sidebar/display-preferences/row-items";
import { DEFAULT_CONTENT_MAX_WIDTH, THEME_OPTIONS } from "@/styles/theme";
import {
  LAYOUT_SETTINGS,
  LAYOUT_SETTING_KEYS,
  layoutSettingFallback,
  resolveLayoutSetting,
} from "@/layout-settings/registry";
import { isSettingsGroupDefault, settingsGroupDefaults } from "./reset-groups";

const LEGACY_SETTINGS_KEY = "@paseo:settings";

function makeDeps(
  overrides: {
    storage?: ReturnType<typeof createInMemoryKeyValueStorage>;
    desktop?: ReturnType<typeof createFakeDesktopBridge>;
  } = {},
): SettingsDeps & {
  storage: ReturnType<typeof createInMemoryKeyValueStorage>;
  desktop: ReturnType<typeof createFakeDesktopBridge>;
} {
  return {
    storage: overrides.storage ?? createInMemoryKeyValueStorage(),
    desktop: overrides.desktop ?? createFakeDesktopBridge(),
  };
}

describe("loadAppSettingsFromStorage", () => {
  it.each([
    "light",
    "dark",
    "zinc",
    "midnight",
    "claude",
    "ghostty",
    "pureBlack",
    "scriptorium",
    "midas",
    "neon",
  ])("migrates and persists retired theme %s without losing font overrides", async (legacy) => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ theme: legacy, uiFontFamily: "Georgia" }),
      }),
    });
    const expected = legacy === "light" ? "starship-light" : "starship-dark";
    const result = await loadAppSettingsFromStorage(deps);
    expect(result.theme).toBe(expected);
    expect(result.uiFontFamily).toBe("Georgia");
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "{}").theme).toBe(expected);
    expect((await loadAppSettingsFromStorage(deps)).theme).toBe(expected);
  });
  it("preserves workspace defaults and distinct profiles for each account", async () => {
    const workspaceDefaults = {
      environment: "host",
      account: "installation-account/a",
      profilesByAccount: {
        "installation-account/a": "profile-one",
        "installation-account/b": "profile-two",
      },
    };
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ workspaceDefaults }),
      }),
    });
    expect((await loadAppSettingsFromStorage(deps)).workspaceDefaults).toEqual(workspaceDefaults);
  });

  it("persists file panel associations, including panels absent from this host", async () => {
    const deps = makeDeps();
    const queryClient = new QueryClient();
    const filePanelAssociations = {
      "ext:md": "builtin:markdown",
      "name:Dockerfile": "plugin:absent/container",
    };
    await saveAppSettings({ queryClient, deps, updates: { filePanelAssociations } });
    expect((await loadAppSettingsFromStorage(deps)).filePanelAssociations).toEqual(
      filePanelAssociations,
    );
  });

  it.each([undefined, null, [], "invalid", { "ext:md": 42 }])(
    "defaults malformed file panel associations without discarding other settings: %j",
    async (filePanelAssociations) => {
      const deps = makeDeps({
        storage: createInMemoryKeyValueStorage({
          [APP_SETTINGS_KEY]: JSON.stringify({ filePanelAssociations, vimKeybindings: true }),
        }),
      });
      const settings = await loadAppSettingsFromStorage(deps);
      expect(settings.filePanelAssociations).toEqual({});
      expect(settings.vimKeybindings).toBe(true);
    },
  );

  it("preserves a persisted steer send behavior", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        "@paseo:app-settings": JSON.stringify({ sendBehavior: "steer" }),
      }),
    });
    expect((await loadAppSettingsFromStorage(deps)).sendBehavior).toBe("steer");
  });

  it("keeps valid settings when another build wrote unknown fields or enum values", async () => {
    const stored = {
      theme: "starship-dark",
      contentFontSize: 16,
      sendBehavior: "future-mode",
      futureSetting: { enabled: true },
      sidebarRowItems: { host: false, futureRowItem: true },
    };
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify(stored),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.theme).toBe("starship-dark");
    expect(result.sendBehavior).toBe(DEFAULT_CLIENT_SETTINGS.sendBehavior);
    expect(result.sidebarRowItems.host).toBe(false);
    // Settings saved before accounts could be shown by lab keep showing the app.
    expect(result.providerMark).toBe("app");
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null")).toEqual(stored);
  });
  it("migrates a stored interrupt to steer and persists it", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ sendBehavior: "interrupt" }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.sendBehavior).toBe("steer");
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "{}").sendBehavior).toBe(
      "steer",
    );
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "{}")).not.toHaveProperty(
      "needsWrite",
    );
  });

  it("keeps an explicit services choice over the legacy scripts fallback", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({
          contentFontSize: 16,
          sidebarRowItems: { scripts: false, services: true },
        }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).sidebarRowItems.services).toBe(true);

    await saveAppSettings({
      queryClient: new QueryClient(),
      updates: {
        sidebarRowItems: { ...DEFAULT_SIDEBAR_ROW_ITEMS, services: true },
      },
      deps,
    });

    expect((await loadAppSettingsFromStorage(deps)).sidebarRowItems.services).toBe(true);
  });

  it("keeps an interrupt the user picked after the migration ran", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ sendBehavior: "interrupt" }),
      }),
    });
    await loadAppSettingsFromStorage(deps);
    await saveAppSettings({
      queryClient: new QueryClient(),
      updates: { sendBehavior: "interrupt" },
      deps,
    });

    expect((await loadAppSettingsFromStorage(deps)).sendBehavior).toBe("interrupt");
  });

  it("defaults theme to Dark Star when storage is empty", async () => {
    const deps = makeDeps();

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.theme).toBe("starship-dark");
  });

  it.each([{}, { theme: "removed-theme" }])(
    "defaults missing or invalid themes to Dark Star: %j",
    async (stored) => {
      const deps = makeDeps({
        storage: createInMemoryKeyValueStorage({
          [APP_SETTINGS_KEY]: JSON.stringify(stored),
        }),
      });
      expect((await loadAppSettingsFromStorage(deps)).theme).toBe("starship-dark");
    },
  );

  it.each(THEME_OPTIONS)("loads the persisted $name theme", async ({ name }) => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ theme: name }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.theme).toBe(name);
  });

  it("seeds storage with the client defaults when nothing is persisted", async () => {
    const deps = makeDeps();

    const result = await loadAppSettingsFromStorage(deps);

    expect(result).toEqual(DEFAULT_CLIENT_SETTINGS);
    expect(DEFAULT_CLIENT_SETTINGS.language).toBe("system");
    expect(DEFAULT_CLIENT_SETTINGS.chatDisplay).toBe("collapseTurns");
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null")).toEqual(
      DEFAULT_CLIENT_SETTINGS,
    );
  });

  it("defaults language to system when storage is empty", async () => {
    const deps = makeDeps();

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.language).toBe("system");
  });

  it("defaults workspace title source to title when storage is empty", async () => {
    const deps = makeDeps();

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.workspaceTitleSource).toBe("title");
  });

  it("enables the chat outline by default", async () => {
    const deps = makeDeps();

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.chatOutlineEnabled).toBe(true);
  });

  it("loads a disabled chat outline preference", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ chatOutlineEnabled: false }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.chatOutlineEnabled).toBe(false);
  });

  it("uses Enter to send by default", async () => {
    const deps = makeDeps();

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.sendShortcut).toBe("enter");
    expect(DEFAULT_CLIENT_SETTINGS.sendShortcut).toBe("enter");
  });

  it("loads the modifier Enter send preference", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ sendShortcut: "mod-enter" }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.sendShortcut).toBe("mod-enter");
  });

  it("falls back to Enter when the stored send shortcut is invalid", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ sendShortcut: "yes" }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.sendShortcut).toBe("enter");
  });

  it("defaults sidebar navigation items to an empty preference list", async () => {
    const deps = makeDeps();

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.sidebarNavItems).toEqual([]);
  });

  it("loads stored sidebar navigation items in order", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({
          sidebarNavItems: [
            { key: "history", visible: false },
            { key: "new-workspace", visible: true },
          ],
        }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.sidebarNavItems).toEqual([
      { key: "history", visible: false },
      { key: "new-workspace", visible: true },
    ]);
  });

  it("falls back to the default sidebar navigation items when the stored list is malformed", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ sidebarNavItems: [{ key: 3 }] }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.sidebarNavItems).toEqual([]);
  });

  it("loads stored sidebar footer items in order and defaults them to empty", async () => {
    expect((await loadAppSettingsFromStorage(makeDeps())).sidebarFooterItems).toEqual([]);

    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({
          sidebarFooterItems: [
            // A footer button that was configurable once; the sidebar model skips it.
            { key: "help", visible: false },
            { key: "plugin:sync:status", visible: true },
            { key: "usage", visible: false },
          ],
        }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.sidebarFooterItems).toEqual([
      { key: "help", visible: false },
      { key: "plugin:sync:status", visible: true },
      { key: "usage", visible: false },
    ]);
  });

  it("ignores retired usage pins and keeps the rest of the usage preferences", async () => {
    expect((await loadAppSettingsFromStorage(makeDeps())).usage).toEqual({
      displayAs: "used",
      serverId: null,
    });
    for (const usage of [
      {
        displayAs: "remaining",
        pinned: [{ sourceId: "codex", windowId: "weekly" }],
        serverId: "s",
      },
      { displayAs: "remaining", pins: [], serverId: "s" },
      { displayAs: "remaining", pins: "bad", pinned: 7, serverId: "s" },
    ]) {
      const deps = makeDeps({
        storage: createInMemoryKeyValueStorage({ [APP_SETTINGS_KEY]: JSON.stringify({ usage }) }),
      });
      expect((await loadAppSettingsFromStorage(deps)).usage).toEqual({
        displayAs: "remaining",
        serverId: "s",
      });
    }
    const malformed = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ usage: { displayAs: "percent", serverId: 42 } }),
      }),
    });
    expect((await loadAppSettingsFromStorage(malformed)).usage).toEqual({
      displayAs: "used",
      serverId: null,
    });
  });

  it("collapses legacy diff destinations into the former Explorer choice", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({
          openInSidePane: { explorerChanges: true, changesLinks: false },
        }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.openInSidePane.diffs).toBe(true);
    expect(result.openInSidePane).not.toHaveProperty("explorerChanges");
    expect(result.openInSidePane).not.toHaveProperty("changesLinks");
  });

  it("defaults PRs to Explorer and preserves the legacy side choice", async () => {
    const defaults = await loadAppSettingsFromStorage(makeDeps());
    const legacySide = await loadAppSettingsFromStorage(
      makeDeps({
        storage: createInMemoryKeyValueStorage({
          [APP_SETTINGS_KEY]: JSON.stringify({ openInSidePane: { pullRequests: true } }),
        }),
      }),
    );

    expect(defaults.pullRequestOpenLocation).toBe("explorer");
    expect(legacySide.pullRequestOpenLocation).toBe("side");
    expect(legacySide.openInSidePane).not.toHaveProperty("pullRequests");
  });

  it("loads configured terminal scrollback lines from app settings", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ terminalScrollbackLines: 42_000 }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.terminalScrollbackLines).toBe(42_000);
  });

  it("loads configured workspace title source from app settings", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ workspaceTitleSource: "branch", providerMark: "lab" }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.workspaceTitleSource).toBe("branch");
    expect(result.providerMark).toBe("lab");
  });

  it("drops an unknown workspace title source back to title", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ workspaceTitleSource: "directory" }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.workspaceTitleSource).toBe("title");
  });

  it("normalizes terminal scrollback lines from storage", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ terminalScrollbackLines: 1_000_000.9 }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.terminalScrollbackLines).toBe(1_000_000);
  });

  it("migrates the legacy theme key into the new settings object", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [LEGACY_SETTINGS_KEY]: JSON.stringify({
          theme: "starship-dark",
          manageBuiltInDaemon: false,
          releaseChannel: "beta",
        }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result).toEqual({
      ...DEFAULT_CLIENT_SETTINGS,
      theme: "starship-dark",
      contentFontSize: DEFAULT_UI_BASE_FONT_SIZE,
      chatDisplay: "full",
    });
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null")).toEqual({
      manageBuiltInDaemon: false,
      releaseChannel: "beta",
      ...result,
    });
  });

  it("preserves the legacy key's explicit interface size as content size", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [LEGACY_SETTINGS_KEY]: JSON.stringify({ uiBaseFontSize: 17 }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.uiBaseFontSize).toBe(17);
    expect(result.contentFontSize).toBe(17);
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null")).toMatchObject({
      uiBaseFontSize: 17,
      contentFontSize: 17,
    });
  });

  it("preserves the legacy interface scale as content size", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [LEGACY_SETTINGS_KEY]: JSON.stringify({ uiFontSize: 17 }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.uiBaseFontSize).toBe(15);
    expect(result.contentFontSize).toBe(15);
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null")).toMatchObject({
      uiBaseFontSize: 15,
      contentFontSize: 15,
    });
  });

  it("loads a persisted explicit language", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ language: "zh-CN" }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.language).toBe("zh-CN");
  });

  it("drops an unknown persisted language back to system", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ language: "klingon" }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.language).toBe("system");
  });
});

describe("saveAppSettings", () => {
  it("restores the saved theme after a failed write and allows retry", async () => {
    const storage = createInMemoryKeyValueStorage({
      [APP_SETTINGS_KEY]: JSON.stringify(DEFAULT_CLIENT_SETTINGS),
    });
    let failWrite = true;
    const failure = new Error("Storage full");
    const deps: SettingsDeps = {
      desktop: createFakeDesktopBridge(),
      storage: {
        ...storage,
        async setItem(key, value) {
          if (failWrite) throw failure;
          await storage.setItem(key, value);
        },
      },
    };
    const queryClient = new QueryClient();
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS);

    await expect(saveAppSettings({ queryClient, updates: { theme: "ember" }, deps })).rejects.toBe(
      failure,
    );
    expect(queryClient.getQueryData(APP_SETTINGS_QUERY_KEY)).toMatchObject({
      theme: "starship-dark",
    });
    expect(JSON.parse(storage.entries.get(APP_SETTINGS_KEY)!)).toMatchObject({
      theme: "starship-dark",
    });

    failWrite = false;
    await saveAppSettings({ queryClient, updates: { theme: "ember" }, deps });
    expect(queryClient.getQueryData(APP_SETTINGS_QUERY_KEY)).toMatchObject({ theme: "ember" });
    expect((await loadAppSettingsFromStorage(deps)).theme).toBe("ember");
  });

  it("does not undo a newer saved theme when an earlier write fails late", async () => {
    const storage = createInMemoryKeyValueStorage({
      [APP_SETTINGS_KEY]: JSON.stringify(DEFAULT_CLIENT_SETTINGS),
    });
    const firstWrite = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const deps: SettingsDeps = {
      desktop: createFakeDesktopBridge(),
      storage: {
        ...storage,
        async setItem(key, value) {
          if (JSON.parse(value).theme === "ember") {
            entered.resolve();
            await firstWrite.promise;
          }
          await storage.setItem(key, value);
        },
      },
    };
    const queryClient = new QueryClient();
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS);
    const failure = new Error("Storage full");
    const firstSave = saveAppSettings({ queryClient, updates: { theme: "ember" }, deps });
    const rejected = expect(firstSave).rejects.toBe(failure);
    await entered.promise;
    // Settings writes run one after another, so the newer save writes once the earlier one fails.
    const secondSave = saveAppSettings({
      queryClient,
      updates: { theme: "starship-light" },
      deps,
    });
    firstWrite.reject(failure);
    await rejected;
    await secondSave;

    expect(queryClient.getQueryData(APP_SETTINGS_QUERY_KEY)).toMatchObject({
      theme: "starship-light",
    });
    expect((await loadAppSettingsFromStorage(deps)).theme).toBe("starship-light");
  });

  it("applies consecutive functional updates to the latest cached settings", async () => {
    const deps = makeDeps();
    const queryClient = new QueryClient();
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS);

    await Promise.all([
      saveAppSettings({
        queryClient,
        updates: (current) => ({
          sidebarNavItems: [...current.sidebarNavItems, { key: "history", visible: false }],
        }),
        deps,
      }),
      saveAppSettings({
        queryClient,
        updates: (current) => ({
          sidebarNavItems: [...current.sidebarNavItems, { key: "search", visible: true }],
        }),
        deps,
      }),
    ]);

    expect(queryClient.getQueryData(APP_SETTINGS_QUERY_KEY)).toMatchObject({
      sidebarNavItems: [
        { key: "history", visible: false },
        { key: "search", visible: true },
      ],
    });
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null")).toMatchObject({
      sidebarNavItems: [
        { key: "history", visible: false },
        { key: "search", visible: true },
      ],
    });
  });
});

describe("loadSettingsFromStorage", () => {
  it("defaults built-in daemon management to enabled when storage is empty", async () => {
    const deps = makeDeps();

    const result = await loadSettingsFromStorage(deps);

    expect(result).toEqual(DEFAULT_APP_SETTINGS);
  });

  it("defaults release channel to stable when storage is empty", async () => {
    const deps = makeDeps();

    const result = await loadSettingsFromStorage(deps);

    expect(result.releaseChannel).toBe("stable");
  });

  it("ignores renderer-owned daemon management state outside Electron", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({
          theme: "starship-light",
          manageBuiltInDaemon: false,
        }),
      }),
    });

    const result = await loadSettingsFromStorage(deps);

    expect(result).toEqual({
      ...DEFAULT_APP_SETTINGS,
      theme: "starship-light",
      contentFontSize: DEFAULT_UI_BASE_FONT_SIZE,
      chatDisplay: "full",
    });
  });

  it("ignores renderer-owned release channel outside Electron", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ releaseChannel: "beta" }),
      }),
    });

    const result = await loadSettingsFromStorage(deps);

    expect(result.releaseChannel).toBe("stable");
  });

  it("migrates legacy desktop-owned settings through the bridge before reading effective settings", async () => {
    const desktop = createFakeDesktopBridge({
      isElectron: true,
      settings: {
        releaseChannel: "beta",
        notifications: { playSound: true },
        daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: true },
      },
    });
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({
          theme: "starship-light",
          manageBuiltInDaemon: false,
          releaseChannel: "beta",
        }),
      }),
      desktop,
    });

    const result = await loadSettingsFromStorage(deps);

    expect(desktop.migrationsApplied).toEqual([
      { manageBuiltInDaemon: false, releaseChannel: "beta" },
    ]);
    expect(result).toEqual({
      ...DEFAULT_APP_SETTINGS,
      theme: "starship-light",
      contentFontSize: DEFAULT_UI_BASE_FONT_SIZE,
      chatDisplay: "full",
      manageBuiltInDaemon: false,
      releaseChannel: "beta",
    });
  });

  it("does not call the desktop bridge outside Electron", async () => {
    const desktop = createFakeDesktopBridge({ isElectron: false });
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ theme: "starship-light" }),
      }),
      desktop,
    });

    const result = await loadSettingsFromStorage(deps);

    expect(desktop.migrationsApplied).toEqual([]);
    expect(result).toEqual({
      ...DEFAULT_APP_SETTINGS,
      theme: "starship-light",
      contentFontSize: DEFAULT_UI_BASE_FONT_SIZE,
      chatDisplay: "full",
    });
  });
});

describe("saveAppSettings", () => {
  it("round-trips fields written by a newer build", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({
          theme: "starship-dark",
          contentFontSize: 16,
          sendBehavior: "future-mode",
          futureSetting: { enabled: true },
          sidebarRowItems: { host: false, futureRowItem: true },
        }),
      }),
    });

    await loadAppSettingsFromStorage(deps);
    await saveAppSettings({
      queryClient: new QueryClient(),
      updates: { theme: "starship-light" },
      deps,
    });

    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null")).toMatchObject({
      theme: "starship-light",
      futureSetting: { enabled: true },
      sidebarRowItems: {
        host: false,
        futureRowItem: true,
      },
    });
  });

  it("saves terminal scrollback through app settings persistence", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify(DEFAULT_CLIENT_SETTINGS),
      }),
    });
    const queryClient = new QueryClient();

    await saveAppSettings({
      queryClient,
      updates: { terminalScrollbackLines: 42_000 },
      deps,
    });

    expect(deps.storage.entries.get(APP_SETTINGS_KEY)).toBe(
      JSON.stringify({
        ...DEFAULT_CLIENT_SETTINGS,
        terminalScrollbackLines: 42_000,
      }),
    );
  });

  it("normalizes a legacy cached settings shape before saving", async () => {
    const deps = makeDeps();
    const queryClient = new QueryClient();
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
      theme: "starship-dark",
      compactToolCalls: true,
    });

    await saveAppSettings({
      queryClient,
      updates: { theme: "starship-light" },
      deps,
    });

    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null")).toEqual({
      ...DEFAULT_CLIENT_SETTINGS,
      theme: "starship-light",
      contentFontSize: DEFAULT_UI_BASE_FONT_SIZE,
      chatDisplay: "collapseToolCalls",
    });
  });

  it("persists a selected plugin theme", async () => {
    const deps = makeDeps();
    const queryClient = new QueryClient();

    await saveAppSettings({
      queryClient,
      updates: { theme: "plugin", pluginThemeId: "catppuccin/theme/mocha" },
      deps,
    });

    const loaded = await loadAppSettingsFromStorage(deps);
    expect(loaded.theme).toBe("plugin");
    expect(loaded.pluginThemeId).toBe("catppuccin/theme/mocha");
  });

  // Startup paints the remembered plugin theme before plugins load; a damaged copy must load as
  // nothing rather than reach the theme builder.
  // The copy is saved in the background, so it must not write this window's other settings over a
  // theme another window chose since this one loaded.
  it("persists the remembered plugin theme alone and drops a damaged one", async () => {
    const deps = makeDeps();
    const queryClient = new QueryClient();
    const pluginThemeSnapshot = {
      id: "catppuccin/theme/mocha",
      serverId: "host-a",
      name: "Catppuccin Mocha",
      contribution: { id: "mocha", name: "Catppuccin Mocha", appearance: "dark", colors: {} },
    };
    await saveAppSettings({
      queryClient,
      updates: { theme: "plugin", pluginThemeId: pluginThemeSnapshot.id },
      deps,
    });
    const otherWindow = new QueryClient();
    await saveAppSettings({ queryClient: otherWindow, updates: { theme: "starship-light" }, deps });

    const themeId = pluginThemeSnapshot.id;
    await savePluginThemeSnapshot({ queryClient, themeId, snapshot: pluginThemeSnapshot, deps });
    const stored = await loadAppSettingsFromStorage(deps);
    expect(stored.pluginThemeSnapshot).toEqual(pluginThemeSnapshot);
    expect(stored.theme).toBe("starship-light");
    expect(
      queryClient.getQueryData<AppSettings>(APP_SETTINGS_QUERY_KEY)?.pluginThemeSnapshot,
    ).toEqual(pluginThemeSnapshot);

    // Once another window selects another plugin theme, saving that theme's copy with it, this
    // window neither rewrites nor clears the copy for the selection it still believes in.
    const yCopy = { ...pluginThemeSnapshot, id: "other/theme/y", name: "Y" };
    await saveAppSettings({
      queryClient: otherWindow,
      updates: { pluginThemeId: yCopy.id, pluginThemeSnapshot: yCopy },
      deps,
    });
    const stale = { ...pluginThemeSnapshot, name: "Stale" };
    expect(await savePluginThemeSnapshot({ queryClient, themeId, snapshot: stale, deps })).toBe(
      "skipped",
    );
    expect(await savePluginThemeSnapshot({ queryClient, themeId, snapshot: null, deps })).toBe(
      "skipped",
    );
    expect((await loadAppSettingsFromStorage(deps)).pluginThemeSnapshot).toEqual(yCopy);

    // A pick and a background save started together both land: each read-then-write waits for
    // the previous one, so the second never writes back a blob read before the first landed. A
    // value this version does not know survives the background save.
    const raw = JSON.parse((await deps.storage.getItem(APP_SETTINGS_KEY)) ?? "{}");
    await deps.storage.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...raw, futureKey: "kept" }));
    const zCopy = { ...pluginThemeSnapshot, id: "other/theme/z", name: "Z" };
    const pick = saveAppSettings({ queryClient, updates: { pluginThemeId: zCopy.id }, deps });
    const copy = savePluginThemeSnapshot({ queryClient, themeId: zCopy.id, snapshot: zCopy, deps });
    await Promise.all([pick, copy]);
    const both = await loadAppSettingsFromStorage(deps);
    expect([both.pluginThemeId, both.pluginThemeSnapshot]).toEqual([zCopy.id, zCopy]);
    expect(JSON.parse((await deps.storage.getItem(APP_SETTINGS_KEY)) ?? "{}").futureKey).toBe(
      "kept",
    );
    // The other order: a setting changed while a background save is in flight is saved with the
    // newer copy, not the one this window held when the change was made.
    const zNewer = { ...zCopy, name: "Z newer" };
    const refresh = savePluginThemeSnapshot({
      queryClient,
      themeId: zCopy.id,
      snapshot: zNewer,
      deps,
    });
    const setting = saveAppSettings({ queryClient, updates: { uiBaseFontSize: 15 }, deps });
    await Promise.all([refresh, setting]);
    expect((await loadAppSettingsFromStorage(deps)).pluginThemeSnapshot).toEqual(zNewer);

    await deps.storage.setItem(
      APP_SETTINGS_KEY,
      JSON.stringify({ theme: "plugin", pluginThemeSnapshot: { id: 3 } }),
    );
    expect((await loadAppSettingsFromStorage(deps)).pluginThemeSnapshot).toBeNull();
  });

  // The row items are written as one object through one strict schema, so an item the schema
  // does not know does not just fail to persist itself — it takes every sibling toggle with it.
  it.each(SIDEBAR_ROW_ITEMS)("persists the %s row item being switched off", async (item) => {
    const deps = makeDeps();
    const queryClient = new QueryClient();
    const sidebarRowItems = { ...DEFAULT_SIDEBAR_ROW_ITEMS, [item]: false };

    await saveAppSettings({ queryClient, updates: { sidebarRowItems }, deps });

    expect((await loadAppSettingsFromStorage(deps)).sidebarRowItems).toEqual(sidebarRowItems);
  });
});

describe("parseTerminalScrollbackLines", () => {
  it("clamps negative values to the minimum and rejects non-numeric strings", () => {
    expect(parseTerminalScrollbackLines("-10")).toBe(0);
    expect(parseTerminalScrollbackLines("abc")).toBeNull();
  });
});

describe("appearance settings", () => {
  it("defaults the appearance fields when an old blob omits them", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ theme: "starship-dark" }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);

    expect(result.uiFontFamily).toBe("");
    expect(result.monoFontFamily).toBe("");
    expect(result.uiBaseFontSize).toBe(DEFAULT_UI_BASE_FONT_SIZE);
    expect(result.contentFontSize).toBe(DEFAULT_UI_BASE_FONT_SIZE);
    expect(result.codeFontSize).toBe(DEFAULT_CODE_FONT_SIZE);
    expect(result.syntaxTheme).toBe("one");
    expect(result.chatDisplay).toBe("full");
  });

  it("migrates the enabled compact tool call preference to collapsed tool calls", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ compactToolCalls: true }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).chatDisplay).toBe("collapseToolCalls");
  });

  it.each([
    ["overview", "collapseToolCalls"],
    ["concise", "collapseToolCalls"],
    ["detailed", "full"],
    ["unknown", "full"],
  ])("reads the %s tool call detail level as the %s chat display", async (legacy, display) => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ toolCallDetailLevel: legacy }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).chatDisplay).toBe(display);
  });

  it("keeps a stored chat display over the tool call detail level it replaced", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({
          chatDisplay: "collapseTurns",
          toolCallDetailLevel: "detailed",
        }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).chatDisplay).toBe("collapseTurns");
  });

  it("migrates a switched-off checks row item to the hidden checks display", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ sidebarRowItems: { checks: false } }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).sidebarChecksDisplay).toBe("none");
  });

  it("lets a stored checks display win over the row item it replaced", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({
          sidebarChecksDisplay: "icon",
          sidebarRowItems: { checks: false },
        }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).sidebarChecksDisplay).toBe("icon");
  });

  it("uses a 15px mobile base and a 14px web base", () => {
    expect(defaultUiBaseFontSize(true)).toBe(15);
    expect(defaultUiBaseFontSize(false)).toBe(14);
  });

  it("uses a 16px content default on mobile and a 15px default on web", () => {
    expect(defaultContentFontSize(true)).toBe(16);
    expect(defaultContentFontSize(false)).toBe(15);
    expect(DEFAULT_CONTENT_FONT_SIZE).toBe(defaultContentFontSize(false));
  });

  it("derives and persists content size from an existing interface-size preference", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiBaseFontSize: 17 }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);
    const persisted = JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null");

    expect(result.contentFontSize).toBe(17);
    expect(persisted).toMatchObject({ uiBaseFontSize: 17, contentFontSize: 17 });
  });

  it("clamps the content font size into range and rejects non-numeric values", async () => {
    const high = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ contentFontSize: 999 }),
      }),
    });
    expect((await loadAppSettingsFromStorage(high)).contentFontSize).toBe(21);

    const low = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ contentFontSize: 8 }),
      }),
    });
    expect((await loadAppSettingsFromStorage(low)).contentFontSize).toBe(10);

    const bogus = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ contentFontSize: "abc" }),
      }),
    });
    expect((await loadAppSettingsFromStorage(bogus)).contentFontSize).toBe(
      DEFAULT_CONTENT_FONT_SIZE,
    );
  });

  it.each([
    { legacySize: 16, baseSize: 14 },
    { legacySize: 17, baseSize: 15 },
    { legacySize: 18, baseSize: 16 },
  ])(
    "migrates legacy interface size $legacySize to base size $baseSize",
    async ({ legacySize, baseSize }) => {
      const deps = makeDeps({
        storage: createInMemoryKeyValueStorage({
          [APP_SETTINGS_KEY]: JSON.stringify({ uiFontSize: legacySize }),
        }),
      });

      const result = await loadAppSettingsFromStorage(deps);
      const persisted = JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null");

      expect(result.uiBaseFontSize).toBe(baseSize);
      expect(persisted).toMatchObject({ uiBaseFontSize: baseSize });
      expect(persisted.uiFontSize).toBe(legacySize);
    },
  );

  it("lets an explicit base size win over the legacy interface scale", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiBaseFontSize: 16, uiFontSize: 17 }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).uiBaseFontSize).toBe(16);
  });

  it("falls back to a valid legacy interface scale when the explicit base size is invalid", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiBaseFontSize: "abc", uiFontSize: 17 }),
      }),
    });

    const result = await loadAppSettingsFromStorage(deps);
    const persisted = JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null");

    expect(result.uiBaseFontSize).toBe(15);
    expect(persisted).toMatchObject({ uiBaseFontSize: 15, uiFontSize: 17 });
  });

  it("clamps the UI base font size into range and rejects non-numeric values", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiBaseFontSize: 999 }),
      }),
    });
    expect((await loadAppSettingsFromStorage(deps)).uiBaseFontSize).toBe(21);

    const low = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiBaseFontSize: 8 }),
      }),
    });
    expect((await loadAppSettingsFromStorage(low)).uiBaseFontSize).toBe(10);

    const bogus = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiBaseFontSize: "abc" }),
      }),
    });
    expect((await loadAppSettingsFromStorage(bogus)).uiBaseFontSize).toBe(
      DEFAULT_UI_BASE_FONT_SIZE,
    );
  });

  it("clamps the code font size into range and rejects non-numeric values", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ codeFontSize: 999 }),
      }),
    });
    expect((await loadAppSettingsFromStorage(deps)).codeFontSize).toBe(22);

    const low = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ codeFontSize: 8 }),
      }),
    });
    expect((await loadAppSettingsFromStorage(low)).codeFontSize).toBe(9);

    const bogus = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ codeFontSize: "abc" }),
      }),
    });
    expect((await loadAppSettingsFromStorage(bogus)).codeFontSize).toBe(DEFAULT_CODE_FONT_SIZE);
  });

  it("trims an accepted font family", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiFontFamily: "  Menlo  " }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).uiFontFamily).toBe("Menlo");
  });

  it("keeps an explicit empty font family as the default sentinel", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiFontFamily: "" }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).uiFontFamily).toBe("");
  });

  it("rejects a font family containing CSS-breaking characters", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiFontFamily: "a;b{c}" }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).uiFontFamily).toBe("");
  });

  it("rejects an over-length font family", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ uiFontFamily: "a".repeat(201) }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).uiFontFamily).toBe("");
  });

  it("accepts a known syntax theme id", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ syntaxTheme: "dracula" }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).syntaxTheme).toBe("dracula");
  });

  it("drops a removed syntax theme id back to the default", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ syntaxTheme: "auto" }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).syntaxTheme).toBe("one");
  });

  it("drops an unknown syntax theme id back to the default", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ syntaxTheme: "bogus" }),
      }),
    });

    expect((await loadAppSettingsFromStorage(deps)).syntaxTheme).toBe("one");
  });
});

describe("parseClampedFontSize", () => {
  it("clamps to the bounds and rejects non-numeric strings", () => {
    expect(parseClampedFontSize(999, { min: 11, max: 24 })).toBe(24);
    expect(parseClampedFontSize(8, { min: 11, max: 24 })).toBe(11);
    expect(parseClampedFontSize("15", { min: 11, max: 24 })).toBe(15);
    expect(parseClampedFontSize("abc", { min: 11, max: 24 })).toBeNull();
  });
});

describe("content max width", () => {
  it("follows the current default until the user picks a width", async () => {
    const deps = makeDeps();
    const queryClient = new QueryClient();

    await saveAppSettings({ queryClient, updates: { codeFontSize: 14 }, deps });

    const stored = JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null");
    expect(stored.contentMaxWidth).toBeNull();
    expect(resolveContentMaxWidth(await loadAppSettingsFromStorage(deps))).toBe(
      DEFAULT_CONTENT_MAX_WIDTH,
    );
  });

  it("keeps a picked width and returns to the default when reset", async () => {
    const deps = makeDeps();
    const queryClient = new QueryClient();

    await saveAppSettings({ queryClient, updates: { contentMaxWidth: 1600 }, deps });
    expect(resolveContentMaxWidth(await loadAppSettingsFromStorage(deps))).toBe(1600);

    await saveAppSettings({ queryClient, updates: { contentMaxWidth: null }, deps });
    expect(JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null").contentMaxWidth).toBe(
      null,
    );
    expect(resolveContentMaxWidth(await loadAppSettingsFromStorage(deps))).toBe(
      DEFAULT_CONTENT_MAX_WIDTH,
    );
  });

  it("clamps stored widths and drops malformed ones to the default", async () => {
    const load = (contentMaxWidth: unknown) =>
      loadAppSettingsFromStorage(
        makeDeps({
          storage: createInMemoryKeyValueStorage({
            [APP_SETTINGS_KEY]: JSON.stringify({ contentMaxWidth }),
          }),
        }),
      );

    expect((await load(100_000)).contentMaxWidth).toBe(4000);
    expect((await load(10)).contentMaxWidth).toBe(600);
    expect((await load("wide")).contentMaxWidth).toBeNull();
  });
});

describe("layout settings", () => {
  function loadStored(stored: Record<string, unknown>): Promise<AppSettings> {
    return loadAppSettingsFromStorage(
      makeDeps({
        storage: createInMemoryKeyValueStorage({ [APP_SETTINGS_KEY]: JSON.stringify(stored) }),
      }),
    );
  }

  it("leaves every setting not set, so a theme that suggests nothing gives the stock layout", async () => {
    const settings = await loadAppSettingsFromStorage(makeDeps());
    for (const key of LAYOUT_SETTING_KEYS) {
      expect(settings[key]).toBeNull();
      expect(resolveLayoutSetting(key, settings[key], {})).toEqual({
        value: LAYOUT_SETTINGS[key][0],
        source: "default",
      });
    }
  });

  it("resolves this device's value, then the theme's suggestion, then the stock layout", () => {
    const theme = { homeLinks: "icons", sidebarRows: "mark" } as const;
    expect(resolveLayoutSetting("homeLinks", null, theme)).toEqual({
      value: "icons",
      source: "theme",
    });
    expect(resolveLayoutSetting("homeLinks", "rows", theme)).toEqual({
      value: "rows",
      source: "device",
    });
    expect(resolveLayoutSetting("composer", null, theme).source).toBe("default");
    expect(resolveLayoutSetting("composer", null, theme).value).toBe(
      layoutSettingFallback("composer"),
    );
    // A word the setting does not have counts as absent, from the device or from the theme.
    expect(resolveLayoutSetting("sidebarRows", "sideways", theme).source).toBe("theme");
    expect(resolveLayoutSetting("rowDrag", null, { rowDrag: "sideways" } as never).value).toBe(
      "atOnce",
    );
  });

  it("keeps a picked value, and Reset returns the group to what the theme suggests", async () => {
    const deps = makeDeps();
    const queryClient = new QueryClient();
    const theme = { homeLinks: "icons" } as const;

    await saveAppSettings({ queryClient, updates: { homeLinks: "rows" }, deps });
    const picked = await loadAppSettingsFromStorage(deps);
    expect(picked.homeLinks).toBe("rows");
    expect(isSettingsGroupDefault(picked, "layout")).toBe(false);

    await saveAppSettings({ queryClient, updates: settingsGroupDefaults("layout"), deps });
    const reset = await loadAppSettingsFromStorage(deps);
    expect(reset.homeLinks).toBeNull();
    expect(isSettingsGroupDefault(reset, "layout")).toBe(true);
    expect(resolveLayoutSetting("homeLinks", reset.homeLinks, theme).value).toBe("icons");
  });

  it("reads a stored value that is not one of the setting's words as not set", async () => {
    const settings = await loadStored({
      homeLinks: "sideways",
      composer: 7,
      sidebarRows: "mark",
      // A neighbouring key this version does not know must not switch anything on.
      homeLinksIcons: true,
    });
    expect(settings.homeLinks).toBeNull();
    expect(settings.composer).toBeNull();
    expect(settings.sidebarRows).toBe("mark");
  });
});

describe("thread column preferences", () => {
  it("persists independent column widths without changing composer width", async () => {
    const deps = makeDeps();
    const queryClient = new QueryClient();
    await saveAppSettings({
      queryClient,
      deps,
      updates: { threadTextWidth: 480, threadCardsWidth: 220 },
    });
    const settings = await loadAppSettingsFromStorage(deps);
    expect(settings.threadTextWidth).toBe(480);
    expect(settings.threadCardsWidth).toBe(220);
    expect(settings.contentMaxWidth).toBeNull();
  });
  it("normalizes old and malformed column preferences", async () => {
    const deps = makeDeps({
      storage: createInMemoryKeyValueStorage({
        [APP_SETTINGS_KEY]: JSON.stringify({ threadTextWidth: "wide", threadCardsWidth: 100000 }),
      }),
    });
    const settings = await loadAppSettingsFromStorage(deps);
    expect(settings.threadTextWidth).toBeNull();
    expect(settings.threadCardsWidth).toBe(760);
    expect((await loadAppSettingsFromStorage(makeDeps())).threadCardsWidth).toBe(440);
  });
});

describe("font family CSS safety", () => {
  it.each(["'foo", '"foo', "Menlo, 'foo", "foo\\", "foo/*", "foo(", "foo["])(
    "rejects unfinished CSS syntax: %s",
    (value) => expect(sanitizeFontFamily(value)).toBeNull(),
  );

  it.each([
    "Menlo",
    "'Fira Code', monospace",
    '"Fira Code", monospace',
    "'Font\\'s name'",
    "Font\\ Name",
    "'Font (Mono)'",
    "'Font [Mono]'",
  ])("preserves complete font families: %s", (value) =>
    expect(sanitizeFontFamily(value)).toBe(value),
  );

  it.each(["uiFontFamily", "monoFontFamily"])(
    "recovers a persisted unmatched quote in %s",
    async (field) => {
      const deps = makeDeps({
        storage: createInMemoryKeyValueStorage({
          [APP_SETTINGS_KEY]: JSON.stringify({ [field]: "'foo" }),
        }),
      });
      expect(await loadAppSettingsFromStorage(deps)).toMatchObject({ [field]: "" });
    },
  );
});
