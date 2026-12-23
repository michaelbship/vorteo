// Theme metadata and background recipes adapted from Vorton web/design/theme-registry.ts
// at 6e84901, originally shared with Freed. Keep IDs and reference copy aligned.
export const DEFAULT_APPEARANCE_ID = "starship-dark" as const;

export type AppearanceId = "starship-light" | "starship-dark" | "ember";

export type AppearanceSurface = "dark" | "light";
export type AppearanceMode = "freed" | "starship";
export type AppearanceEffects = "dramatic" | "restrained";
export type AtmosphereChannel = "primary" | "secondary" | "tertiary";

export interface AppearanceTextureLayer {
  image: string;
  size: string;
  repeat: "repeat" | "no-repeat";
  compactSize?: string;
  compactOpacity?: number;
}

export interface AppearanceHeroOrb {
  channel: AtmosphereChannel;
  xMin: number;
  xRange: number;
  yMin: number;
  yRange: number;
  sizeMin: number;
  sizeRange: number;
  intensity: number;
}

export interface AppearanceRowOrbs {
  countPerRow: number;
  channels: readonly AtmosphereChannel[];
  xMin: number;
  xRange: number;
  yRangeFactor: number;
  sizeMin: number;
  sizeRange: number;
  intensityMin: number;
  intensityRange: number;
}

export interface AppearanceBackgroundRecipe {
  shellBackground: string;
  overlayBackground: string;
  baseOpacity: number;
  textures: readonly AppearanceTextureLayer[];
  heroOrbs: readonly AppearanceHeroOrb[];
  rowOrbs: AppearanceRowOrbs;
  renderer?: "legacy" | "responsive";
  overlayEnabled?: boolean;
}

export interface AppearanceDefinition {
  id: AppearanceId;
  name: string;
  tagline: string;
  description: string;
  previewGradient: string;
  previewDisplayFont: string;
  previewBodyFont: string;
  surface: AppearanceSurface;
  mode: AppearanceMode;
  effects: AppearanceEffects;
  background?: AppearanceBackgroundRecipe;
}

const EMBER_NOISE_TEXTURE = `url("data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='1.05' numOctaves='3' stitchTiles='stitch' result='noise'/%3E%3CfeColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.42 0' in='noise' result='dark'/%3E%3CfeComponentTransfer in='dark'%3E%3CfeFuncA type='linear' slope='0.95'/%3E%3C/feComponentTransfer%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.58'/%3E%3C/svg%3E")`;

const DEFAULT_HERO_ORBS: readonly AppearanceHeroOrb[] = [
  {
    channel: "secondary",
    xMin: 15,
    xRange: 35,
    yMin: 100,
    yRange: 300,
    sizeMin: 600,
    sizeRange: 400,
    intensity: 1.2,
  },
  {
    channel: "primary",
    xMin: 50,
    xRange: 35,
    yMin: 200,
    yRange: 400,
    sizeMin: 550,
    sizeRange: 400,
    intensity: 1,
  },
] as const;

const DEFAULT_ROW_ORBS: AppearanceRowOrbs = {
  countPerRow: 2,
  channels: ["secondary", "primary", "tertiary"],
  xMin: 10,
  xRange: 80,
  yRangeFactor: 0.5,
  sizeMin: 500,
  sizeRange: 400,
  intensityMin: 0.6,
  intensityRange: 0.6,
};

const DEFAULT_OVERLAY_BACKGROUND = `radial-gradient(
      ellipse 900px 900px at -10% -15%,
      rgb(var(--theme-accent-secondary-rgb) / 0.11) 0%,
      rgb(var(--theme-accent-secondary-rgb) / 0.028) 36%,
      transparent 65%
    ),
    radial-gradient(
      ellipse 800px 800px at 110% 110%,
      rgb(var(--theme-accent-primary-rgb) / 0.09) 0%,
      rgb(var(--theme-accent-primary-rgb) / 0.022) 35%,
      transparent 65%
    ),
    radial-gradient(
      ellipse 720px 720px at 52% 108%,
      rgb(var(--theme-accent-tertiary-rgb) / 0.06) 0%,
      rgb(var(--theme-accent-tertiary-rgb) / 0.016) 34%,
      transparent 65%
    ),
    linear-gradient(180deg, transparent 0%, rgb(var(--theme-shell-rgb) / 0.05) 100%)`;

const EMBER_SHELL_BACKGROUND = `radial-gradient(circle at 16% 14%, rgb(193 90 46 / 0.12) 0, transparent 36%),
    radial-gradient(circle at 78% 8%, rgb(122 47 31 / 0.12) 0, transparent 30%),
    radial-gradient(circle at 74% 84%, rgb(91 23 17 / 0.08) 0, transparent 32%),
    linear-gradient(180deg, #160d0c 0%, #1d1210 44%, #130a09 100%)`;

// Vorteo uses Dark Star typography across its palettes. Reference apps retain theirs.
const VORTEO_TYPOGRAPHY = {
  previewDisplayFont: '"Barlow Condensed", sans-serif',
  previewBodyFont: '"Barlow", sans-serif',
} as const;

export const APPEARANCE_DEFINITIONS: readonly AppearanceDefinition[] = [
  {
    id: "starship-light",
    name: "Starship",
    tagline: "Bright command deck",
    description: "The original AubOS command interface in its daylight palette.",
    previewGradient:
      "radial-gradient(circle at 71% 22%, #faffff 0 7%, rgb(139 234 255 / 0.34) 8% 13%, transparent 14%), radial-gradient(ellipse 82% 58% at 50% 112%, #77f1ff 0%, #3a8ee8 30%, #3644b8 68%, #211c72 100%), linear-gradient(180deg, #fbffff 0%, #e9f8ff 35%, #c9e6ff 68%, #aabcf6 100%)",
    ...VORTEO_TYPOGRAPHY,
    surface: "light",
    mode: "starship",
    effects: "restrained",
  },
  {
    id: "starship-dark",
    name: "Dark Star",
    tagline: "Night command deck",
    description: "The original AubOS command interface in its low-light palette.",
    previewGradient:
      "radial-gradient(circle at 72% 28%, #d8f7ff 0 4%, transparent 5%), linear-gradient(145deg, #07090d 0%, #171a24 54%, #28405e 100%)",
    ...VORTEO_TYPOGRAPHY,
    surface: "dark",
    mode: "starship",
    effects: "restrained",
  },
  {
    id: "ember",
    name: "Ember",
    tagline: "Iron, soot, and a hand that means it.",
    description:
      "Volcanic charcoal with ember-orange heat. Heavier, sharper, and forged for impact.",
    previewGradient: "linear-gradient(135deg, #7a2f1f, #c15a2e 55%, #5b1711)",
    ...VORTEO_TYPOGRAPHY,
    surface: "dark",
    mode: "freed",
    effects: "dramatic",
    background: {
      shellBackground: EMBER_SHELL_BACKGROUND,
      overlayBackground: DEFAULT_OVERLAY_BACKGROUND,
      baseOpacity: 0.078,
      textures: [{ image: EMBER_NOISE_TEXTURE, size: "320px 320px", repeat: "repeat" }],
      heroOrbs: DEFAULT_HERO_ORBS,
      rowOrbs: DEFAULT_ROW_ORBS,
    },
  },
] as const;

const APPEARANCE_MAP = new Map(
  APPEARANCE_DEFINITIONS.map((appearance) => [appearance.id, appearance] as const),
);

export function isAppearanceId(value: string | null | undefined): value is AppearanceId {
  return Boolean(value && APPEARANCE_MAP.has(value as AppearanceId));
}

export function resolveAppearanceId(value: string | null | undefined): AppearanceId {
  return isAppearanceId(value) ? value : DEFAULT_APPEARANCE_ID;
}

export function getAppearanceDefinition(appearanceId: AppearanceId): AppearanceDefinition {
  return (
    APPEARANCE_MAP.get(appearanceId) ??
    APPEARANCE_MAP.get(DEFAULT_APPEARANCE_ID) ??
    APPEARANCE_DEFINITIONS[0]
  );
}

export function getAppearanceAttributes(appearanceId: AppearanceId) {
  const appearance = getAppearanceDefinition(appearanceId);
  return {
    theme: appearance.id,
    surface: appearance.surface,
    mode: appearance.mode,
  } as const;
}
