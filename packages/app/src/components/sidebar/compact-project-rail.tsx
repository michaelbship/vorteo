import { ProjectRailPreview } from "./project-rail-preview";
import { memo, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { ScrollView } from "@/components/ui/scroll-view";
import { useIsDockedChrome } from "@/appearance/shape";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { SidebarInsetContext } from "./sidebar-separator";
import { StyleSheet } from "react-native-unistyles";
import { StatusMark } from "@/components/status-mark";
import { cornerStateMark } from "@/utils/sidebar-agent-state";
import { COMPACT_RAIL_MARGIN } from "@/stores/panel-store/state";
import {
  useSidebarProjectStatusBucket,
  type SidebarProjectEntry,
  type SidebarWorkspaceEntry,
} from "@/hooks/use-sidebar-workspaces-list";

interface CompactProjectRailProps {
  header: ReactNode;
  footer: ReactNode;
  workspaceEntries: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projects: SidebarProjectEntry[];
  onSelectProject: (key: string) => void;
  /** After a flyout Focus button focuses its item: expands the sidebar to show it. */
  onFocused: () => void;
}

const ProjectRailItem = memo(function ProjectRailItem({
  project,
  workspaceEntries,
  onSelect,
  onFocused,
}: {
  project: SidebarProjectEntry;
  workspaceEntries: ReadonlyMap<string, SidebarWorkspaceEntry>;
  onSelect: (key: string) => void;
  onFocused: () => void;
}) {
  const bucket = useSidebarProjectStatusBucket({ workspaces: project.workspaces, enabled: true });
  const initials =
    project.projectName
      .trim()
      .split(/\s+/)
      .map((part) => Array.from(part)[0])
      .slice(0, 2)
      .join("")
      .toLocaleUpperCase() || "?";
  return (
    <View style={styles.item}>
      <ProjectRailPreview
        workspaceEntries={workspaceEntries}
        project={project}
        initials={initials}
        onSelect={onSelect}
        onFocused={onFocused}
      />
      {bucket && cornerStateMark(bucket) ? (
        <View pointerEvents="none" style={[styles.mark, initials.length > 1 && styles.markWide]}>
          <StatusMark state={bucket} surface="surfaceSidebar" />
        </View>
      ) : null}
    </View>
  );
});

/**
 * A docked frame's rule across the whole rail, through its margin and the sidebar's inset, like
 * the rules around the full sidebar's list. `hidden` keeps its place so the scroller never shifts.
 * A floating frame draws none: the fading scroller denotes overflowing projects there.
 */
export function RailRule({ hidden = false, testID }: { hidden?: boolean; testID: string }) {
  const inset = useContext(SidebarInsetContext);
  if (!useIsDockedChrome()) return null;
  return (
    <View
      pointerEvents="none"
      style={[
        styles.rule,
        hidden && styles.ruleHidden,
        inlineUnistylesStyle({ marginHorizontal: -(inset + COMPACT_RAIL_MARGIN) }),
      ]}
      testID={testID}
    />
  );
}

/** Whether the projects fill the scroller down to the footer, as the full sidebar's list rule. */
export function useReachesFooter() {
  const sizes = useRef({ viewport: 0, content: 0 });
  const [reaches, setReaches] = useState(true);
  const update = useCallback(() => {
    const { viewport, content } = sizes.current;
    setReaches(viewport === 0 || content === 0 || content >= viewport - 1);
  }, []);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      sizes.current.viewport = event.nativeEvent.layout.height;
      update();
    },
    [update],
  );
  const onContentSizeChange = useCallback(
    (_width: number, height: number) => {
      sizes.current.content = height;
      update();
    },
    [update],
  );
  return { reaches, onLayout, onContentSizeChange };
}

export function CompactProjectRail({
  header,
  footer,
  workspaceEntries,
  projects,
  onSelectProject,
  onFocused,
}: CompactProjectRailProps) {
  const reach = useReachesFooter();
  return (
    <View style={styles.rail} testID="compact-project-rail">
      {header}
      <RailRule testID="compact-rail-top-rule" />
      {/* The shared scroller dissolves projects under the rules while more lies past them. */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.projects}
        onLayout={reach.onLayout}
        onContentSizeChange={reach.onContentSizeChange}
        showsVerticalScrollIndicator={false}
        testID="compact-rail-scroll"
      >
        {projects.map((project) => (
          <ProjectRailItem
            workspaceEntries={workspaceEntries}
            key={project.viewKey}
            project={project}
            onSelect={onSelectProject}
            onFocused={onFocused}
          />
        ))}
      </ScrollView>
      <RailRule hidden={!reach.reaches} testID="compact-rail-bottom-rule" />
      {footer}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  rail: {
    flex: 1,
    minHeight: 0,
    alignItems: "center",
    paddingHorizontal: COMPACT_RAIL_MARGIN,
    paddingBottom: COMPACT_RAIL_MARGIN,
    gap: 2,
  },
  header: { height: 48, justifyContent: "center" },
  scroll: { flex: 1, width: "100%" },
  projects: { alignItems: "center", gap: 2 },
  item: { position: "relative" },
  button: { width: 44, height: 44, paddingHorizontal: 0 },
  label: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.display,
    fontSize: theme.fontSize.base,
  },
  description: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  // Tucked against the initials' top-right rather than the button's corner, so it reads as theirs.
  // A box as wide as the widest mark, on whole pixels so every mark inside lands on them too.
  mark: {
    position: "absolute",
    right: 5,
    top: 7,
    width: 14,
    height: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  // Two initials are wider, so the mark sits a little further out to clear the second letter.
  markWide: { right: 1 },
  rule: {
    alignSelf: "stretch",
    height: theme.borderWidth[1],
    backgroundColor: theme.colors.divider,
  },
  ruleHidden: { backgroundColor: "transparent" },
}));
