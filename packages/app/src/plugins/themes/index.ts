import type { PluginMessage } from "@getpaseo/plugin/client";
import { isPluginMessage } from "@getpaseo/plugin/client/host";
import { useMemo } from "react";
import { z } from "zod";
import type { PluginThemeContribution } from "../types";
import { useShallow } from "zustand/shallow";
import { compareDaemonVersions } from "@getpaseo/protocol/plugin-requirements";
import { useHostFeatureMap } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import {
  appearanceStatusColors,
  buildDarkSemanticColors,
  buildDarkTheme,
  buildLightSemanticColors,
  buildLightTheme,
  coloredSignalColors,
  darkTheme,
  finishTheme,
  lightTheme,
  statusFamilyColors,
  VORTON_SHAPE,
  type BaseTheme,
  type Theme,
  type ThemeShape,
} from "@/styles/theme";
import {
  getPreferredPluginContributionHost,
  rememberPluginContributionHost,
} from "../contribution-host";
import { useAppSettings } from "@/hooks/use-settings";
import { parseLayoutSuggestions } from "@/layout-settings/registry";
import type { PluginThemeSnapshot } from "@/hooks/use-settings/storage";
import { useInstalledPlugins, type PluginCatalogStatus } from "../registry";
import type { InstalledPlugin } from "../types";

const hexColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Must be a hex color");

// Depth shades are surfaces that text sits on, so they must be opaque: an eight-digit colour is
// accepted only with a full `ff` alpha.
const opaqueHexColorSchema = z
  .string()
  .regex(
    /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{6}[fF]{2})$/,
    "Must be an opaque hex color",
  );

// Shapes may only shrink the default chrome: heights stay between 24px, the smallest pointer
// target, and the default; the header stays at least 28px, so the fixed 26px header controls fit,
// and at least as tall as the sidebar controls, split buttons and tabs inside it.
const MIN_HEADER_HEIGHT = 28;

function shapeSize(min: number, max: number) {
  return z.number().int().min(min).max(max).optional();
}

const shapeSchema = z
  .object({
    panelRadius: shapeSize(0, VORTON_SHAPE.panelRadius),
    controlRadius: shapeSize(0, VORTON_SHAPE.controlRadius),
    sidebarControlHeight: shapeSize(24, VORTON_SHAPE.sidebarControlHeight),
    headerHeight: shapeSize(MIN_HEADER_HEIGHT, VORTON_SHAPE.headerHeight),
    splitButtonHeight: shapeSize(24, VORTON_SHAPE.splitButtonHeight),
    tabHeight: shapeSize(24, VORTON_SHAPE.tabHeight),
    tabRadius: shapeSize(0, VORTON_SHAPE.tabRadius),
    tabPaddingHorizontal: shapeSize(0, VORTON_SHAPE.tabPaddingHorizontal),
    tabContentGap: shapeSize(0, VORTON_SHAPE.tabContentGap),
  })
  .refine(
    (shape) => {
      const resolved = resolveShape(shape);
      return (
        resolved.headerHeight >=
        Math.max(resolved.sidebarControlHeight, resolved.splitButtonHeight, resolved.tabHeight)
      );
    },
    { message: "headerHeight must fit the sidebar controls, split buttons and tabs" },
  );

// Unknown fields are dropped rather than rejected at every level, so a theme that only adds fields
// still loads here with the fields this version knows. New options for an existing field, or
// values outside these bounds, still fail it.
const contributionSchema: z.ZodType<PluginThemeContribution> = z.object({
  id: z.string(),
  name: z.union([z.string().trim().min(1).max(60), z.custom<PluginMessage>(isPluginMessage)]),
  appearance: z.enum(["light", "dark"]),
  colors: z.object({
    background: hexColorSchema,
    foreground: hexColorSchema,
    raised: hexColorSchema,
    control: hexColorSchema,
    border: hexColorSchema,
    accent: hexColorSchema.optional(),
    mutedForeground: hexColorSchema,
    ring: hexColorSchema,
    sidebar: hexColorSchema.optional(),
    fill: hexColorSchema.optional(),
    strongFill: hexColorSchema.optional(),
    strongBorder: hexColorSchema.optional(),
    accentBright: hexColorSchema.optional(),
    accentHover: hexColorSchema.optional(),
    accentForeground: hexColorSchema.optional(),
    faintForeground: hexColorSchema.optional(),
    destructive: hexColorSchema.optional(),
    terminalBlack: hexColorSchema.optional(),
    terminalBrightBlack: hexColorSchema.optional(),
    selection: hexColorSchema.optional(),
    panel: hexColorSchema.optional(),
    accentText: hexColorSchema.optional(),
    sidebarHover: hexColorSchema.optional(),
    selectedTab: hexColorSchema.optional(),
    destructiveForeground: hexColorSchema.optional(),
  }),
  status: z
    .object({
      success: hexColorSchema,
      danger: hexColorSchema,
      warning: hexColorSchema,
      merged: hexColorSchema,
      held: hexColorSchema.optional(),
    })
    .optional(),
  signalMarks: z.enum(["muted", "colored"]).optional(),
  projectIcons: z.enum(["monochrome", "color"]).optional(),
  font: z.enum(["app", "system"]).optional(),
  shape: shapeSchema.optional(),
  chrome: z.enum(["floating", "docked"]).optional(),
  affordance: z.enum(["stock", "hairline"]).optional(),
  // All five shades or none: a partial set would leave levels the theme never chose.
  depth: z
    .object({
      install: opaqueHexColorSchema,
      workspace: opaqueHexColorSchema,
      thread: opaqueHexColorSchema,
      card: opaqueHexColorSchema,
      subagent: opaqueHexColorSchema,
    })
    .optional(),
  // Suggestions, not paint: an unknown setting or word drops that one suggestion and the theme
  // still loads, so the list of words can grow without failing themes on older apps.
  layout: z
    .unknown()
    .transform((value) => (value === undefined ? undefined : parseLayoutSuggestions(value)))
    .optional(),
});

export interface PluginThemeOption {
  id: string;
  serverId: string;
  name: string;
  swatch: string;
  theme: Theme;
  /** The theme as the plugin registered it, with its name resolved; remembered for startup. */
  contribution: PluginThemeContribution;
}

interface PluginThemeTarget {
  serverId: string;
  contribution: PluginThemeContribution;
  plugin: InstalledPlugin;
}

export function parsePluginThemeContribution(value: unknown): PluginThemeContribution {
  return contributionSchema.parse(value);
}

/** The default shape with a theme's own sizes over it. A field given as undefined keeps its default. */
function resolveShape(shape: PluginThemeContribution["shape"]): ThemeShape {
  const authored = Object.fromEntries(
    Object.entries(shape ?? {}).filter(([, value]) => value !== undefined),
  );
  return { ...VORTON_SHAPE, ...authored };
}

function buildDarkPluginTheme(contribution: PluginThemeContribution): BaseTheme {
  const colors = contribution.colors;
  const accent = colors.accent ?? colors.foreground;
  return withAppearanceStatus(
    false,
    buildDarkTheme(
      buildDarkSemanticColors({
        surface0: colors.background,
        surface1: colors.raised,
        surface2: colors.control,
        surface3: colors.fill ?? colors.border,
        surface4: colors.strongFill ?? colors.ring,
        surfaceDiffEmpty: colors.raised,
        surfaceSidebar: colors.sidebar ?? colors.background,
        foreground: colors.foreground,
        foregroundMuted: colors.mutedForeground,
        foregroundExtraMuted: colors.faintForeground ?? colors.ring,
        border: colors.border,
        borderAccent: colors.strongBorder ?? colors.border,
        accent,
        accentBright: colors.accentBright ?? accent,
        accentHover: colors.accentHover,
        accentText: colors.accentText,
        accentForeground: colors.accentForeground ?? colors.background,
        destructive: colors.destructive ?? darkTheme.colors.destructive,
        terminalBlack: colors.terminalBlack ?? colors.control,
        terminalBrightBlack: colors.terminalBrightBlack ?? colors.ring,
        ring: colors.ring,
      }),
    ),
  );
}

/** Plugin themes share the built-in appearances' status family. */
function withAppearanceStatus(light: boolean, theme: BaseTheme): BaseTheme {
  return { ...theme, colors: { ...theme.colors, ...appearanceStatusColors(light) } };
}

function buildLightPluginTheme(contribution: PluginThemeContribution): BaseTheme {
  const colors = contribution.colors;
  const accent = colors.accent ?? colors.foreground;
  return buildLightTheme(
    buildLightSemanticColors({
      surface0: colors.background,
      surface1: colors.raised,
      surface2: colors.control,
      surface3: colors.fill ?? colors.border,
      surface4: colors.strongFill ?? colors.ring,
      surfaceDiffEmpty: colors.raised,
      surfaceSidebar: colors.sidebar ?? colors.control,
      foreground: colors.foreground,
      foregroundMuted: colors.mutedForeground,
      foregroundExtraMuted: colors.faintForeground ?? colors.ring,
      border: colors.border,
      borderAccent: colors.strongBorder ?? colors.border,
      accent,
      accentBright: colors.accentBright ?? accent,
      accentHover: colors.accentHover,
      accentText: colors.accentText,
      accentForeground: colors.accentForeground ?? colors.background,
      primary: colors.foreground,
      primaryForeground: colors.background,
      destructive: colors.destructive ?? lightTheme.colors.destructive,
      terminalBlack: colors.terminalBlack ?? colors.foreground,
      terminalBrightBlack: colors.terminalBrightBlack ?? colors.ring,
      ring: colors.ring,
    }),
  );
}

/**
 * The optional refinements over the expanded palette: a status family, colored status marks,
 * project icon color, typeface, desktop sizes, frame and control style. Each defaults to what the
 * palette had before.
 */
function refinePluginTheme(base: BaseTheme, contribution: PluginThemeContribution): BaseTheme {
  const light = contribution.appearance === "light";
  const status = contribution.status;
  let colors = status
    ? {
        ...base.colors,
        ...statusFamilyColors(
          {
            statusSuccess: status.success,
            statusDanger: status.danger,
            statusWarning: status.warning,
            statusMerged: status.merged,
          },
          light,
        ),
      }
    : base.colors;
  if (contribution.signalMarks === "colored")
    colors = { ...colors, ...coloredSignalColors(colors) };
  if (contribution.projectIcons === "color") colors = { ...colors, artworkFilter: "none" };
  const { selection, panel, sidebarHover, selectedTab, destructiveForeground } =
    contribution.colors;
  if (selection)
    colors = { ...colors, surfaceSidebarSelected: selection, surfaceSelectedTab: selection };
  if (panel) colors = { ...colors, surfacePanel: panel };
  if (sidebarHover) colors = { ...colors, surfaceSidebarHover: sidebarHover };
  if (selectedTab) colors = { ...colors, surfaceSelectedTab: selectedTab };
  if (destructiveForeground) colors = { ...colors, destructiveForeground };
  if (status?.held) colors = { ...colors, statusDotHeld: status.held };
  // Plugin themes have always rendered in the app's typeface, which the appearance updater read
  // from the slot's registered Starship theme; `system` opts into the platform's interface font.
  const appFont = (light ? lightTheme : darkTheme).fontFamily;
  return {
    ...base,
    colors,
    fontFamily:
      contribution.font === "system"
        ? base.fontFamily
        : { ...base.fontFamily, ui: appFont.ui, display: appFont.display },
    shape: resolveShape(contribution.shape),
    chrome: contribution.chrome ?? base.chrome,
    affordance: contribution.affordance ?? base.affordance,
  };
}

function buildPluginTheme(contribution: PluginThemeContribution): Theme {
  const base =
    contribution.appearance === "light"
      ? buildLightPluginTheme(contribution)
      : buildDarkPluginTheme(contribution);
  return finishTheme(refinePluginTheme(base, contribution), contribution.depth);
}

/**
 * Several hosts can offer the same theme id, and every daemon offers the built-in ones. The host
 * picked in this session wins, so a peer connecting or dropping does not repaint the app.
 * Otherwise the host running the newest daemon wins, so a client connected to an older and a newer
 * daemon shows the newer copy of a built-in theme. A valid version beats a missing or unparsable
 * one. Between equal versions the remembered startup copy's host (`fallbackHost`) wins, so a
 * reload keeps that palette without repainting; it never outranks a newer daemon. Otherwise
 * registry order breaks ties.
 */
function selectTarget(
  id: string,
  targets: PluginThemeTarget[],
  hostVersions: ReadonlyMap<string, string | null>,
  fallbackHost: string | undefined,
): PluginThemeTarget {
  const preferredHost = getPreferredPluginContributionHost(id);
  const preferred = targets.find((target) => target.serverId === preferredHost);
  if (preferred) return preferred;
  const version = (target: PluginThemeTarget) => hostVersions.get(target.serverId) ?? null;
  const newest = targets.reduce((best, target) =>
    compareDaemonVersions(version(target), version(best)) > 0 ? target : best,
  );
  const remembered = targets.find((target) => target.serverId === fallbackHost);
  if (remembered && compareDaemonVersions(version(remembered), version(newest)) === 0) {
    return remembered;
  }
  return newest;
}

/** Retired built-in theme plugins hidden from the catalog and discarded if previously selected. */
const RETIRED_PLUGIN_THEME_PLUGINS = new Set(["classic"]);

function isRetiredPluginThemeId(id: string | null | undefined): boolean {
  if (!id) return false;
  const slash = id.indexOf("/");
  return slash > 0 && RETIRED_PLUGIN_THEME_PLUGINS.has(id.slice(0, slash));
}

/**
 * The installed themes, one per id. Several hosts can answer one id; `selectTarget` decides which.
 * `fallbackHosts` maps a theme id to the remembered startup copy's host, used only as a tie-break.
 */
export function collectPluginThemes(
  plugins: InstalledPlugin[],
  supportedHosts: ReadonlySet<string>,
  hostVersions: ReadonlyMap<string, string | null> = new Map(),
  fallbackHosts: ReadonlyMap<string, string> = new Map(),
): PluginThemeOption[] {
  const targetsById = new Map<string, PluginThemeTarget[]>();
  for (const plugin of plugins) {
    if (!supportedHosts.has(plugin.serverId)) continue;
    if (RETIRED_PLUGIN_THEME_PLUGINS.has(plugin.id)) continue;
    for (const contribution of plugin.themes) {
      const id = `${plugin.id}/theme/${contribution.id}`;
      const target = { serverId: plugin.serverId, contribution, plugin };
      const targets = targetsById.get(id);
      if (targets) targets.push(target);
      else targetsById.set(id, [target]);
    }
  }

  return [...targetsById].flatMap(([id, targets]) => {
    const target = selectTarget(id, targets, hostVersions, fallbackHosts.get(id));
    const theme = buildPluginThemeOrSkip(id, target.contribution);
    if (!theme) return [];
    const name = target.plugin.i18n.resolve(target.contribution.name, target.plugin.locale);
    return [
      {
        id,
        serverId: target.serverId,
        name,
        swatch: target.contribution.colors.background,
        theme,
        contribution: { ...target.contribution, name },
      },
    ];
  });
}

/**
 * Builds one plugin theme. Every installed theme is built while the app renders, selected or not,
 * so a theme whose colors cannot be built is left out with a warning instead of taking the whole
 * interface down. Errors other than bad color input are not the theme's fault and propagate.
 */
function buildPluginThemeOrSkip(id: string, contribution: PluginThemeContribution): Theme | null {
  try {
    return buildPluginTheme(contribution);
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
    console.warn(`[Plugins] Skipped theme ${id}: ${error.message}`);
    return null;
  }
}

/** What startup remembers of the selected plugin theme. */
export function pluginThemeSnapshot(
  option: PluginThemeOption,
  daemonVersion: string | null,
): PluginThemeSnapshot {
  return {
    id: option.id,
    serverId: option.serverId,
    name: option.name,
    contribution: { ...option.contribution },
    daemonVersion,
  };
}

/** The selected plugin theme to paint, and whether the remembered startup copy should be cleared. */
export interface SelectedPluginTheme {
  option: PluginThemeOption | null;
  /**
   * The remembered copy can never stand in again: its host answered without the theme, is no
   * longer configured on this device, or the copy does not validate. The selection itself stays.
   */
  discardSnapshot: boolean;
}

/**
 * The plugin theme to paint. While the remembered theme's host is configured and has not answered
 * (its catalog is loading, or its request failed; it is asked again on reconnect), the remembered copy stands in, so a reload
 * does not flash the default theme and a host that never connects keeps it. The live option wins
 * once the remembered host answers, or at once when it comes from that host.
 */
export function resolveSelectedPluginTheme(input: {
  pluginThemeId: string | null;
  snapshot: PluginThemeSnapshot | null;
  options: readonly PluginThemeOption[];
  snapshotHostStatus: PluginCatalogStatus;
  /** The hosts configured on this device, or null while that list is still loading. */
  configuredHosts: ReadonlySet<string> | null;
  /** Daemon versions of connected hosts; a host missing here counts as an unknown version. */
  hostVersions?: ReadonlyMap<string, string | null>;
}): SelectedPluginTheme {
  const { pluginThemeId, snapshot, options, snapshotHostStatus, configuredHosts } = input;
  if (isRetiredPluginThemeId(pluginThemeId)) {
    return { option: null, discardSnapshot: snapshot !== null };
  }
  const hostVersions = input.hostVersions ?? new Map<string, string | null>();
  const live = options.find((option) => option.id === pluginThemeId) ?? null;
  const current = snapshot !== null && snapshot.id === pluginThemeId ? snapshot : null;
  if (!current) return { option: live, discardSnapshot: false };
  // A host that is no longer configured never answers, so its catalog would read as loading
  // forever; one that answered without the theme no longer has it.
  const hostGone = configuredHosts !== null && !configuredHosts.has(current.serverId);
  const answeredWithout = snapshotHostStatus === "ready" && live === null;
  if (hostGone || answeredWithout) return { option: live, discardSnapshot: live === null };
  const waiting = snapshotHostStatus !== "ready";
  // Another host may answer the same id first. The remembered host wins a tie between equal or
  // unknown daemon versions (see `selectTarget`), and before it connects its version is the one
  // recorded with the copy. So keep the copy unless the live host is strictly newer: a newer
  // daemon's theme paints at once and the copy never pins an older palette.
  const copyVersion = hostVersions.get(current.serverId) ?? current.daemonVersion ?? null;
  const tie =
    live !== null &&
    compareDaemonVersions(hostVersions.get(live.serverId) ?? null, copyVersion) <= 0;
  if (live && !(waiting && live.serverId !== current.serverId && tie))
    return { option: live, discardSnapshot: false };
  const option = snapshotOption(current);
  if (!option) return { option: live, discardSnapshot: live === null };
  return { option, discardSnapshot: false };
}

/** The remembered copy as a paintable option, or null when this version cannot validate or build it. */
function snapshotOption(snapshot: PluginThemeSnapshot): PluginThemeOption | null {
  // The stored name is the resolved translation, which the contribution's 60-character name rule
  // does not bound; validate the rest with a placeholder and paint the stored name.
  const parsed = contributionSchema.safeParse({ ...snapshot.contribution, name: "theme" });
  if (!parsed.success) return null;
  // Startup trusts this copy before any screen exists, so any build error drops it.
  let theme: Theme | null;
  try {
    theme = buildPluginThemeOrSkip(snapshot.id, parsed.data);
  } catch (error) {
    console.warn(`[Plugins] Dropped the remembered theme ${snapshot.id}:`, error);
    theme = null;
  }
  if (!theme) return null;
  return {
    id: snapshot.id,
    serverId: snapshot.serverId,
    name: snapshot.name,
    swatch: parsed.data.colors.background,
    theme,
    contribution: { ...parsed.data, name: snapshot.name },
  };
}

export function rememberPluginThemeHost(option: PluginThemeOption): void {
  rememberPluginContributionHost(option.id, option.serverId);
}

function supportedThemeHosts(support: ReadonlyMap<string, boolean>): Set<string> {
  const serverIds = new Set<string>();
  for (const [serverId, supported] of support) {
    if (supported) serverIds.add(serverId);
  }
  return serverIds;
}

export function usePluginThemeCatalog(): PluginThemeOption[] {
  const plugins = useInstalledPlugins();
  const { settings } = useAppSettings();
  const rememberedId = settings.pluginThemeSnapshot?.id;
  const rememberedHost = settings.pluginThemeSnapshot?.serverId;
  const fallbackHosts = useMemo(
    () =>
      rememberedId && rememberedHost
        ? new Map([[rememberedId, rememberedHost]])
        : new Map<string, string>(),
    [rememberedId, rememberedHost],
  );
  const serverIds = useMemo(
    () => [...new Set(plugins.map((plugin) => plugin.serverId))],
    [plugins],
  );
  // COMPAT(pluginThemes): added in v0.5.0, remove gate after 2027-08-20.
  const support = useHostFeatureMap(serverIds, "pluginThemes");
  const versions = useSessionStore(
    useShallow((state) =>
      serverIds.map((serverId) => state.sessions[serverId]?.serverInfo?.version ?? null),
    ),
  );
  return useMemo(
    () =>
      collectPluginThemes(
        plugins,
        supportedThemeHosts(support),
        new Map(serverIds.map((serverId, index) => [serverId, versions[index] ?? null])),
        fallbackHosts,
      ),
    [fallbackHosts, plugins, serverIds, support, versions],
  );
}
