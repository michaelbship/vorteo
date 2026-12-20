/**
 * The layout settings: where things sit and how they behave, apart from how they are painted.
 * Each is one device setting whose value is one of a fixed list of words, or null for "not set on
 * this device". The first word of each list is the layout the app has without the setting, and is
 * what an unset setting resolves to when the selected theme suggests nothing.
 *
 * The settings store, the theme parser, the Appearance rows and the resolver all read this one
 * list. A new setting adds a line here, its strings and its search entry; the plugin contract
 * spells the suggestable settings out for theme authors.
 */
export const LAYOUT_SETTINGS = {
  /** Dashboard, History and Schedules as labelled rows, or as icons over a panel of global lists. */
  homeLinks: ["rows", "icons"],
  /** A thread line with its state as a word, or as a mark alone on a lit tree line. */
  sidebarRows: ["word", "mark"],
  /** A workspace's threads most urgent first, or newest first and never moving. */
  threadOrder: ["urgency", "newest"],
  /** A sidebar row picked up as soon as it moves, or after a press and hold. */
  rowDrag: ["atOnce", "pressAndHold"],
  /** The composer at compact widths: docked with card tiles above, or floating with a row of cards. */
  composer: ["docked", "floating"],
} as const satisfies Record<string, readonly [string, string, ...string[]]>;

export type LayoutSettingKey = keyof typeof LAYOUT_SETTINGS;
export type LayoutSettingWord<K extends LayoutSettingKey> = (typeof LAYOUT_SETTINGS)[K][number];

/** What the settings store holds: a word, or null while the device has not chosen. */
export type LayoutSettingValues = { [K in LayoutSettingKey]: LayoutSettingWord<K> | null };
/** What a theme may suggest: any subset, each a word of its setting. */
export type LayoutSuggestions = { readonly [K in LayoutSettingKey]?: LayoutSettingWord<K> };

export const LAYOUT_SETTING_KEYS = Object.keys(LAYOUT_SETTINGS) as LayoutSettingKey[];

export const NO_LAYOUT_SUGGESTIONS: LayoutSuggestions = Object.freeze({});

/** Every setting not set: the stored default, and what Reset writes. */
export const UNSET_LAYOUT_SETTINGS = Object.fromEntries(
  LAYOUT_SETTING_KEYS.map((key) => [key, null]),
) as LayoutSettingValues;

/** The layout the app has when neither the device nor the theme says otherwise. */
export function layoutSettingFallback<K extends LayoutSettingKey>(key: K): LayoutSettingWord<K> {
  return LAYOUT_SETTINGS[key][0];
}

export function isLayoutSettingWord<K extends LayoutSettingKey>(
  key: K,
  value: unknown,
): value is LayoutSettingWord<K> {
  return (LAYOUT_SETTINGS[key] as readonly unknown[]).includes(value);
}

/** Where a resolved value came from, so the settings screen can say when the theme chose it. */
export type LayoutSettingSource = "device" | "theme" | "default";

export interface ResolvedLayoutSetting<K extends LayoutSettingKey> {
  value: LayoutSettingWord<K>;
  source: LayoutSettingSource;
}

/**
 * The one rule: the value set on this device, else the selected theme's suggestion, else the
 * fallback. A value that is not one of the setting's words counts as absent at each step.
 */
export function resolveLayoutSetting<K extends LayoutSettingKey>(
  key: K,
  device: unknown,
  suggestions: LayoutSuggestions,
): ResolvedLayoutSetting<K> {
  if (isLayoutSettingWord(key, device)) return { value: device, source: "device" };
  const suggested: unknown = suggestions[key];
  if (isLayoutSettingWord(key, suggested)) return { value: suggested, source: "theme" };
  return { value: layoutSettingFallback(key), source: "default" };
}

/**
 * A theme's suggestions as read from untrusted input. An unknown setting or an unknown word drops
 * that one suggestion and keeps the rest: a suggestion is not paint, so a theme written for a
 * newer version still loads with the suggestions this version knows.
 */
export function parseLayoutSuggestions(value: unknown): LayoutSuggestions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return NO_LAYOUT_SUGGESTIONS;
  }
  const given = value as Record<string, unknown>;
  const suggestions: { [key: string]: string } = {};
  for (const key of LAYOUT_SETTING_KEYS) {
    const word = Object.hasOwn(given, key) ? given[key] : undefined;
    if (isLayoutSettingWord(key, word)) suggestions[key] = word;
  }
  return suggestions as LayoutSuggestions;
}
