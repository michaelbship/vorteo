/**
 * The layout settings: where things sit and how they behave, apart from how they are painted.
 * Each is one device setting whose value is one of a fixed list of words, or null for "not set on
 * this device". The first word of each list is the layout the app has without the setting, and is
 * what an unset setting resolves to.
 *
 * The settings store, the Appearance rows and the resolver all read this one list. A new setting
 * adds a line here, its strings and its search entry.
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
export const LAYOUT_SETTING_KEYS = Object.keys(LAYOUT_SETTINGS) as LayoutSettingKey[];

/** Every setting not set: the stored default, and what Reset writes. */
export const UNSET_LAYOUT_SETTINGS = Object.fromEntries(
  LAYOUT_SETTING_KEYS.map((key) => [key, null]),
) as LayoutSettingValues;

/** The layout the app has while the device has not chosen. */
export function layoutSettingFallback<K extends LayoutSettingKey>(key: K): LayoutSettingWord<K> {
  return LAYOUT_SETTINGS[key][0];
}

export function isLayoutSettingWord<K extends LayoutSettingKey>(
  key: K,
  value: unknown,
): value is LayoutSettingWord<K> {
  return (LAYOUT_SETTINGS[key] as readonly unknown[]).includes(value);
}

/** Where a resolved value came from. */
export type LayoutSettingSource = "device" | "default";

export interface ResolvedLayoutSetting<K extends LayoutSettingKey> {
  value: LayoutSettingWord<K>;
  source: LayoutSettingSource;
}

/**
 * The one rule: the value set on this device, else the fallback. A value that is not one of the
 * setting's words counts as absent.
 */
export function resolveLayoutSetting<K extends LayoutSettingKey>(
  key: K,
  device: unknown,
): ResolvedLayoutSetting<K> {
  if (isLayoutSettingWord(key, device)) return { value: device, source: "device" };
  return { value: layoutSettingFallback(key), source: "default" };
}
