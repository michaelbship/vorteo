import type { PluginMessage } from "@getpaseo/plugin/client";
import { isPluginMessage } from "@getpaseo/plugin/client/host";
import { useMemo } from "react";
import { z } from "zod";
import type { PluginThemeContribution } from "../types";
import { useHostFeatureMap } from "@/runtime/host-features";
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
import type { PluginThemeSnapshot } from "@/hooks/use-settings/storage";
import { useInstalledPlugins, type PluginCatalogStatus } from "../registry";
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

function selectTarget(id: string, targets: PluginThemeTarget[]): PluginThemeTarget {
  const preferredHost = getPreferredPluginContributionHost(id);
  return targets.find((target) => target.serverId === preferredHost) ?? targets[0];
}

export function collectPluginThemes(
  plugins: InstalledPlugin[],
  supportedHosts: ReadonlySet<string>,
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
    const target = selectTarget(id, targets);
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
export function pluginThemeSnapshot(option: PluginThemeOption): PluginThemeSnapshot {
  return {
    id: option.id,
    serverId: option.serverId,
    name: option.name,
    contribution: { ...option.contribution },
  };
}

/**
 * The plugin theme to paint. The live option wins. While the remembered theme's host is still
 * loading its plugins, the remembered copy stands in, so a reload does not flash the default
 * theme; once the host answers without it, or the copy no longer validates, there is none.
 */
export function resolveSelectedPluginTheme(input: {
  pluginThemeId: string | null;
  snapshot: PluginThemeSnapshot | null;
  options: readonly PluginThemeOption[];
  snapshotHostStatus: PluginCatalogStatus;
  /** The hosts configured on this device, or null while that list is still loading. */
  configuredHosts: ReadonlySet<string> | null;
}): PluginThemeOption | null {
  const { pluginThemeId, snapshot, options, snapshotHostStatus, configuredHosts } = input;
  const live = options.find((option) => option.id === pluginThemeId);
  if (live) return live;
  if (!snapshot || snapshot.id !== pluginThemeId || snapshotHostStatus !== "loading") return null;
  // A host that is no longer configured never answers, so its catalog would read as loading
  // forever.
  if (configuredHosts && !configuredHosts.has(snapshot.serverId)) return null;
  const parsed = contributionSchema.safeParse(snapshot.contribution);
  if (!parsed.success) return null;
  const theme = buildPluginThemeOrSkip(snapshot.id, parsed.data);
  if (!theme) return null;
  return {
    id: snapshot.id,
    serverId: snapshot.serverId,
    name: snapshot.name,
    swatch: parsed.data.colors.background,
    theme,
    contribution: parsed.data,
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
  const serverIds = useMemo(
    () => [...new Set(plugins.map((plugin) => plugin.serverId))],
    [plugins],
  );
  // COMPAT(pluginThemes): added in v0.5.0, remove gate after 2027-08-20.
  const support = useHostFeatureMap(serverIds, "pluginThemes");
  return useMemo(
    () => collectPluginThemes(plugins, supportedThemeHosts(support)),
    [plugins, support],
  );
}
