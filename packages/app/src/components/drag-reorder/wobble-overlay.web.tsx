import { useLayoutEffect, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

const STYLE_ID = "sidebar-drag-wobble";
const WOBBLE_CLASS = "sidebar-drag-lifted-card";
const WOBBLE_CSS = `
@media (prefers-reduced-motion: no-preference) {
  @keyframes sidebar-drag-wobble {
    from { transform: rotate(-1.05deg); }
    to { transform: rotate(1.05deg); }
  }
  .${WOBBLE_CLASS} {
    animation: sidebar-drag-wobble 600ms ease-in-out infinite alternate;
  }
}
`;

export function LiftedDragCard({ active, children }: { active: boolean; children: ReactNode }) {
  useLayoutEffect(() => {
    if (!active || document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = WOBBLE_CSS;
    document.head.appendChild(style);
  }, [active]);

  // Keep the original row mounted as it lifts so focus and menu state stay with it.
  return (
    <div
      className={active ? WOBBLE_CLASS : undefined}
      data-testid={active ? WOBBLE_CLASS : undefined}
    >
      <View style={active ? styles.card : undefined}>
        {children}
        {active ? <View pointerEvents="none" style={styles.outline} /> : null}
      </View>
    </div>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
    ...theme.shadow.lg,
  },
  outline: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
  },
}));
