import type { SurfaceBackdrop } from "@/styles/surface-backdrop";

export const SCRIM_WIDTH = 48;
export const SCRIM_FADE_WIDTH = 24;
const SCRIM_SOLID_OFFSET = "50%";

const DEFAULT_STOPS = [
  { offset: "0%", opacity: 0 },
  { offset: "8.333%", opacity: 0.074 },
  { offset: "16.667%", opacity: 0.259 },
  { offset: "25%", opacity: 0.5 },
  { offset: "33.333%", opacity: 0.741 },
  { offset: "41.667%", opacity: 0.926 },
  { offset: SCRIM_SOLID_OFFSET, opacity: 1 },
  { offset: "100%", opacity: 1 },
] as const;

const FADE_ONLY_STOPS = [
  { offset: "0%", opacity: 0 },
  { offset: "16.667%", opacity: 0.074 },
  { offset: "33.333%", opacity: 0.259 },
  { offset: "50%", opacity: 0.5 },
  { offset: "66.667%", opacity: 0.741 },
  { offset: "83.333%", opacity: 0.926 },
  { offset: "100%", opacity: 1 },
] as const;

// The same eased fade, reaching the surface four fifths of the way across: an action laid over it
// stands on the surface, while what was under its near edge shows through the fade.
const COVER_STOPS = [
  { offset: "0%", opacity: 0 },
  { offset: "13.333%", opacity: 0.074 },
  { offset: "26.667%", opacity: 0.259 },
  { offset: "40%", opacity: 0.5 },
  { offset: "53.333%", opacity: 0.741 },
  { offset: "66.667%", opacity: 0.926 },
  { offset: "80%", opacity: 1 },
  { offset: "100%", opacity: 1 },
] as const;

export type ScrimVariant = "default" | "fade" | "cover";

export const STOPS_BY_VARIANT = {
  default: DEFAULT_STOPS,
  fade: FADE_ONLY_STOPS,
  cover: COVER_STOPS,
} as const;

export interface TrailingActionScrimProps {
  backdrop: SurfaceBackdrop;
  /**
   * `"fade"` renders a 24px relative 0→100% fade strip to sit beside a variable-width solid rail.
   * `"cover"` fills its parent and fades across all of it, behind actions laid over the fade.
   */
  variant?: ScrimVariant;
  testID?: string;
}

export const SCRIM_STYLE = { default: "scrim", fade: "fadeStrip", cover: "cover" } as const;

export const SCRIM_FRAMES = {
  cover: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 },
  scrim: { position: "absolute", top: 0, bottom: 0, right: 0, width: SCRIM_WIDTH },
  fadeStrip: { position: "relative", width: SCRIM_FADE_WIDTH, alignSelf: "stretch" },
} as const;
