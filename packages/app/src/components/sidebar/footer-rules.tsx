import { View } from "react-native";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useIsDockedChrome } from "@/appearance/shape";
import { useSidebarListReach } from "./list-reach";
import { SidebarSectionRule } from "./sidebar-separator";

/** Rows of the sidebar footer block that follow the global sections, in display order. */
export type SidebarFooterRow = "demo" | "rows" | "maintenance" | "identity";

interface FooterRules {
  sectionsShown: boolean;
  setSectionsShown: (shown: boolean) => void;
  sectionsEndRuleShown: boolean;
  setSectionsEndRuleShown: (shown: boolean) => void;
  visible: ReadonlySet<SidebarFooterRow>;
  setVisible: (row: SidebarFooterRow, visible: boolean) => void;
}

const FooterRulesContext = createContext<FooterRules | null>(null);

/**
 * Owns the footer block below the sidebar's scrollable list. In a docked frame a single rule
 * appears at its top edge only while the list above overflows and scrolls underneath it. In a
 * floating frame scroll edge fades denote that boundary and no rule is drawn.
 */
export function SidebarFooterBlock({
  topScrollRule,
  children,
}: {
  /** Override whether the scroll list directly above overflows (defaults to main sidebar list). */
  topScrollRule?: boolean;
  children: ReactNode;
}) {
  const docked = useIsDockedChrome();
  const listOverflows = useSidebarListReach((state) => state.reaches);
  const showTopRule = docked && (topScrollRule ?? listOverflows);
  const [sectionsShown, setSectionsShown] = useState(false);
  const [sectionsEndRuleShown, setSectionsEndRuleShown] = useState(false);
  const [visible, setVisibleState] = useState<ReadonlySet<SidebarFooterRow>>(
    () => new Set(["identity"]),
  );
  const setVisible = useCallback((row: SidebarFooterRow, shown: boolean) => {
    setVisibleState((current) => {
      if (current.has(row) === shown) return current;
      const next = new Set(current);
      if (shown) next.add(row);
      else next.delete(row);
      return next;
    });
  }, []);
  const value = useMemo(
    () => ({
      sectionsShown,
      setSectionsShown,
      sectionsEndRuleShown,
      setSectionsEndRuleShown,
      visible,
      setVisible,
    }),
    [sectionsEndRuleShown, sectionsShown, setVisible, visible],
  );
  return (
    <FooterRulesContext.Provider value={value}>
      <View style={footerContainerStyle}>
        {showTopRule ? <SidebarSectionRule testID="sidebar-footer-top-rule" /> : null}
        {children}
      </View>
    </FooterRulesContext.Provider>
  );
}

/**
 * Registers `row` as rendering while `shown`. Non-scrolling footer rows never draw static
 * horizontal rules above themselves; any scrolling region above owns its own cut line.
 */
export function useFooterLeadingRule(row: SidebarFooterRow, shown = true): boolean {
  const rules = useContext(FooterRulesContext);
  const setVisible = rules?.setVisible;
  useLayoutEffect(() => {
    if (!setVisible || row === "identity") return;
    setVisible(row, shown);
    return () => setVisible(row, false);
  }, [row, setVisible, shown]);
  return false;
}

/** The global sections report whether any of them is showing. */
export function useReportSectionsShown(): ((shown: boolean) => void) | null {
  return useContext(FooterRulesContext)?.setSectionsShown ?? null;
}

/** The global sections report whether they drew a trailing divider directly below themselves. */
export function useReportSectionsEndRuleShown(): ((shown: boolean) => void) | null {
  return useContext(FooterRulesContext)?.setSectionsEndRuleShown ?? null;
}

const footerContainerStyle = { flexShrink: 1, minHeight: 0 };
