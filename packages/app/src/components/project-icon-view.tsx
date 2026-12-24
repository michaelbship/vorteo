import { useMemo } from "react";
import { type StyleProp, Text, type TextStyle, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ProjectIconImage } from "@/components/project-icon-image";
import {
  resolveProjectBadgeAppearance,
  useProjectColorName,
  useThemeColorScheme,
  useThemeUsesColorProjectIcons,
  type ProjectBadgePaintName,
} from "@/styles/project-colors";

const FALLBACK_LAYOUT = { alignItems: "center", justifyContent: "center" } as const;

/**
 * Corner radius of the *generated* project icon — the colored square with an initial — as a
 * fraction of the box, so it reads as the same shape at 16pt in the sidebar and 40pt in the edit
 * sheet. Fixed tokens did not give that: the radius scale is coarse at the bottom, so small icons
 * landed on 2pt and looked square while large ones were visibly rounder.
 *
 * This is ours to shape. A **user-uploaded icon is never rounded** — it is someone's mark, and
 * clipping its corners distorts branding we don't own. A square logo stays square, a round one is
 * already round.
 */
const RADIUS_RATIO = 0.25;

export function projectIconRadius(size: number): number {
  return Math.round(size * RADIUS_RATIO);
}

/**
 * A project's icon: its chosen image, or a rounded lettered square in the theme's accent colour in
 * classic themes and its saved 20-colour project identity in themes that opt into colour icons
 * (Strata).
 *
 * Geometry lives here, not at the call site. It used to be five copies of the same
 * width/height/radius/centering block, which is how the radius drifted apart in the first
 * place — pass a `size` and the shape follows.
 */
export function ProjectIconView({
  iconDataUri,
  initial,
  projectViewKey,
  size,
  textStyle,
  colorNameOverride,
}: {
  iconDataUri: string | null;
  initial: string;
  projectViewKey: string;
  size: number;
  textStyle: StyleProp<TextStyle>;
  /** Preview override used in Edit project before saving a new colour swatch. */
  colorNameOverride?: ProjectBadgePaintName | null;
}) {
  const assignedColor = useProjectColorName(projectViewKey);
  const colorScheme = useThemeColorScheme();
  const usesColorIcons = useThemeUsesColorProjectIcons();
  // Classic themes paint every project in the theme's own accent, so icons match the theme.
  const paintName = colorNameOverride ?? (usesColorIcons ? assignedColor : null);
  const appearance = useMemo(
    () => (paintName ? resolveProjectBadgeAppearance(paintName, colorScheme) : null),
    [paintName, colorScheme],
  );

  // The uploaded image is sized but never clipped — see projectIconRadius.
  const box = useMemo(() => ({ width: size, height: size }), [size]);
  const fallbackStyles = useMemo(
    () => [
      box,
      { borderRadius: projectIconRadius(size) },
      FALLBACK_LAYOUT,
      appearance
        ? {
            backgroundColor: appearance.fill,
            ...(appearance.borderColor
              ? { borderWidth: 1, borderColor: appearance.borderColor }
              : null),
          }
        : styles.accentFill,
    ],
    [appearance, box, size],
  );
  const textStyles = useMemo(
    () => [
      textStyle,
      appearance ? { color: appearance.letter } : styles.accentLetter,
      { fontWeight: "600" as const },
    ],
    [appearance, textStyle],
  );

  const fallback = useMemo(
    () => (
      <View style={fallbackStyles}>
        <Text style={textStyles}>{initial}</Text>
      </View>
    ),
    [fallbackStyles, initial, textStyles],
  );

  return iconDataUri ? (
    <View style={colorNameOverride ? undefined : styles.artworkFilter}>
      <ProjectIconImage dataUri={iconDataUri} fallback={fallback} style={box} />
    </View>
  ) : (
    fallback
  );
}

const styles = StyleSheet.create((theme) => ({
  artworkFilter: { filter: theme.colors.artworkFilter },
  accentFill: { backgroundColor: theme.colors.accent },
  accentLetter: { color: theme.colors.accentForeground ?? theme.colors.surface0 },
}));
