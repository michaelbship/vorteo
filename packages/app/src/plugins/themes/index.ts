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
  lightTheme,
  statusFamilyColors,
  VORTON_SHAPE,
  type Theme,
  type ThemeShape,
} from "@/styles/theme";
import {
  getPreferredPluginContributionHost,
  rememberPluginContributionHost,
} from "../contribution-host";
import { useInstalledPlugins } from "../registry";
import type { InstalledPlugin } from "../types";

const hexColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Must be a hex color");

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
  }),
  status: z
    .object({
      success: hexColorSchema,
      danger: hexColorSchema,
      warning: hexColorSchema,
      merged: hexColorSchema,
    })
    .optional(),
  statusMarks: z.enum(["muted", "colored"]).optional(),
  projectIcons: z.enum(["monochrome", "color"]).optional(),
  font: z.enum(["app", "system"]).optional(),
  shape: shapeSchema.optional(),
});

export interface PluginThemeOption {
  id: string;
  serverId: string;
  name: string;
  swatch: string;
  theme: Theme;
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

function buildDarkPluginTheme(contribution: PluginThemeContribution): Theme {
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
function withAppearanceStatus(light: boolean, theme: Theme): Theme {
  return { ...theme, colors: { ...theme.colors, ...appearanceStatusColors(light) } };
}

function buildLightPluginTheme(contribution: PluginThemeContribution): Theme {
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
 * project icon color, typeface and desktop sizes. Each defaults to what the palette had before.
 */
function refinePluginTheme(base: Theme, contribution: PluginThemeContribution): Theme {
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
  if (contribution.statusMarks === "colored")
    colors = { ...colors, ...coloredSignalColors(colors) };
  if (contribution.projectIcons === "color") colors = { ...colors, artworkFilter: "none" };
  const { selection, panel } = contribution.colors;
  if (selection)
    colors = { ...colors, surfaceSidebarSelected: selection, surfaceSelectedTab: selection };
  if (panel) colors = { ...colors, surfacePanel: panel };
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
  };
}

function buildPluginTheme(contribution: PluginThemeContribution): Theme {
  const base =
    contribution.appearance === "light"
      ? buildLightPluginTheme(contribution)
      : buildDarkPluginTheme(contribution);
  return refinePluginTheme(base, contribution);
}

/**
 * Several hosts can offer the same theme id, and every daemon offers the built-in ones. The host
 * picked in this session wins, so a peer connecting or dropping does not repaint the app.
 * Otherwise the host running the newest daemon wins, so a client connected to an older and a newer
 * daemon shows the newer copy of a built-in theme. A valid version beats a missing or unparsable
 * one, and registry order breaks ties.
 */
function selectTarget(
  id: string,
  targets: PluginThemeTarget[],
  hostVersions: ReadonlyMap<string, string | null>,
): PluginThemeTarget {
  const preferredHost = getPreferredPluginContributionHost(id);
  const preferred = targets.find((target) => target.serverId === preferredHost);
  if (preferred) return preferred;
  return targets.reduce((newest, target) =>
    compareDaemonVersions(
      hostVersions.get(target.serverId) ?? null,
      hostVersions.get(newest.serverId) ?? null,
    ) > 0
      ? target
      : newest,
  );
}

export function collectPluginThemes(
  plugins: InstalledPlugin[],
  supportedHosts: ReadonlySet<string>,
  hostVersions: ReadonlyMap<string, string | null> = new Map(),
): PluginThemeOption[] {
  const targetsById = new Map<string, PluginThemeTarget[]>();
  for (const plugin of plugins) {
    if (!supportedHosts.has(plugin.serverId)) continue;
    for (const contribution of plugin.themes) {
      const id = `${plugin.id}/theme/${contribution.id}`;
      const target = { serverId: plugin.serverId, contribution, plugin };
      const targets = targetsById.get(id);
      if (targets) targets.push(target);
      else targetsById.set(id, [target]);
    }
  }

  return [...targetsById].flatMap(([id, targets]) => {
    const target = selectTarget(id, targets, hostVersions);
    const theme = buildPluginThemeOrSkip(id, target.contribution);
    if (!theme) return [];
    return [
      {
        id,
        serverId: target.serverId,
        name: target.plugin.i18n.resolve(target.contribution.name, target.plugin.locale),
        swatch: target.contribution.colors.background,
        theme,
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
      ),
    [plugins, serverIds, support, versions],
  );
}
